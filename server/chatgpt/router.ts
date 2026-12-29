import { once } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import { getSid, type Auth } from '../auth.ts'
import { idField, Problem, requireThat, type Config } from '../config.ts'
import { clientIp, json, readJson, personalAccess, requestOrigin } from '../http.ts'
import { measure } from '../meter.ts'
import { planPoolOrders, planPoolPolicies } from '../../src/lib/workspace.ts'
import { id as randomId, type Store } from '../store.ts'
import type { Resources } from '../resources.ts'
import type { EgressRuntime } from '../proxy/types.ts'
import { setRoute } from '../routes.ts'
import { Authorization } from './authorization.ts'
import { received, redirect } from './loopback.ts'
import { chatInput, listModels, respond, type ChatInput } from './inference.ts'
import { PlanOAuth, directFetch, type PlanFetch } from './oauth.ts'
import { Terminals } from './terminal.ts'
import { localCodex, type CodexProvider } from './codex.ts'
import { Management } from './management.ts'
import { PlanPool } from './pool.ts'
import type { ChannelTraffic } from '../channel-routing.ts'
import { channelIdField } from '../channels.ts'
import { Profiles, profileLabel } from './profiles.ts'

const picked = z.strictObject({ id: idField })
const start = z.strictObject({ id: idField.optional(), retry: z.boolean().optional() })
const chat = chatInput.extend({ id: idField })
const check = chat.pick({ id: true, model: true, confirm: true })
const lock = z.strictObject({
  lineId: idField,
  exitIp: z.union([z.ipv4(), z.ipv6()]),
  profileId: idField.optional(),
  confirm: z.literal(true),
})
const ticket = z.strictObject({ flow: idField })
const callbackPayload = ticket.extend({ callbackUrl: z.string().trim().min(1).max(16384) })
const optionalFlow = z.strictObject({ flow: idField.optional() })
const poolPolicy = z.strictObject({ policy: z.enum(planPoolPolicies) })
const poolOrder = z.strictObject({ order: z.enum(planPoolOrders) })
const confirmed = ticket.extend({ confirm: z.literal(true) })
const generate = confirmed.extend({ newAccount: z.literal(true).optional() })

export class ChatGPT {
  private db: Store
  private config: Config
  private auth: Auth
  private profiles: Profiles
  private resources: Resources
  private checking = new Set<string>()
  management: Management
  pool: PlanPool
  authorization: Authorization
  terminals: Terminals
  constructor(
    db: Store,
    config: Config,
    auth: Auth,
    resources: Resources,
    egress: EgressRuntime,
    traffic: ChannelTraffic,
    direct: PlanFetch = directFetch,
    codex: CodexProvider = localCodex(config),
  ) {
    this.db = db
    this.config = config
    this.auth = auth
    this.resources = resources
    this.profiles = new Profiles(db, config, direct, egress)
    this.management = new Management(db, this.profiles, codex)
    this.pool = new PlanPool(db, this.profiles, config, this.management, traffic)
    this.profiles.onReset = (owner, profileId) => {
      this.pool.remove(owner, profileId)
      void this.management.disconnect(owner, profileId)
    }
    this.terminals = new Terminals(db, this.profiles)
    this.profiles.onChange = (owner) => this.terminals.disconnect(owner)
    this.authorization = new Authorization(db, this.profiles, new PlanOAuth(direct))
  }
  close() {
    this.pool.close()
    this.terminals.close()
    this.authorization.close()
    this.profiles.close()
    return this.management.close()
  }

  private status(owner: string) {
    const { welcome, profiles } = this.profiles.status(owner)
    return {
      welcome,
      profiles: profiles.map((p) => ({ ...p, management: this.management.status(owner, p.id) })),
    }
  }

