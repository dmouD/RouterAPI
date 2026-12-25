import { once } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import { idField, modelField, Problem, requireThat, type Config } from '../config.ts'
import { json, personalAccess, readJson } from '../http.ts'
import { measure, type LineAttempt } from '../meter.ts'
import { lineStates, routedLine, type APIKey } from '../repository.ts'
import { selectOutlet, type OutletBinding } from '../../src/lib/workspace.ts'
import { id, type Store } from '../store.ts'
import { PlanError, responses, type PlanEvent } from './inference.ts'
import { enabled } from './oauth.ts'
import { profileLabel, type Profiles } from './profiles.ts'

const record = z.record(z.string(), z.unknown())
const input = z.strictObject({
  model: modelField,
  input: z.union([z.string().min(1), z.array(record).min(1)]),
  instructions: z.string().nullish(),
  stream: z.boolean().default(false),
  store: z.literal(false).optional(),
  reasoning: z
    .object({ effort: z.string().max(32).nullish() })
    .passthrough()
    .nullish(),
  text: record.optional(),
  include: z.array(z.string()).optional(),
  tools: z
    .array(
      z
        .object({
          type: z.enum(['function', 'custom', 'namespace', 'web_search', 'web_search_preview']),
        })
        .passthrough(),
    )
    .optional(),
  tool_choice: z.union([z.string(), record]).optional(),
  parallel_tool_calls: z.boolean().optional(),
  prompt_cache_key: z.string().max(512).optional(),
  service_tier: z.string().max(64).optional(),
})
function parseRequest(body: unknown) {
  const raw = record.parse(body)
  requireThat(raw.store !== true, 400, '套餐请求不支持保存响应，请使用 store: false')
  requireThat(!raw.previous_response_id, 400, '套餐请求不保存对话，请在 input 中提供完整上下文')
  const extra = Object.keys(raw).filter((k) => !Object.hasOwn(input.shape, k))
  if (extra.length) {
    const key = extra.find((k) => /^[a-z_]{1,40}$/.test(k))
    throw new Problem(400, '套餐请求不支持该字段' + (key ? '（' + key + '）' : ''))
  }
  const value = input.parse(raw)
  const turns =
    typeof value.input === 'string'
      ? [{ role: 'user', content: value.input }]
      : value.input.map((t) => (t.role === 'system' ? { ...t, role: 'developer' } : t))
  return { ...value, input: turns }
}
type Member = { profileId: string; membership: string; model: string }
type Request = { owner: string; profileId: string; keyId: string; controller: AbortController }

// 只返回 Responses 协议的数据，不暴露供应商附带的账号资料、授权头或原始错误正文。
const resultFields = new Set([
  'id',
  'object',
  'created_at',
  'completed_at',
  'status',
  'error',
  'incomplete_details',
  'instructions',
  'model',
  'output',
  'parallel_tool_calls',
  'reasoning',
  'store',
  'text',
  'tool_choice',
  'tools',
  'usage',
  'service_tier',
  'output_text',
  'metadata',
])
function publicResult(data: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(data).filter(([key]) => resultFields.has(key)))
}
const eventFields = new Set([
  'type',
  'sequence_number',
  'output_index',
  'item',
  'item_id',
  'content_index',
  'annotation_index',
  'annotation',
  'part',
  'delta',
  'text',
  'logprobs',
  'refusal',
  'summary_index',
  'arguments',
  'name',
  'call_id',
  'input',
  'action',
  'search_results',
])
function publicEvent(frame: PlanEvent) {
  const data = Object.fromEntries(Object.entries(frame).filter(([key]) => eventFields.has(key)))
  if (frame.response) data.response = publicResult(frame.response)
  return data
}

