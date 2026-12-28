import { once } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import { idField, modelField, Problem, requireThat, type Config } from '../config.ts'
import { clientIp, json, planAccess, readJson } from '../http.ts'
import { measure, type LineAttempt } from '../meter.ts'
import { lineStates, routedLine, type APIKey } from '../repository.ts'
import {
  AFFINITY_TTL_MS,
  decayTokens,
  orderPlanSeats,
  type PlanSeatInput,
} from '../../src/lib/plan-scheduler.ts'
import {
  selectOutlet,
  type OutletBinding,
  type PlanPoolOrder,
  type PlanPoolPolicy,
} from '../../src/lib/workspace.ts'
import { digest, id, type Store } from '../store.ts'
import { PlanError, responses, safeSessionId, safeTurnState, type PlanEvent } from './inference.ts'
import type { Management } from './management.ts'
import { enabled } from './oauth.ts'
import { isRecord, normalizeAgentCall, normalizePlanTools } from './plan-tools.ts'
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
  text: record.nullish(),
  include: z.array(z.string()).optional(),
  tools: z
    .array(
      z
        .object({
          type: z.enum([
            'function',
            'custom',
            'namespace',
            'web_search',
            'web_search_preview',
            'tool_search',
            'local_shell',
            'apply_patch',
          ]),
        })
        .passthrough(),
    )
    .optional(),
  tool_choice: z.union([z.string(), record]).optional(),
  parallel_tool_calls: z.boolean().optional(),
  prompt_cache_key: z.string().max(512).nullish(),
  prompt_cache_retention: z.enum(['in_memory', '24h']).nullish(),
  service_tier: z.string().max(64).nullish(),
  // Codex CLI / IDE 插件会附带 client_metadata（如 x-codex-installation-id）；接收后剥离，不转发给 OpenAI 公开 /v1/responses。
  client_metadata: record.nullish(),
})
const safeTypeName = /^[a-z][a-z0-9_]{0,40}$/
const baselineInputTypes = new Set([
  'message',
  'reasoning',
  'function_call',
  'function_call_output',
  'custom_tool_call',
  'custom_tool_call_output',
  'web_search_call',
  'additional_tools',
  'item_reference',
  'compaction',
])
const baselineContentTypes = new Set([
  'input_text',
  'output_text',
  'input_image',
  'input_file',
  'refusal',
])

function downgradePlainAgentMessage(item: Record<string, unknown>): Record<string, unknown> | null {
  if (item.encrypted_content != null) return null
  const parts =
    typeof item.content === 'string' ? [{ type: 'input_text', text: item.content }] : item.content
  if (!Array.isArray(parts) || !parts.length) return null
  const texts: string[] = []
  for (const part of parts) {
    if (
      !isRecord(part) ||
      part.encrypted_content != null ||
      (part.type !== 'input_text' && part.type !== 'output_text') ||
      typeof part.text !== 'string'
    )
      return null
    texts.push(part.text)
  }
  const body = texts.join('\n')
  if (!body.trim()) return null
  const author = typeof item.author === 'string' ? item.author.trim() : ''
  const recipient = typeof item.recipient === 'string' ? item.recipient.trim() : ''
  const header =
    author && recipient
      ? `[agent_message from ${author} to ${recipient}]`
      : author
        ? `[agent_message from ${author}]`
        : '[agent_message]'
  return {
    type: 'message',
    role: 'user',
    content: [{ type: 'input_text', text: header + '\n' + body }],
  }
}