  async handle(
    owner: string | undefined,
    path: string,
    req: IncomingMessage,
    res: ServerResponse,
    external: boolean,
  ) {
    const directLocal = !external && personalAccess(this.config, req)
    const allowed = directLocal || this.config.allowRemotePlan
    if (path.startsWith('/api/chatgpt/terminal/')) {
      requireThat(
        directLocal &&
          req.method === 'POST' &&
          !req.headers.origin &&
          !req.headers.cookie &&
          !req.headers['sec-fetch-site'],
        403,
        '仅允许本机终端访问',
      )
      return this.terminal(path, req, res)
    }
    if (directLocal && path === '/api/chatgpt/received' && req.method === 'GET')
      return received(res)
    requireThat(owner, 401, '工作空间登录已过期，请重新登录')
    if (path === '/api/chatgpt/status' && req.method === 'POST') {
      await readJson(req)
      requireThat(this.auth.current(req)?.id === owner, 401, '工作空间登录已过期')
      return json(
        res,
        allowed
          ? {
              local: true,
              remote: !directLocal,
              poolPolicy: this.pool.policy(owner),
              poolOrder: this.pool.order(owner),
              terminalUntil: directLocal ? this.terminals.status(owner) : null,
              ...this.status(owner),
            }
          : {
              local: false,
              profiles: [],
              welcome: false,
            },
      )
    }
    requireThat(allowed, 403, 'ChatGPT 套餐连接仅供个人在本机运行的 RouterAPI 使用')
    const binding = {
      owner,
      sid: getSid(req),
      origin: requestOrigin(this.config, req, external),
      manual: !directLocal,
    }
    if (path === '/api/chatgpt/management/open' && req.method === 'GET') {
      const flow = idField.parse(new URL(req.url ?? path, binding.origin).searchParams.get('flow'))
      return redirect(res, this.management.open(binding, flow))
    }
    if (
      req.method === 'GET' &&
      (path === '/api/chatgpt/authorize' || path === '/api/chatgpt/finish')
    ) {
      return this.authorization.navigate(binding, req, res, path)
    }
    requireThat(req.method === 'POST', 405, '请使用 POST')
    const body = await readJson(req, path === '/api/chatgpt/chat' ? 1024 * 1024 : undefined)
    requireThat(this.auth.current(req)?.id === owner, 401, '工作空间登录已过期')
    switch (path) {
      case '/api/chatgpt/route':
        return json(
          res,
          await setRoute(
            this.db,
            owner,
            'chatgpt',
            body,
            (id) => this.resources.recheck(owner, id),
            () => !res.destroyed && this.auth.current(req)?.id === owner,
          ),
        )
      case '/api/chatgpt/management/start': {
        this.auth.limiter.allow('codex-login:' + owner, 6)
        const { id } = picked.extend({ confirm: z.literal(true) }).parse(body)
        const result = await this.management.start(binding, id)
        if (res.destroyed) return this.management.cancel(binding.sid, result.flow)
        return json(res, result)
      }
      case '/api/chatgpt/management/progress': {
        this.auth.limiter.allow('codex-progress:' + owner, 90)
        return json(res, this.management.progress(binding, ticket.parse(body).flow))
      }
      case '/api/chatgpt/management/callback': {
        this.auth.limiter.allow('codex-callback:' + owner, 20)
        const { flow, callbackUrl } = callbackPayload.parse(body)
        return json(res, await this.management.submitCallback(binding, flow, callbackUrl))
      }
      case '/api/chatgpt/management/confirm':
        return json(res, this.management.confirm(binding, confirmed.parse(body).flow))
      case '/api/chatgpt/management/cancel':
        this.management.cancel(binding.sid, ticket.parse(body).flow)
        return json(res, {})
      case '/api/chatgpt/management/snapshots':
        this.auth.limiter.allow('codex-snapshots:' + owner, 90)
        return json(res, this.management.snapshots(owner))
      case '/api/chatgpt/management/refresh': {
        this.auth.limiter.allow('codex-refresh:' + owner, 10)
        const { id } = picked.parse(body)
        const result = await this.management.refresh(owner, id)
        requireThat(this.auth.current(req)?.id === owner, 401, '工作空间登录已过期')
        return json(res, result)
      }
      case '/api/chatgpt/management/disconnect': {
        const { id } = picked.extend({ confirm: z.literal(true) }).parse(body)
        this.profiles.load(owner, id)
        return json(res, await this.management.disconnect(owner, id))
      }
      case '/api/chatgpt/connect/lock': {
        const { lineId, exitIp, profileId } = lock.parse(body)
        const line = { lineId, exitIp }
        const locked = await this.authorization.lock(binding, line, profileId, () =>
          this.resources.recheck(owner, lineId),
        )
        if (res.destroyed) return this.authorization.cancel(binding.sid, locked.flow)
        return json(res, locked)
      }
      case '/api/chatgpt/connect/generate': {
        this.auth.limiter.allow('chatgpt-auth:' + owner, 10)
        const { flow, newAccount } = generate.parse(body)
        return json(res, await this.authorization.generate(binding, flow, newAccount))
      }
      case '/api/chatgpt/connect/progress': {
        this.auth.limiter.allow('chatgpt-progress:' + owner, 90)
        const { flow } = ticket.parse(body)
        return json(res, this.authorization.progress(binding, flow))
      }
      case '/api/chatgpt/connect/callback': {
        this.auth.limiter.allow('chatgpt-callback:' + owner, 20)
        const { flow, callbackUrl } = callbackPayload.parse(body)
        return json(res, await this.authorization.submitConnection(binding, flow, callbackUrl))
      }
      case '/api/chatgpt/connect/complete': {
        const { flow } = confirmed.parse(body)
        return json(res, this.authorization.complete(binding, flow))
      }
      case '/api/chatgpt/connect/cancel':
        this.authorization.cancel(binding.sid, ticket.parse(body).flow)
        return json(res, {})
    }
    if (path === '/api/chatgpt/start') {
      this.auth.limiter.allow('chatgpt-auth:' + owner, 10)
      const { id, retry } = start.parse(body)
      return json(res, await this.authorization.start(binding, id, retry))
    }
    if (path === '/api/chatgpt/callback') {
      this.auth.limiter.allow('chatgpt-callback:' + owner, 20)
      const { flow, callbackUrl } = callbackPayload.parse(body)
      return json(res, await this.authorization.submitDirect(binding, flow, callbackUrl))
    }
    if (path === '/api/chatgpt/cancel') {
      const { flow } = optionalFlow.parse(body)
      this.authorization.cancel(binding.sid, flow)
      return json(res, {})
    }
    if (path === '/api/chatgpt/welcome') {
      this.profiles.acknowledge(owner)
      return json(res, {})
    }
    if (path === '/api/chatgpt/pair') {
      requireThat(directLocal, 403, '终端配对仅供本机使用')
      this.auth.limiter.allow('pair:' + owner, 8)
      const { id, code } = picked.extend({ code: z.string().regex(/^\d{8}$/) }).parse(body)
      this.terminals.approve(owner, binding.sid, id, code)
      return json(res, {})
    }
    if (path === '/api/chatgpt/unpair') {
      requireThat(directLocal, 403, '终端配对仅供本机使用')
      this.terminals.disconnect(owner)
      return json(res, {})
    }
    if (path === '/api/chatgpt/pool') {
      const { id, join, channelId } = picked
        .extend({
          join: z.boolean(),
          confirm: z.literal(true),
          channelId: channelIdField.optional(),
        })
        .parse(body)
      this.pool.set(owner, id, join, channelId)
      return json(res, {})
    }
    if (path === '/api/chatgpt/pool/policy') {
      const { policy } = poolPolicy.parse(body)
      return json(res, this.pool.setPolicy(owner, policy))
    }
    if (path === '/api/chatgpt/pool/order') {
      const { order } = poolOrder.parse(body)
      return json(res, this.pool.setOrder(owner, order))
    }
    if (path === '/api/chatgpt/pool/prioritize') {
      const { id } = picked.parse(body)
      this.pool.prioritize(owner, id)
      return json(res, {})
    }
    if (path === '/api/chatgpt/check') {
      const { id, model } = check.parse(body)
      this.auth.limiter.allow('chatgpt-check:' + owner, 8)
      requireThat(!this.checking.has(id), 409, '当前账号正在质检，请稍后再试')
      this.checking.add(id)
      try {
        return json(res, await this.quality(owner, id, model, req, res))
      } finally {
        this.checking.delete(id)
      }
    }
    if (path === '/api/chatgpt/chat') {
      const { id, ...input } = chat.parse(body)
      this.auth.limiter.allow('chatgpt-chat:' + owner, 30)
      return this.chat(owner, id, input, req, res)
    }
    const { id } = picked.parse(body)
    switch (path) {
      case '/api/chatgpt/select':
        this.profiles.select(owner, id)
        return json(res, {})
      case '/api/chatgpt/signout':
      case '/api/chatgpt/forget':
        this.profiles.load(owner, id)
        this.authorization.cancelProfile(id)
        return json(res, await this.profiles.signOut(owner, id, path.endsWith('/forget')))
      case '/api/chatgpt/models': {
        this.auth.limiter.allow('chatgpt-models:' + owner, 60)
        const { network, token, signal } = await this.profiles.access(owner, id)
        requireThat(this.auth.current(req)?.id === owner, 401, '登录已过期')
        const models = await listModels(
          network,
          token,
          AbortSignal.any([signal, AbortSignal.timeout(20000)]),
        )
        return json(res, models)
      }
      default:
        throw new Problem(404, '未找到此 ChatGPT 操作')
    }
  }