export class PlanPool {
  private db: Store
  private profiles: Profiles
  private config: Config
  private cursor = new Map<string, number>()
  private active = new Set<Request>()
  constructor(db: Store, profiles: Profiles, config: Config) {
    this.db = db
    this.profiles = profiles
    this.config = config
  }
  set(owner: string, profileId: string, join: boolean) {
    this.db.atomic(() => {
      const account = this.profiles.load(owner, profileId)
      if (join) {
        requireThat(
          account.lockedUntil <= Date.now() && enabled(account.data),
          409,
          '请先完成 ChatGPT 套餐主授权',
        )
        if (account.lineId) routedLine(this.db, owner, account)
        requireThat(
          this.db.one('SELECT 1 FROM chatgpt_checks WHERE profileId=? AND status=200', profileId),
          409,
          '至少需要一个通过质检的模型才能加入套餐号池',
        )
        this.db.run(
          `INSERT INTO chatgpt_pool(owner,profileId,membership) VALUES (?,?,?)
        ON CONFLICT(profileId) DO UPDATE SET membership=excluded.membership,paused=0 WHERE paused<>0`,
          owner,
          profileId,
          id(),
        )
      } else this.remove(owner, profileId)
    })
  }
  remove(owner: string, profileId: string) {
    this.db.run('DELETE FROM chatgpt_pool WHERE owner=? AND profileId=?', owner, profileId)
    for (const request of this.active)
      if (request.owner === owner && request.profileId === profileId) request.controller.abort()
  }
  stopKey(keyId: string) {
    for (const request of this.active) if (request.keyId === keyId) request.controller.abort()
  }
  close() {
    for (const request of this.active) request.controller.abort()
    this.cursor.clear()
  }
  pause(owner: string, profileId: string, status: number, membership?: string) {
    if (![401, 403, 429].includes(status)) return
    this.db.run(
      'UPDATE chatgpt_pool SET paused=? WHERE owner=? AND profileId=? AND (? IS NULL OR membership=?)',
      status,
      owner,
      profileId,
      membership ?? null,
      membership ?? null,
    )
  }
  private members(owner: string) {
    // 触发限制后停止自动分配，等用户主动处理，绝不把同一个请求发给另一个账号。
    const paused = this.db.one<{ paused: number }>(
      'SELECT paused FROM chatgpt_pool WHERE owner=? AND paused<>0 LIMIT 1',
      owner,
    )
    if (paused)
      throw new Problem(
        paused.paused === 429 ? 429 : 403,
        'ChatGPT 套餐号池已暂停，请在「我的号池」核对授权和用量后手动处理',
      )
    const lines = lineStates(this.db, owner)
    return this.db
      .all<Member & OutletBinding>(
        `SELECT p.profileId,p.membership,c.model,b.lineId,b.exitIp,b.backupLineId,b.backupExitIp,b.policy
      FROM chatgpt_pool p
      JOIN chatgpt_checks c ON c.profileId=p.profileId AND c.status=200
      LEFT JOIN chatgpt_lines b ON b.owner=p.owner AND b.profileId=p.profileId
      WHERE p.owner=? AND p.paused=0
      ORDER BY p.rowid,c.checkedAt DESC`,
        owner,
      )
      .filter((m) => m.lineId == null || selectOutlet(m, lines))
  }
  private select(owner: string, model: string, pin?: string) {
    const eligible = this.members(owner).filter(
      (m) => m.model === model && (!pin || m.profileId === pin),
    )
    requireThat(
      eligible.length,
      503,
      '套餐号池暂无此模型可用的账号，请先完成授权、模型质检并加入号池',
    )
    const key = owner + ':' + model
    const index = pin ? 0 : (this.cursor.get(key) ?? 0) % eligible.length
    if (!pin) this.cursor.set(key, (index + 1) % eligible.length)
    return eligible[index]
  }
  private checkKey(key: APIKey) {
    requireThat(
      this.db.one(
        "SELECT 1 FROM keys WHERE id=? AND owner=? AND active=1 AND scope='chatgpt'",
        key.id,
        key.owner,
      ),
      401,
      '套餐密钥已停用或删除',
    )
  }
  async handle(key: APIKey, req: IncomingMessage, res: ServerResponse, path: string) {
    // 上游可能已经消耗额度。明确通知支持该响应头的 SDK 不要自动重放。
    res.setHeader('x-should-retry', 'false')
    requireThat(personalAccess(this.config, req), 403, 'ChatGPT 套餐密钥仅供本人在本机使用')
    const { owner } = key
    const pin = idField.optional().parse(req.headers['x-routerapi-profile'])
    if (path === '/v1/models' && req.method === 'GET') {
      const ids = new Set(
        this.members(owner)
          .filter((m) => !pin || m.profileId === pin)
          .map((m) => m.model),
      )
      return json(res, {
        object: 'list',
        data: [...ids].map((id) => ({ id, object: 'model', owned_by: 'chatgpt_plan' })),
      })
    }
    requireThat(
      path === '/v1/responses' && req.method === 'POST',
      404,
      '套餐号池提供 Models 和 Responses 接口',
    )
    const payload = parseRequest(await readJson(req, 16 * 1024 * 1024))
    this.checkKey(key)
    const { model, stream } = payload
    const { profileId, membership } = this.select(owner, model, pin)
    const controller = new AbortController()
    const request = { owner, keyId: key.id, profileId, controller }
    this.active.add(request)
    const stop = () => controller.abort()
    res.once('close', stop)
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(this.config.timeout)])
    const start = Date.now()
    let status = 502
    let result: unknown
    let line: LineAttempt | undefined
    try {
      const access = await this.profiles.access(owner, profileId, {
        membership,
        signal,
      })
      const { network, token } = access
      line = access.line
      this.checkKey(key)
      requireThat(
        !res.destroyed &&
          !signal.aborted &&
          this.members(owner).some((m) => m.membership === membership && m.model === model),
        409,
        '套餐号池已变更，已取消此次调用',
      )
      res.setHeader('x-routerapi-profile', profileId)
      const completed = await responses(network, token, signal, payload, async (frame) => {
        if (!stream) return
        if (!res.headersSent)
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'X-Accel-Buffering': 'no',
          })
        if (
          !res.write(
            'event: ' + frame.type + '\ndata: ' + JSON.stringify(publicEvent(frame)) + '\n\n',
          )
        )
          await once(res, 'drain', { signal })
      })
      result = completed
      status = 200
      if (stream) res.end()
      else json(res, publicResult(completed))
    } catch (error) {
      status =
        error instanceof Problem && [401, 403].includes(error.status)
          ? error.status
          : controller.signal.aborted
            ? 499
            : signal.aborted
              ? 504
              : error instanceof Problem
                ? error.status
                : 502
      this.pause(owner, profileId, status, membership)
      if (res.destroyed) return
      const upstream = error instanceof PlanError ? error : undefined
      const detail = {
        message:
          status === 499
            ? '套餐授权或密钥已撤销，调用已中断'
            : error instanceof Problem
              ? error.message
              : '未能完成套餐调用',
        type: status === 429 ? 'rate_limit_error' : 'request_error',
        code: upstream?.code ?? (status === 499 ? 'cancelled' : 'plan_request_failed'),
        param: upstream?.param,
      }
      if (res.headersSent)
        res.end(
          'event: error\ndata: ' + JSON.stringify({ ...detail, type: 'error', status }) + '\n\n',
        )
      else {
        if (upstream?.requestId) res.setHeader('x-request-id', upstream.requestId)
        json(res, { error: detail }, status === 499 ? 409 : status)
      }
    } finally {
      this.active.delete(request)
      res.off('close', stop)
      measure(
        this.db,
        this.config,
        {
          key,
          line,
          accountName: profileLabel(profileId),
          model,
          stream,
          endpoint: path,
          strength: payload.reasoning?.effort ?? '默认',
          task: 'ChatGPT API',
          variant: false,
          ip: req.socket.remoteAddress ?? '',
          start,
        },
        status,
        result,
      )
    }
  }
}
