import type { IncomingMessage, ServerResponse } from 'node:http'
import { once } from 'node:events'
import { createParser } from 'eventsource-parser'
import { z } from 'zod'
import { limits, modelField, Problem, requireThat, type Config } from './config.ts'
import { digest, type Store } from './store.ts'
import { clientIp, json, readJson } from './http.ts'
import {
  accounts,
  currentKey,
  keyByHash,
  routedLine,
  storedLine,
  upstreamKey,
  type APIKey,
  type SavedAccount,
} from './repository.ts'
import type { EgressRuntime } from './proxy/types.ts'
import { through, readUpstream } from './transport.ts'
import { limitsFrom, saveLimits, retryDelay } from './rates.ts'
import { measure, type Trace } from './meter.ts'
import type { PlanPool } from './chatgpt/pool.ts'
import { allowsModel, type Job } from '../src/lib/workspace.ts'
import { permittedChannels } from './channels.ts'
import { apiGroups } from './channel-catalog.ts'
import type { ChannelTraffic } from './channel-routing.ts'
import { upstreamUrl } from './upstreams.ts'
import { directories } from './model-directory.ts'
import { safeSessionId } from './chatgpt/inference.ts'
import { chatRequest, chatResult } from './chat-completions.ts'
import { streamChat } from './chat-stream.ts'
import { reportedFailure } from './upstream-outcome.ts'
import {
  observeGateway,
  type GatewayDiagnostic,
  type GatewayAttempt,
} from './gateway-diagnostics.ts'

const requestSchema = z.object({
  model: modelField,
  input: z.union([z.string(), z.array(z.unknown())]).optional(),
  stream: z.boolean().optional(),
  reasoning: z.object({ effort: z.string().max(32).optional() }).nullish(),
  previous_response_id: z.string().max(512).nullish(),
  prompt_cache_key: z.string().max(512).nullish(),
})
const resultStatus = z.object({
  status: z.string().optional(),
  id: z.string().optional(),
  output: z.array(z.unknown()).optional(),
})
const eventSchema = z.object({ type: z.string(), response: z.unknown().optional() })

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

// 只改协议中的模型字段，保留增量正文、工具参数和事件编号。
function clientModel(value: unknown, model: string) {
  return record(value) ? { ...value, model } : value
}

async function stream(
  res: ServerResponse,
  up: IncomingMessage,
  signal: AbortSignal,
  observation: GatewayAttempt,
  alias?: string,
) {
  const isSSE = up.headers['content-type']?.toLowerCase().startsWith('text/event-stream')
  if (!isSSE || (up.headers['content-encoding'] && up.headers['content-encoding'] !== 'identity')) {
    up.destroy()
    throw new Problem(502, '上游未返回可识别的 SSE 事件流')
  }
  let result: unknown
  let terminal = false
  let status = 502
  const decoder = new TextDecoder()
  const frames: string[] = []
  const parser = createParser({
    maxBufferSize: 32 * 1024 * 1024,
    onComment(comment) {
      if (alias && !terminal) frames.push(': ' + comment + '\n\n')
    },
    onRetry(ms) {
      if (alias && !terminal) frames.push('retry: ' + ms + '\n\n')
    },
    onEvent(event) {
      if (terminal) {
        if (alias && event.data === '[DONE]') frames.push('data: [DONE]\n\n')
        return
      }
      let data: unknown
      try {
        data = JSON.parse(event.data)
      } catch {
        // 忽略非 JSON 数据的计量，透传原事件。
      }
      if (alias) {
        let content = event.data
        if (record(data)) {
          if ('model' in data) data.model = alias
          if (record(data.response)) data.response = clientModel(data.response, alias)
          content = JSON.stringify(data)
        }
        frames.push(
          (event.id !== undefined ? 'id: ' + event.id + '\n' : '') +
            (event.event ? 'event: ' + event.event + '\n' : '') +
            'data: ' +
            content.replaceAll('\n', '\ndata: ') +
            '\n\n',
        )
      }
      if (!data) return
      const parsed = eventSchema.safeParse(data)
      if (!parsed.success) return
      const { type, response } = parsed.data
      observation.event(data)
      if (
        type === 'response.completed' ||
        type === 'response.failed' ||
        type === 'response.incomplete' ||
        type === 'error'
      ) {
        terminal = true
        result = response
        const parsedResult = resultStatus.safeParse(response).data
        status =
          type === 'response.completed' &&
          parsedResult &&
          (parsedResult.id || parsedResult.output) &&
          (!parsedResult.status || parsedResult.status === 'completed')
            ? 200
            : 502
        if (status !== 200)
          observation.failure(
            reportedFailure(data) ??
              (type === 'response.completed' ? 'invalid_response' : 'incomplete'),
          )
      }
    },
  })
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store, no-transform',
    'X-Accel-Buffering': 'no',
  })
  res.flushHeaders()
  try {
    for await (const chunk of up) {
      parser.feed(decoder.decode(chunk, { stream: true }))
      const part = alias ? frames.splice(0).join('') : chunk
      if (part.length && !res.write(part)) await once(res, 'drain', { signal })
      if (terminal) break
    }
    parser.feed(decoder.decode() + '\n\n')
    if (frames.length && !res.write(frames.join(''))) await once(res, 'drain', { signal })
  } catch {
    if (signal.aborted) throw new Problem(499, '客户端已断开')
  } finally {
    up.destroy()
  }
  if (!terminal) observation.failure('stream_interrupted')
  if (!terminal && !res.destroyed) {
    res.write(
      '\n\nevent: error\ndata: ' +
        JSON.stringify({
          type: 'error',
          code: 'incomplete_stream',
          message: '上游连接中断，未收到完成事件',
        }) +
        '\n\n',
    )
  }
  return { status, result }
}