  private async terminal(path: string, req: IncomingMessage, res: ServerResponse) {
    const body = await readJson(req, path.endsWith('/chat') ? 1024 * 1024 : undefined)
    if (path === '/api/chatgpt/terminal/open') {
      this.auth.limiter.allow('terminal:open', 10)
      return json(res, this.terminals.issue())
    }
    const session = this.terminals.get(req.headers.authorization)
    if (path === '/api/chatgpt/terminal/close') {
      session.close()
      return json(res, {})
    }
    if (path === '/api/chatgpt/terminal/status') return json(res, { ready: !!session.grant })
    const grant = session.grant
    requireThat(grant, 403, '请在浏览器中确认配对')
    const { owner, profileId } = grant
    const signal = AbortSignal.any([
      grant.stop.signal,
      AbortSignal.timeout(Math.max(0, session.expires - Date.now())),
    ])
    if (path === '/api/chatgpt/terminal/models') {
      this.auth.limiter.allow('chatgpt-models:' + owner, 60)
      const access = await this.profiles.access(owner, profileId)
      return json(
        res,
        await listModels(
          access.network,
          access.token,
          AbortSignal.any([access.signal, signal, AbortSignal.timeout(20000)]),
        ),
      )
    }
    requireThat(path === '/api/chatgpt/terminal/chat', 404, '未找到此终端操作')
    this.auth.limiter.allow('chatgpt-chat:' + owner, 30)
    return this.chat(owner, profileId, chatInput.parse(body), req, res, signal)
  }