// 将 Codex 扩展输入项降级兼容到 OpenAI 套餐共享（Sign in with ChatGPT）公开白名单：
// - 纯文本 agent_message 降级为普通 user message（含加密帧时不篡改，交给上游与诊断暴露）；
// - configuration_update 折叠至请求级 reasoning.effort 并从 input 移除；
// - compaction_trigger 与内部透传字段安全剥离。
export function normalizePlanInput(turns: Record<string, unknown>[]) {
  const normalized: Record<string, unknown>[] = []
  let reasoningEffort: string | undefined
  for (const rawItem of turns) {
    const item =
      'internal_chat_message_metadata_passthrough' in rawItem
        ? Object.fromEntries(
            Object.entries(rawItem).filter(
              ([k]) => k !== 'internal_chat_message_metadata_passthrough',
            ),
          )
        : rawItem
    if (item.type === 'compaction_trigger') continue
    if (item.type === 'configuration_update') {
      const effort = isRecord(item.reasoning) ? item.reasoning.effort : undefined
      if (typeof effort === 'string' && effort.trim().length > 0 && effort.trim().length <= 32) {
        reasoningEffort = effort.trim()
      }
      continue
    }
    if (item.type === 'agent_message') {
      const downgraded = downgradePlainAgentMessage(item)
      normalized.push(downgraded ?? item)
      continue
    }
    normalized.push(item.role === 'system' ? { ...item, role: 'developer' } : item)
  }
  return { input: normalized, reasoningEffort }
}

// 上游拒绝输入或未细分不支持的能力时，仅提取非敏感结构标签，
// 不包含任何正文、参数值、URL 或密钥，便于定位具体是哪类输入项触发了限制。
export function inspectInputCapabilities(turns: Record<string, unknown>[]): string[] {
  const tags = new Set<string>()
  const add = (tag: string) => {
    if (tags.size < 6) tags.add(tag)
  }
  for (const item of turns) {
    const rawType = typeof item.type === 'string' ? item.type : ''
    const topType = safeTypeName.test(rawType) ? rawType : item.role ? 'message' : 'unknown'
    if (rawType && !baselineInputTypes.has(topType)) add(topType)
    if (
      typeof item.encrypted_content === 'string' &&
      item.encrypted_content &&
      topType !== 'reasoning' &&
      topType !== 'compaction'
    ) {
      add(`${topType}:encrypted_content`)
    }
    if (typeof item.namespace === 'string' && item.namespace) {
      add(`${topType}:namespace`)
    }
    if (Array.isArray(item.content)) {
      for (const part of item.content) {
        if (!isRecord(part) || typeof part.type !== 'string') continue
        if (!safeTypeName.test(part.type)) continue
        if (!baselineContentTypes.has(part.type)) add(`${topType}:${part.type}`)
        if (part.type === 'input_image' && part.detail === 'original') {
          add('input_image:detail_original')
        }
      }
    }
    if (Array.isArray(item.output)) {
      for (const part of item.output) {
        if (!isRecord(part) || typeof part.type !== 'string') continue
        if (!safeTypeName.test(part.type)) continue
        if (part.type !== 'input_text') add(`${topType}:${part.type}`)
        if (part.type === 'input_image' && part.detail === 'original') {
          add('input_image:detail_original')
        }
      }
    }
  }
  return [...tags]
}

function parseRequest(body: unknown) {
  const raw = record.parse(body)
  requireThat(raw.store !== true, 400, '套餐请求不支持保存响应，请使用 store: false')
  requireThat(!raw.previous_response_id, 400, '套餐请求不保存对话，请在 input 中提供完整上下文')
  const extra = Object.keys(raw).filter((k) => !Object.hasOwn(input.shape, k))
  if (extra.length) {
    const key = extra.find((k) => /^[a-z_]{1,40}$/.test(k))
    throw new Problem(400, '套餐请求不支持该字段' + (key ? '（' + key + '）' : ''))
  }
  // 套餐不接收客户端元数据或缓存保留期限，保留可用的 prompt_cache_key。
  const {
    client_metadata: _ignored,
    prompt_cache_retention: _retention,
    ...value
  } = input.parse(raw)
  const normalized = normalizePlanInput(
    typeof value.input === 'string' ? [{ role: 'user', content: value.input }] : value.input,
  )
  const { tools, input: turns } = normalizePlanTools(value, normalized.input)
  requireThat(turns.length > 0, 400, '套餐请求缺少有效的对话输入')
  const reasoning = normalized.reasoningEffort
    ? { ...(value.reasoning ?? {}), effort: normalized.reasoningEffort }
    : value.reasoning
  return {
    ...value,
    ...(reasoning !== undefined ? { reasoning } : {}),
    tools,
    input: turns,
  }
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
  const result = Object.fromEntries(Object.entries(data).filter(([key]) => resultFields.has(key)))
  if (Array.isArray(result.output)) result.output = result.output.map(normalizeAgentCall)
  return result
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
  if (frame.type === 'response.output_item.done') data.item = normalizeAgentCall(frame.item)
  if (frame.response) data.response = publicResult(frame.response)
  return data
}

