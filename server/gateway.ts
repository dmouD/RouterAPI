import type { IncomingMessage, ServerResponse } from 'node:http'
import { once } from 'node:events'
import { createParser } from 'eventsource-parser'
import { z } from 'zod'
import { limits, modelField, Problem, requireThat, type Config } from './config.ts'
import { digest, type Store } from './store.ts'
import { clientIp, json, readJson } from './http.ts'
import {
  accounts,
  routedLine,
  ready,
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
import { catalog, type Job } from '../src/lib/workspace.ts'

const requestSchema = z.object({
  model: modelField,
  input: z.union([z.string(), z.array(z.unknown())]).optional(),
  stream: z.boolean().optional(),
  reasoning: z.object({ effort: z.string().max(32).optional() }).nullish(),
  previous_response_id: z.string().max(512).nullish(),
})
const resultStatus = z.object({
  status: z.string().optional(),
  id: z.string().optional(),
  output: z.array(z.unknown()).optional(),
})
const eventSchema = z.object({ type: z.string(), response: z.unknown().optional() })

async function stream(res: ServerResponse, up: IncomingMessage, signal: AbortSignal) {
  const isSSE = up.headers['content-type']?.toLowerCase().startsWith('text/event-stream')
  if (!isSSE || (up.headers['content-encoding'] && up.headers['content-encoding'] !== 'identity')) {
    up.destroy()
    throw new Problem(502, '上游未返回可识别的 SSE 事件流')
  }
  let result: unknown
  let terminal = false
  let status = 502
  const decoder = new TextDecoder()
  const parser = createParser({
    maxBufferSize: 32 * 1024 * 1024,
    onEvent(event) {
      if (terminal || event.data === '[DONE]') return
      let data: unknown
      try {
        data = JSON.parse(event.data)
      } catch {
        return
      }
      const parsed = eventSchema.safeParse(data)
      if (!parsed.success) return
      const { type, response } = parsed.data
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
      if (!res.write(chunk)) await once(res, 'drain', { signal })
      if (terminal) break
    }
    parser.feed(decoder.decode() + '\n\n')
  } catch {
    if (signal.aborted) throw new Problem(499, '客户端已断开')
  } finally {
    up.destroy()
  }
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
  constructor(db: Store, config: Config, plans: PlanPool, egress: EgressRuntime) {
    this.plans = plans
    this.egress = egress
    this.db = db
    this.config = config
  }

  async handle(req: IncomingMessage, res: ServerResponse, path: string) {
    const token = /^Bearer (rp-[a-zA-Z0-9_-]{43})$/i.exec(req.headers.authorization ?? '')?.[1]
    const key =
      token && this.db.one<APIKey>('SELECT * FROM keys WHERE hash=? AND active=1', digest(token))
    requireThat(key, 401, '需要有效的工作空间 API 密钥')
    if (key.scope === 'chatgpt') return this.plans.handle(key, req, res, path)
    if (req.method === 'GET' && path === '/v1/models') {
      const ids = catalog(ready(this.db, key.owner), '')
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
      await this.invoke(key, body, {
        endpoint: path,
        ip: clientIp(this.config, req),
        res,
        signal: controller.signal,
      })
    } finally {
      res.off('close', stop)
    }
  }

  private candidates(owner: string, model: string, previous?: string | null) {
    const pool = ready(this.db, owner)
    const eligible = pool.filter((a) => a.models.includes(model))
    if (previous) {
      const pinned = this.db.one<{ accountId: string }>(
        'SELECT accountId FROM bindings WHERE owner=? AND response=?',
        owner,
        previous,
      )
      const match = eligible.find((a) => a.id === pinned?.accountId)
      requireThat(match, 409, '前序响应不存在或其绑定账号不可用，请开启新对话')
      return [match]
    }
    if (
      !eligible.length &&
      pool.length &&
      !accounts(this.db, owner).some((a) => a.models.includes(model))
    ) {
      throw new Problem(400, '请求的模型不在当前工作空间的模型目录中')
    }
    requireThat(eligible.length, 503, '私人池暂无可调度该模型的账号')
    const cursorKey = owner + ':' + model
    const start = (this.cursors.get(cursorKey) ?? 0) % eligible.length
    this.cursors.set(cursorKey, (start + 1) % eligible.length)
    return eligible.slice(start).concat(eligible.slice(0, start))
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
    key: APIKey,
    raw: unknown,
    options: {
      endpoint: string
      ip: string
      res?: ServerResponse
      signal?: AbortSignal
      job?: Job
    },
  ): Promise<unknown> {
    requireThat(key.scope === 'api', 403, '套餐密钥不能调用 API Key 账号')
    const payload = requestSchema.parse(raw)
    const { model, previous_response_id: previous } = payload
    const { endpoint, ip, res, job } = options
    const streaming = !!payload.stream
    const signal = options.signal ?? new AbortController().signal
    requireThat(!streaming || (res && endpoint === '/v1/responses'), 400, '此请求不支持流式输出')
    const body = Buffer.from(JSON.stringify(raw))
    const list = this.candidates(key.owner, model, previous)
    for (const [i, candidate] of list.entries()) {
      requireThat(
        this.db.one('SELECT 1 FROM keys WHERE owner=? AND id=? AND active=1', key.owner, key.id),
        401,
        '密钥已停用或删除',
      )
      const account =
        i === 0
          ? candidate
          : ready(this.db, key.owner).find(
              (a) =>
                a.id === candidate.id && a.sealed === candidate.sealed && a.models.includes(model),
            )
      if (!account) continue
      const route = routedLine(this.db, key.owner, account)
      const trace: Trace = {
        key,
        accountName: account.name,
        model,
        endpoint,
        ip,
        stream: streaming,
        start: Date.now(),
        strength: payload.reasoning?.effort ?? '默认',
        task: job?.task ?? 'API 调用',
        variant: !!job?.variant,
      }
      let result: unknown
      let status = 502
      let lease
      try {
        lease = await this.egress.acquire(storedLine(this.db, route), { signal })
        // 仅在真正准备向模型上游发起请求前才记录线路统计与耗时（排除核心冷启动耗时）。
        trace.line = { id: route.id }
        trace.start = Date.now()
        const up = await through(this.config, lease, this.config.upstream + endpoint.slice(3), {
          token: upstreamKey(this.db, account),
          body,
          signal,
        })
        saveLimits(this.db, account, limitsFrom(up.headers, model))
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
          const handled = await stream(res, up, signal)
          result = handled.result
          status = handled.status
          res.end()
        } else {
          const reply = await readUpstream(up)
          result = reply.data
          const parsed = resultStatus.safeParse(result).data
          requireThat(parsed && (parsed.id || parsed.output), 502, '上游未返回 Responses 数据')
          status = parsed.status === 'failed' || parsed.status === 'incomplete' ? 502 : 200
          if (res) {
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
            res.end(reply.bytes)
          } else requireThat(status === 200, 502, '上游未完成生成')
        }
        return result
      } catch (e) {
        status = signal.aborted ? 499 : e instanceof Problem ? e.status : 502
        throw e
      } finally {
        lease?.release()
        measure(this.db, this.config, trace, status, result, account)
      }
    }
    throw new Problem(503, '没有可调度账号')
  }
}