  private async quality(
    owner: string,
    id: string,
    model: string,
    req: IncomingMessage,
    res: ServerResponse,
  ) {
    const access = await this.profiles.access(owner, id)
    const signal = AbortSignal.any([access.signal, AbortSignal.timeout(this.config.timeout)])
    const guard = () => {
      requireThat(!res.destroyed && this.auth.current(req)?.id === owner, 401, '登录已过期')
      requireThat(!signal.aborted, 409, '连接已切换或检查超时，请重新选择账号')
    }
    guard()
    const { models } = await listModels(access.network, access.token, signal)
    guard()
    requireThat(
      models.some((m) => m.slug === model),
      422,
      '所选模型已不在此账号的模型目录中',
    )
    const marker = 'ready-' + randomId().slice(0, 12)
    const input = chatInput.parse({
      model,
      confirm: true,
      input: [
        { role: 'user', content: 'Reply with exactly this string and no other text: ' + marker },
      ],
    })
    const start = Date.now()
    let status = 502
    let result: unknown
    let answer = ''
    let overflow = false
    const abort = new AbortController()
    const stop = () => abort.abort()
    res.once('close', stop)
    try {
      result = await respond(
        access.network,
        access.token,
        AbortSignal.any([abort.signal, signal]),
        input,
        async (delta) => {
          if (answer.length + delta.length > 256) overflow = true
          if (!overflow) answer += delta
        },
      )
      guard()
      requireThat(
        !overflow && answer.trim() === marker,
        422,
        '模型没有按要求返回质检文本，主授权仍保留',
      )
      status = 200
    } catch (error) {
      status =
        abort.signal.aborted || access.signal.aborted
          ? 499
          : error instanceof Problem
            ? error.status
            : 502
      throw error
    } finally {
      res.off('close', stop)
      measure(
        this.db,
        this.config,
        {
          key: { owner, id: 'chatgpt-check', name: 'ChatGPT 套餐 · 模型质检' },
          line: access.line,
          accountName: profileLabel(id),
          model,
          endpoint: '/v1/responses',
          stream: true,
          strength: '默认',
          task: 'ChatGPT 质检',
          variant: false,
          ip: clientIp(this.config, req),
          start,
        },
        status,
        result,
      )
      this.pool.pause(owner, id, status)
      this.management.afterUsage(owner, id, status)
      if (status !== 499 && status !== 409)
        this.profiles.recordCheck(owner, id, access.sealed, {
          model,
          status,
          checkedAt: start,
          duration: Date.now() - start,
        })
    }
    return { model, status, checkedAt: start, duration: Date.now() - start }
  }