const maxAffinityEntries = 2048

function responseTokens(data: unknown): number {
  if (!isRecord(data) || !isRecord(data.usage)) return 1
  const input =
    typeof data.usage.input_tokens === 'number' && Number.isFinite(data.usage.input_tokens)
      ? Math.max(0, data.usage.input_tokens)
      : 0
  const output =
    typeof data.usage.output_tokens === 'number' && Number.isFinite(data.usage.output_tokens)
      ? Math.max(0, data.usage.output_tokens)
      : 0
  return Math.max(1, input + output)
}

export class PlanPool {
  private db: Store
  private profiles: Profiles
  private config: Config
  private management: Management
  private cursor = new Map<string, number>()
  private affinity = new Map<string, { profileId: string; at: number }>()
  private reorderedAt = new Map<string, number>()
  private loads = new Map<string, { tokens: number; at: number }>()
  private active = new Set<Request>()
  constructor(db: Store, profiles: Profiles, config: Config, management: Management) {
    this.db = db
    this.profiles = profiles
    this.config = config
    this.management = management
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
    this.loads.delete(owner + ':' + profileId)
    for (const request of this.active)
      if (request.owner === owner && request.profileId === profileId) request.controller.abort()
  }
  stopKey(keyId: string) {
    for (const request of this.active) if (request.keyId === keyId) request.controller.abort()
  }
  close() {
    for (const request of this.active) request.controller.abort()
    this.cursor.clear()
    this.affinity.clear()
    this.reorderedAt.clear()
    this.loads.clear()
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
  policy(owner: string): PlanPoolPolicy {
    const row = this.db.one<{ planPolicy: PlanPoolPolicy }>(
      'SELECT planPolicy FROM users WHERE id=?',
      owner,
    )
    return row?.planPolicy ?? 'pool_pause'
  }
  setPolicy(owner: string, policy: PlanPoolPolicy) {
    this.db.run('UPDATE users SET planPolicy=? WHERE id=?', policy, owner)
    return { policy }
  }
  order(owner: string): PlanPoolOrder {
    const row = this.db.one<{ planOrder: PlanPoolOrder }>(
      'SELECT planOrder FROM users WHERE id=?',
      owner,
    )
    return row?.planOrder ?? 'round_robin'
  }
  setOrder(owner: string, order: PlanPoolOrder) {
    this.db.run('UPDATE users SET planOrder=? WHERE id=?', order, owner)
    this.reorderedAt.set(owner, Date.now())
    return { order }
  }
  prioritize(owner: string, profileId: string) {
    this.db.atomic(() => {
      const member = this.db.one<{ profileId: string }>(
        'SELECT profileId FROM chatgpt_pool WHERE owner=? AND profileId=?',
        owner,
        profileId,
      )
      requireThat(member, 409, '请先将该账号加入套餐号池')
      const top = this.db.one<{ max: number | null }>(
        'SELECT MAX(priority) AS max FROM chatgpt_pool WHERE owner=?',
        owner,
      )
      this.db.run(
        'UPDATE chatgpt_pool SET priority=? WHERE owner=? AND profileId=?',
        (top?.max ?? 0) + 1,
        owner,
        profileId,
      )
    })
    // 复刻 Magpie NoteReordered：用户手动置顶主号后，旧会话亲和让位于新的主号选择。
    this.reorderedAt.set(owner, Date.now())
  }
  private recentTokens(owner: string, profileId: string, now: number) {
    const entry = this.loads.get(owner + ':' + profileId)
    return entry ? decayTokens(entry.tokens, entry.at, now) : 0
  }
  private recordLoad(owner: string, profileId: string, data: unknown, now: number) {
    const key = owner + ':' + profileId
    const entry = this.loads.get(key)
    const tokens = decayTokens(entry?.tokens ?? 0, entry?.at ?? now, now, responseTokens(data))
    this.loads.set(key, { tokens, at: now })
  }
  private affinityKey(owner: string, model: string, cacheKey: string) {
    return `${owner}:${model}:${digest(cacheKey)}`
  }
  private affinityFor(
    owner: string,
    model: string,
    cacheKey: string | null | undefined,
    now: number,
  ) {
    const trimmed = cacheKey?.trim()
    if (!trimmed) return undefined
    const key = this.affinityKey(owner, model, trimmed)
    const entry = this.affinity.get(key)
    if (!entry) return undefined
    const reordered = this.reorderedAt.get(owner) ?? 0
    if (now - entry.at > AFFINITY_TTL_MS || entry.at <= reordered) {
      this.affinity.delete(key)
      return undefined
    }
    return entry.profileId
  }
  private rememberAffinity(
    owner: string,
    model: string,
    cacheKey: string | null | undefined,
    profileId: string,
    now: number,
  ) {
    const trimmed = cacheKey?.trim()
    if (!trimmed) return
    const key = this.affinityKey(owner, model, trimmed)
    this.affinity.delete(key)
    this.affinity.set(key, { profileId, at: now })
    while (this.affinity.size > maxAffinityEntries) {
      const oldest = this.affinity.keys().next().value
      if (oldest === undefined) break
      this.affinity.delete(oldest)
    }
  }
  private members(owner: string, policy = this.policy(owner)) {
    // 整池熔断模式下，任一账号触发限制后停止自动分配，等用户主动处理。
    if (policy === 'pool_pause') {
      const paused = this.db.one<{ paused: number }>(
        'SELECT paused FROM chatgpt_pool WHERE owner=? AND paused<>0 LIMIT 1',
        owner,
      )
      if (paused)
        throw new Problem(
          paused.paused === 429 ? 429 : 403,
          'ChatGPT 套餐号池已暂停，请在「我的号池」核对授权和用量后手动处理',
        )
    }
    const lines = lineStates(this.db, owner)
    return this.db
      .all<Member & OutletBinding>(
        `SELECT p.profileId,p.membership,c.model,b.lineId,b.exitIp,b.backupLineId,b.backupExitIp,b.policy
      FROM chatgpt_pool p
      JOIN chatgpt_checks c ON c.profileId=p.profileId AND c.status=200
      LEFT JOIN chatgpt_lines b ON b.owner=p.owner AND b.profileId=p.profileId
      WHERE p.owner=? AND p.paused=0
      ORDER BY p.priority DESC,p.rowid,c.checkedAt DESC`,
        owner,
      )
      .filter((m) => m.lineId == null || selectOutlet(m, lines))
  }
  private select(
    owner: string,
    model: string,
    pin: string | undefined,
    policy: PlanPoolPolicy,
    order: PlanPoolOrder,
    cacheKey?: string | null,
  ) {
    const eligible = this.members(owner, policy).filter(
      (m) => m.model === model && (!pin || m.profileId === pin),
    )
    if (!eligible.length) {
      if (pin) {
        const paused = this.db.one<{ paused: number }>(
          'SELECT paused FROM chatgpt_pool WHERE owner=? AND profileId=? AND paused<>0',
          owner,
          pin,
        )
        if (paused)
          throw new Problem(
            paused.paused === 429 ? 429 : 403,
            '指定的 ChatGPT 账号已暂停调度，请在「我的号池」核对授权和用量后手动恢复',
          )
      } else if (policy !== 'pool_pause') {
        const paused = this.db.one<{ paused: number }>(
          `SELECT p.paused FROM chatgpt_pool p
          JOIN chatgpt_checks c ON c.profileId=p.profileId AND c.status=200
          WHERE p.owner=? AND c.model=? AND p.paused<>0 LIMIT 1`,
          owner,
          model,
        )
        if (paused)
          throw new Problem(
            paused.paused === 429 ? 429 : 403,
            '此模型已入池的 ChatGPT 账号均已暂停，请在「我的号池」核对授权和用量后手动恢复',
          )
      }
      throw new Problem(503, '套餐号池暂无此模型可用的账号，请先完成授权、模型质检并加入号池')
    }
    if (pin) return [eligible[0]]
    if (order !== 'round_robin') {
      const now = Date.now()
      const sticky = this.affinityFor(owner, model, cacheKey, now)
      const seats: PlanSeatInput[] = eligible.map((m) => ({
        id: m.profileId,
        management: this.management.status(owner, m.profileId),
        recentTokens: this.recentTokens(owner, m.profileId, now),
      }))
      const ordered = orderPlanSeats(seats, order, now, sticky).map((i) => eligible[i])
      return policy === 'failover' ? ordered : [ordered[0]]
    }
    const key = owner + ':' + model
    const index = (this.cursor.get(key) ?? 0) % eligible.length
    this.cursor.set(key, (index + 1) % eligible.length)
    if (policy === 'failover') {
      return eligible.slice(index).concat(eligible.slice(0, index))
    }
    return [eligible[index]]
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
    requireThat(planAccess(this.config, req), 403, 'ChatGPT 套餐密钥仅供本人在本机使用')
    const { owner } = key
    const policy = this.policy(owner)
    const pin = idField.optional().parse(req.headers['x-routerapi-profile'])
    if (path === '/v1/models' && req.method === 'GET') {
      const ids = new Set(
        this.members(owner, policy)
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
    // OpenAI SIWC 的 Prompt Cache 节点亲和依赖 session-id / thread-id 请求头；
    // 兼容新旧 Codex 拼写，并在反向代理丢弃自定义头时自动回退使用请求体里的合规 prompt_cache_key。
    const sessionId =
      safeSessionId(req.headers['session-id']) ??
      safeSessionId(req.headers['session_id']) ??
      safeSessionId(req.headers['x-session-id']) ??
      safeSessionId(payload.prompt_cache_key)
    const threadId =
      safeSessionId(req.headers['thread-id']) ?? safeSessionId(req.headers['thread_id'])
    const turnState = safeTurnState(req.headers['x-codex-turn-state'])
    const affinityKey = sessionId ?? threadId ?? payload.prompt_cache_key
    const candidates = this.select(owner, model, pin, policy, this.order(owner), affinityKey)
    const deadline = AbortSignal.timeout(this.config.timeout)
    const ip = clientIp(this.config, req)
    let clientClosed = false
    const onClose = () => {
      clientClosed = true
    }
    res.once('close', onClose)
    try {
      for (const [i, candidate] of candidates.entries()) {
        if (i > 0) this.checkKey(key)
        const { profileId, membership } = candidate
        const controller = new AbortController()
        const request = { owner, keyId: key.id, profileId, controller }
        this.active.add(request)
        const stop = () => controller.abort()
        if (clientClosed || res.destroyed) controller.abort()
        else res.once('close', stop)
        const signal = AbortSignal.any([controller.signal, deadline])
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
              this.members(owner, policy).some(
                (m) => m.membership === membership && m.model === model,
              ),
            409,
            '套餐号池已变更，已取消此次调用',
          )
          let responseTurnState: string | undefined
          const write = async (frame: PlanEvent) => {
            if (!res.headersSent) {
              res.setHeader('x-routerapi-profile', profileId)
              if (responseTurnState) res.setHeader('x-codex-turn-state', responseTurnState)
              res.writeHead(200, {
                'Content-Type': 'text/event-stream; charset=utf-8',
                'X-Accel-Buffering': 'no',
              })
            }
            if (
              !res.write(
                'event: ' + frame.type + '\ndata: ' + JSON.stringify(publicEvent(frame)) + '\n\n',
              )
            )
              await once(res, 'drain', { signal })
          }
          const completed = await responses(
            network,
            token,
            signal,
            payload,
            async (frame) => {
              if (!stream) return
              // 完整 JSON 及只有 completed 的 SSE 没有逐项事件。Codex 依靠
              // output_item.done 执行工具并接收子代理回答，只在首帧即完成时补发。
              const output = frame.response?.output
              if (
                !res.headersSent &&
                frame.type === 'response.completed' &&
                Array.isArray(output)
              ) {
                for (const [index, item] of output.entries()) {
                  if (isRecord(item) && (item.status === undefined || item.status === 'completed'))
                    await write({ type: 'response.output_item.done', output_index: index, item })
                }
              }
              await write(frame)
            },
            {
              sessionId,
              threadId,
              // 仅在首选账号尝试时附带上一轮的粘性状态，故障转移切到其他账号时不混用旧状态。
              turnState: i === 0 ? turnState : undefined,
              onResponseHeaders: ({ turnState: next }) => {
                responseTurnState = next
              },
            },
          )
          result = completed
          status = 200
          const finishedAt = Date.now()
          this.recordLoad(owner, profileId, completed, finishedAt)
          if (!pin) this.rememberAffinity(owner, model, affinityKey, profileId, finishedAt)
          if (stream) res.end()
          else {
            res.setHeader('x-routerapi-profile', profileId)
            if (responseTurnState) res.setHeader('x-codex-turn-state', responseTurnState)
            json(res, publicResult(completed))
          }
          return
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
          const canFailover =
            policy === 'failover' &&
            !pin &&
            [401, 403, 429].includes(status) &&
            i + 1 < candidates.length &&
            !res.headersSent &&
            !clientClosed &&
            !deadline.aborted
          if (canFailover) continue
          const upstream = error instanceof PlanError ? error : undefined
          const capabilityHint =
            upstream?.code === 'subscription_sharing_unsupported_capability' &&
            (!upstream.param || /^input(?:$|[.\[])/.test(upstream.param))
              ? inspectInputCapabilities(payload.input)
              : []
          const baseMessage =
            status === 499
              ? '套餐授权或密钥已撤销，调用已中断'
              : error instanceof Problem
                ? error.message
                : '未能完成套餐调用'
          const detail = {
            message: capabilityHint.length
              ? `${baseMessage}（检测到输入项：${capabilityHint.join(', ')}）`
              : baseMessage,
            type: status === 429 ? 'rate_limit_error' : 'request_error',
            code: upstream?.code ?? (status === 499 ? 'cancelled' : 'plan_request_failed'),
            param: upstream?.param,
          }
          if (res.headersSent)
            res.end(
              'event: error\ndata: ' +
                JSON.stringify({ ...detail, type: 'error', status }) +
                '\n\n',
            )
          else {
            res.setHeader('x-routerapi-profile', profileId)
            if (upstream?.requestId) res.setHeader('x-request-id', upstream.requestId)
            json(res, { error: detail }, status === 499 ? 409 : status)
          }
          return
        } finally {
          this.active.delete(request)
          res.off('close', stop)
          this.management.afterUsage(owner, profileId, status)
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
              ip,
              start,
            },
            status,
            result,
          )
        }
      }
    } finally {
      res.off('close', onClose)
    }
  }
}