export class Gateway {
  config: Config
  db: Store
  cursors = new Map<string, number>()
  private plans: PlanPool
  private egress: EgressRuntime
  private traffic: ChannelTraffic
  constructor(
    db: Store,
    config: Config,
    plans: PlanPool,
    egress: EgressRuntime,
    traffic: ChannelTraffic,
  ) {
    this.traffic = traffic
    this.plans = plans
    this.egress = egress
    this.db = db
    this.config = config
  }

  handle(req: IncomingMessage, res: ServerResponse, path: string) {
    return observeGateway(this.db, path, res, (diagnostic) =>
      this.route(req, res, path, diagnostic),
    )
  }

  private async route(
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    diagnostic: GatewayDiagnostic,
  ) {
    const token = /^Bearer (rp-[a-zA-Z0-9_-]{43})$/i.exec(req.headers.authorization ?? '')?.[1]
    const key = token && keyByHash(this.db, digest(token))
    requireThat(key, 401, '需要有效的工作空间 API 密钥')
    diagnostic.authenticated(key)
    if (key.scope === 'chatgpt') return this.plans.handle(key, req, res, path, diagnostic)
    if (req.method === 'GET' && path === '/v1/models') {
      const ids = this.apiModels(key)
      return json(res, {
        object: 'list',
        data: ids.map((id) => ({ object: 'model', id, owned_by: 'private_pool' })),
      })
    }
    requireThat(
      req.method === 'POST' && ['/v1/responses', '/v1/responses/compact'].includes(path),
      404,
      '此网关支持 Models、Responses 和 Responses Compact',
    )
    const body = await readJson(req, limits.body)
    const controller = new AbortController()
    const stop = () => {
      if (!res.writableEnded) controller.abort()
    }
    res.once('close', stop)
    try {
      await this.invoke(key, body, diagnostic, {
        endpoint: path,
        ip: clientIp(this.config, req),
        res,
        sessionId:
          safeSessionId(req.headers['session-id']) ??
          safeSessionId(req.headers.session_id) ??
          safeSessionId(req.headers['x-session-id']) ??
          safeSessionId(req.headers['thread-id']) ??
          safeSessionId(req.headers.thread_id),
        signal: controller.signal,
      })
    } finally {
      res.off('close', stop)
    }
  }

  apiModels(key: APIKey) {
    const groups = apiGroups(this.db, key.owner, permittedChannels(this.db, key))
    return [
      ...new Set(groups.flatMap((g) => g.models).filter((model) => allowsModel(key.models, model))),
    ]
  }