  private async chat(
    owner: string,
    id: string,
    payload: ChatInput,
    req: IncomingMessage,
    res: ServerResponse,
    terminal?: AbortSignal,
  ) {
    const { network, token, signal: account, line } = await this.profiles.access(owner, id)
    requireThat(
      !res.destroyed && (terminal ? !terminal.aborted : this.auth.current(req)?.id === owner),
      401,
      '登录已过期',
    )
    const abort = new AbortController()
    const stop = () => abort.abort()
    res.once('close', stop)
    const signal = AbortSignal.any([
      abort.signal,
      account,
      ...(terminal ? [terminal] : []),
      AbortSignal.timeout(this.config.timeout),
    ])
    const start = Date.now()
    let status = 502
    let result: unknown
    try {
      result = await respond(network, token, signal, payload, async (text) => {
        signal.throwIfAborted()
        if (!res.headersSent)
          res.writeHead(200, {
            'Content-Type': 'application/x-ndjson; charset=utf-8',
            'X-Accel-Buffering': 'no',
          })
        if (!res.write(JSON.stringify({ text }) + '\n')) await once(res, 'drain', { signal })
      })
      status = 200
      res.end('{"done":true}\n')
    } catch (e) {
      status =
        abort.signal.aborted || account.aborted || terminal?.aborted
          ? 499
          : e instanceof Problem
            ? e.status
            : 502
      if (!res.headersSent) throw e
      if (!res.destroyed)
        res.end(
          JSON.stringify({
            error: { status, message: e instanceof Problem ? e.message : '连接中断，请重试' },
          }) + '\n',
        )
    } finally {
      res.off('close', stop)
      this.pool.pause(owner, id, status)
      this.management.afterUsage(owner, id, status)
      measure(
        this.db,
        this.config,
        {
          key: {
            owner,
            id: terminal ? 'chatgpt-cli' : 'chatgpt',
            name: terminal ? 'ChatGPT 套餐 · 终端' : 'ChatGPT 套餐',
          },
          accountName: profileLabel(id),
          model: payload.model,
          line,
          endpoint: '/v1/responses',
          stream: true,
          strength: '默认',
          task: 'ChatGPT 对话',
          variant: false,
          ip: clientIp(this.config, req),
          start,
        },
        status,
        result,
      )
    }
  }
}