  private candidates(
    key: APIKey,
    model: string,
    raw: unknown,
    endpoint: string,
    diagnostic: GatewayDiagnostic,
    previous?: string | null,
  ) {
    const { owner } = key
    let channels = permittedChannels(this.db, key, model)
    diagnostic.mark('permitted')
    const directory = directories(this.db)
    const pool = apiGroups(this.db, owner, channels, directory).flatMap((g) => g.accounts)
    let eligible = pool.filter((a) => a.models.includes(model))
    let converted: ReturnType<typeof chatRequest> | undefined
    // 在选择渠道之前校验能力。不能把附件等无法转换的输入简化后发送，或发出请求后才跨协议重试。
    const native = channels.filter((c) => c.protocol === 'responses')
    if (native.length !== channels.length) {
      try {
        requireThat(
          !previous && endpoint === '/v1/responses',
          400,
          'Chat Completions 渠道不支持前序响应或 Compact，请使用原生 Responses 渠道',
        )
        converted = chatRequest(raw)
      } catch (error) {
        if (!(error instanceof Problem) || !native.length) throw error
        channels = native
        const supported = eligible.filter((a) => native.some((c) => c.id === a.channelId))
        if (!previous && eligible.length && !supported.length) throw error
        eligible = supported
      }
    }
    if (previous) {
      const pinned = this.db
        .all<{
          accountId: string
          channelId: string
          publicModel: string | null
          targetModel: string | null
        }>(
          `SELECT b.accountId,a.channelId,b.publicModel,b.targetModel FROM bindings b JOIN accounts a ON a.id=b.accountId AND a.owner=b.owner
          WHERE b.owner=? AND b.response=?`,
          owner,
          previous,
        )
        .filter((b) => key.channelIds.includes(b.channelId))
      requireThat(
        pinned.length <= 1,
        409,
        '前序响应对应多个账号，请限定密钥的渠道或开启新对话',
        'binding',
      )
      const match = eligible.find((a) => a.id === pinned[0]?.accountId)
      requireThat(match, 409, '前序响应不存在或其绑定账号不可用，请开启新对话', 'binding')
      const upstream = channels.find((c) => c.id === match.channelId)!
      requireThat(
        pinned[0]?.publicModel !== model ||
          pinned[0]?.targetModel === directory(upstream.upstreamId).target(model),
        409,
        '前序响应的模型映射已变更，请开启新对话',
        'binding',
      )
      eligible = [match]
    }
    if (!eligible.length) {
      // 只在调度失败时复核当前用户、授权渠道内的账号，保留原有 400/503 语义。
      let matching = 0
      let paused = 0
      let revoked = 0
      for (const a of accounts(this.db, owner)) {
        const channel = channels.find((c) => c.id === a.channelId)
        if (!channel) continue
        if (!directory(channel.upstreamId).visible(a.models).includes(model)) {
          diagnostic.skipped(a.id, 'model_missing')
          continue
        }
        matching++
        if (a.status === '掉授权') {
          revoked++
          diagnostic.skipped(a.id, 'grant')
          continue
        }
        const inactive = a.status !== '正常' || a.cooldown > Date.now()
        if (inactive) paused++
        diagnostic.skipped(a.id, inactive ? 'account_paused' : 'outlet')
      }
      if (pool.length && !matching)
        throw new Problem(400, '请求的模型不在当前工作空间的模型目录中', 'model_missing')
      throw new Problem(
        503,
        '私人池暂无可调度该模型的账号',
        !matching
          ? 'no_account'
          : revoked === matching
            ? 'grant'
            : paused === matching
              ? 'account_paused'
              : paused || revoked
                ? 'no_account'
                : 'outlet',
      )
    }
    diagnostic.candidates(model)
    return {
      eligible,
      converted,
      directory,
      channels: channels.filter((c) => eligible.some((a) => a.channelId === c.id)),
    }
  }

  private membership(account: SavedAccount) {
    return account.channelId + ':' + account.id + ':' + digest(account.sealed)
  }
  private suspend(account: SavedAccount, status: number, retryAfter?: string) {
    if (status === 401) {
      this.db.run(
        "UPDATE accounts SET status='掉授权',cooldown=0,reason='上游凭据已失效，请重新授权' WHERE owner=? AND id=? AND sealed=? AND status='正常'",
        account.owner,
        account.id,
        account.sealed,
      )
    } else if (status === 429 || status === 503) {
      this.db.run(
        "UPDATE accounts SET cooldown=max(cooldown,?),reason=? WHERE owner=? AND id=? AND sealed=? AND status='正常'",
        Date.now() + retryDelay(retryAfter, status),
        status === 429 ? '额度或速率受限，等待重试' : '上游短暂不可用',
        account.owner,
        account.id,
        account.sealed,
      )
    }
  }

  async invoke(
    authenticated: APIKey,
    raw: unknown,
    diagnostic: GatewayDiagnostic,
    options: {
      endpoint: string
      ip: string
      res?: ServerResponse
      signal?: AbortSignal
      sessionId?: string
      job?: Job
    },
  ): Promise<unknown> {
    const key = currentKey(this.db, authenticated)
    requireThat(key.scope === 'api', 403, '套餐密钥不能调用 API Key 账号')
    const payload = requestSchema.parse(raw)
    const { model, previous_response_id: previous } = payload
    const { endpoint, ip, res, job } = options
    const streaming = !!payload.stream
    diagnostic.stream = streaming
    diagnostic.mark('validated')
    requireThat(!streaming || (res && endpoint === '/v1/responses'), 400, '此请求不支持流式输出')
    const { channels, eligible, converted, directory } = this.candidates(
      key,
      model,
      raw,
      endpoint,
      diagnostic,
      previous,
    )
    const session = job
      ? undefined
      : this.traffic.sessions.api.get(
          key.owner,
          model,
          options.sessionId ?? payload.prompt_cache_key,
        )
    const sticky = session?.membership
      ? eligible.find((a) => this.membership(a) === session.membership)
      : undefined
    return this.traffic.run(key, model, channels, sticky?.channelId, async (channel, slot) => {
      const signal = options.signal
        ? AbortSignal.any([options.signal, slot.controller.signal])
        : slot.controller.signal
      const chat = channel.protocol === 'chat_completions'
      const upstreamPath = chat ? '/chat/completions' : endpoint.slice(3)
      const target = directory(channel.upstreamId).target(model)
      requireThat(target, 409, '该模型当前不可用', 'model_missing')
      const alias = target !== model ? model : undefined
      const original = chat ? converted : raw
      const body = Buffer.from(JSON.stringify(alias ? clientModel(original, target) : original))
      const base = upstreamUrl(this.config, channel.upstreamId, this.db)
      res?.setHeader('x-routerapi-channel', channel.id)
      let list = eligible.filter((a) => a.channelId === channel.id)
      diagnostic.selected(channel, target, slot, channels.length, list.length)
      const pinned = sticky && channel.order !== 'inherit' ? sticky : undefined
      if (!previous) {
        if (channel.order !== 'priority') {
          const cursorKey = key.owner + ':' + channel.id + ':' + model
          const start = (this.cursors.get(cursorKey) ?? 0) % list.length
          if (!pinned) this.cursors.set(cursorKey, (start + 1) % list.length)
          list = list.slice(start).concat(list.slice(0, start))
        }
        if (channel.order === 'least_concurrent')
          list.sort(
            (a, b) =>
              this.traffic.count(key.owner, channel.id, a.id) -
              this.traffic.count(key.owner, channel.id, b.id),
          )
        if (pinned) list = [pinned, ...list.filter((a) => a !== pinned)]
        if (channel.policy === 'account_pause') list = list.slice(0, 1)
      }
      for (const [i, candidate] of list.entries()) {
        requireThat(!signal.aborted, 409, '调用已中断')
        requireThat(
          this.db.one('SELECT 1 FROM keys WHERE owner=? AND id=? AND active=1', key.owner, key.id),
          401,
          '密钥已停用或删除',
        )
        const account =
          i === 0
            ? candidate
            : apiGroups(this.db, key.owner, [channel])[0]?.accounts.find(
                (a) =>
                  a.id === candidate.id &&
                  a.sealed === candidate.sealed &&
                  a.channelId === channel.id &&
                  a.models.includes(model),
              )
        if (!account) continue
        const route = routedLine(this.db, key.owner, account)
        slot.accountId = account.id
        if (session) {
          const target = { channelId: channel.id, accountId: account.id }
          if (previous) session.rememberTarget(target)
          else {
            const policy =
              pinned === account ? 'bound' : channel.order === 'inherit' ? 'rotated' : 'selected'
            diagnostic.assignment(this.db, key, session.track(target, policy))
          }
        }
        const attempt = session?.begin(this.membership(account), false)
        const trace: Trace = {
          key,
          channelId: channel.id,
          channelName: channel.name,
          upstreamId: channel.upstreamId,
          targetModel: target,
          accountName: account.name,
          model,
          endpoint: '/v1' + upstreamPath,
          ip,
          stream: streaming,
          start: Date.now(),
          strength: payload.reasoning?.effort ?? '默认',
          task: job?.task ?? 'API 调用',
          variant: !!job?.variant,
        }
        const observation = diagnostic.attempt(
          account.id,
          previous ? 'pinned' : pinned === account ? 'bound' : 'selected',
        )
        let result: unknown
        let status = 502
        let lease
        try {
          lease = await this.egress.acquire(storedLine(this.db, route), { signal })
          requireThat(
            !signal.aborted &&
              this.db.one(
                "SELECT 1 FROM accounts WHERE owner=? AND id=? AND channelId=? AND sealed=? AND status='正常' AND cooldown<=?",
                key.owner,
                account.id,
                channel.id,
                account.sealed,
                Date.now(),
              ),
            409,
            '账号或渠道已变更，已取消此次调用',
          )
          // 仅在真正准备向模型上游发起请求前才记录线路统计与耗时（排除核心冷启动耗时）。
          trace.line = { id: route.id, outlet: route.id === account.lineId ? 'primary' : 'backup' }
          trace.start = Date.now()
          observation.sending()
          const up = await through(this.config, lease, base + upstreamPath, {
            token: upstreamKey(this.db, account),
            body,
            signal,
          })
          observation.headers(up.statusCode ?? 502)
          saveLimits(this.db, account, limitsFrom(up.headers, target))
          // 只在上游明确拒绝请求、尚未返回任何内容时尝试下一账号。网络超时与中断不重放。
          if ([401, 429, 503].includes(up.statusCode ?? 0)) {
            status = up.statusCode!
            this.suspend(account, status, up.headers['retry-after'])
            if (i + 1 < list.length && !signal.aborted) {
              up.destroy()
              continue
            }
            if (status !== 401 && res)
              res.setHeader(
                'Retry-After',
                Math.ceil(retryDelay(up.headers['retry-after'], status) / 1000),
              )
          }
          if (streaming && up.statusCode === 200 && res) {
            const handled = chat
              ? await streamChat(res, up, signal, model, observation)
              : await stream(res, up, signal, observation, alias)
            result = handled.result
            status = handled.status
            signal.throwIfAborted()
            res.end()
          } else {
            const reply = await readUpstream(up)
            requireThat(!signal.aborted, 409, '调用已中断')
            result = chat
              ? chatResult(reply.data, model)
              : alias
                ? clientModel(reply.data, alias)
                : reply.data
            const parsed = resultStatus.safeParse(result).data
            if (!parsed || !(parsed.id || parsed.output))
              throw new Problem(502, '上游未返回 Responses 数据', reportedFailure(result))
            status = parsed.status === 'failed' || parsed.status === 'incomplete' ? 502 : 200
            if (status !== 200) observation.failure(reportedFailure(result) ?? 'incomplete')
            if (res) {
              res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
              res.end(chat || alias ? JSON.stringify(result) : reply.bytes)
            } else requireThat(status === 200, 502, '上游未完成生成')
          }
          return result
        } catch (e) {
          status = signal.aborted ? 499 : e instanceof Problem ? e.status : 502
          if (e instanceof Problem && e.diagnosticReason) observation.failure(e.diagnosticReason)
          if (signal.aborted)
            observation.failure(slot.controller.signal.aborted ? 'cancelled' : 'client_closed')
          if (slot.controller.signal.aborted) {
            const message =
              slot.controller.signal.reason === 'upstream'
                ? '上游或模型配置已变更，调用已中断'
                : '账号、密钥或渠道已变更，调用已中断'
            if (streaming && res?.headersSent && !res.destroyed && !res.writableEnded) {
              const event = { type: 'error', code: 'cancelled', message, status }
              res.end('\n\nevent: error\ndata: ' + JSON.stringify(event) + '\n\n')
              return
            }
            // 上游可能已开始处理，阻止支持此响应头的 SDK 收到 409 后自动重发。
            if (res && !res.headersSent) res.setHeader('x-should-retry', 'false')
            throw new Problem(409, message)
          }
          throw e
        } finally {
          attempt?.finish(status === 200)
          lease?.release()
          observation.finish(
            status,
            measure(this.db, this.config, trace, status, result, chat ? undefined : account),
            trace.line?.outlet,
          )
        }
      }
      throw new Problem(503, '没有可调度账号', 'no_account')
    })
  }
}
