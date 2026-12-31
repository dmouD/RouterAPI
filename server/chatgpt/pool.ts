import { once } from 'node:events'
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import { benchmarkRequest, benchmarkTextLimit } from '../benchmark.ts'
import { idField, modelField, Problem, requireThat, type Config } from '../config.ts'
import { clientIp, json, planAccess, readJson } from '../http.ts'
import { measure, textContent, type LineAttempt } from '../meter.ts'
import { observeGateway, type GatewayDiagnostic } from '../gateway-diagnostics.ts'
import { currentKey, routedLine, type APIKey } from '../repository.ts'
import { listChannels, permittedChannels } from '../channels.ts'
import { planGroups, type PlanGroup, type PlanMember } from '../channel-catalog.ts'
import type { ChannelTraffic } from '../channel-routing.ts'
import {
  decayTokens,
  inspectSeatQuota,
  orderPlanSeats,
  type PlanSeatInput,
} from '../../src/lib/plan-scheduler.ts'
import {
  allowsModel,
  defaultChannelId,
  type Job,
  type PlanPoolOrder,
  type ChannelOrder,
  type PlanPoolPolicy,
} from '../../src/lib/workspace.ts'
import { id, type Store } from '../store.ts'
import { PlanError, responses, safeSessionId, safeTurnState, type PlanEvent } from './inference.ts'
import type { Management } from './management.ts'
import { enabled, ExpiredGrant } from './oauth.ts'
import {
  isRecord,
  normalizeAgentCall,
  normalizePlanTools,
  restoreCollaborationItem,
  restoreCollaborationToolChoice,
  restoreCollaborationTools,
} from './plan-tools.ts'
import { profileLabel, type Profiles } from './profiles.ts'

const record = z.record(z.string(), z.unknown())
const harnessAgent = /^deepseek-harness\/\d[\w.+-]*(?:\s|$)/i
const outputTokenLimit = z.int().positive()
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

function parseRequest(body: unknown, userAgent = '') {
  const raw = record.parse(body)
  requireThat(raw.store !== true, 400, '套餐请求不支持保存响应，请使用 store: false')
  requireThat(!raw.previous_response_id, 400, '套餐请求不保存对话，请在 input 中提供完整上下文')
  // Harness 默认发送输出上限，套餐端点不接受该字段。仅用于协议兼容，不能据此鉴权。
  const omittedOutputLimit = raw.max_output_tokens !== undefined && harnessAgent.test(userAgent)
  if (omittedOutputLimit) {
    requireThat(
      outputTokenLimit.safeParse(raw.max_output_tokens).success,
      400,
      'max_output_tokens 必须是正整数',
    )
    delete raw.max_output_tokens
  }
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
  const {
    tools,
    tool_choice,
    input: turns,
    collaborationAlias,
  } = normalizePlanTools(value, normalized.input)
  requireThat(turns.length > 0, 400, '套餐请求缺少有效的对话输入')
  const reasoning = normalized.reasoningEffort
    ? { ...(value.reasoning ?? {}), effort: normalized.reasoningEffort }
    : value.reasoning
  return {
    payload: {
      ...value,
      ...(reasoning !== undefined ? { reasoning } : {}),
      tools,
      ...(tool_choice !== undefined ? { tool_choice } : {}),
      input: turns,
    },
    collaborationAlias,
    omittedOutputLimit,
  }
}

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
function publicResult(data: Record<string, unknown>, collaborationAlias?: string) {
  const result = Object.fromEntries(Object.entries(data).filter(([key]) => resultFields.has(key)))
  if (Array.isArray(result.output)) {
    result.output = result.output.map((item) =>
      normalizeAgentCall(restoreCollaborationItem(item, collaborationAlias)),
    )
  }
  if (collaborationAlias) {
    if (Array.isArray(result.tools)) {
      result.tools = restoreCollaborationTools(result.tools, collaborationAlias)
    }
    if (result.tool_choice !== undefined) {
      result.tool_choice = restoreCollaborationToolChoice(result.tool_choice, collaborationAlias)
    }
  }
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
function publicEvent(frame: PlanEvent, collaborationAlias?: string) {
  const data = Object.fromEntries(Object.entries(frame).filter(([key]) => eventFields.has(key)))
  if (frame.type === 'response.output_item.added') {
    data.item = restoreCollaborationItem(frame.item, collaborationAlias)
  } else if (frame.type === 'response.output_item.done') {
    data.item = normalizeAgentCall(restoreCollaborationItem(frame.item, collaborationAlias))
  }
  if (frame.response) data.response = publicResult(frame.response, collaborationAlias)
  return data
}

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
  private loads = new Map<string, { tokens: number; at: number }>()
  private traffic: ChannelTraffic
  constructor(
    db: Store,
    profiles: Profiles,
    config: Config,
    management: Management,
    traffic: ChannelTraffic,
  ) {
    this.traffic = traffic
    this.db = db
    this.profiles = profiles
    this.config = config
    this.management = management
  }
  set(owner: string, profileId: string, join: boolean, requested?: string) {
    this.db.atomic(() => {
      const account = this.profiles.load(owner, profileId)
      if (join) {
        const prior = this.db.one<{ channelId: string }>(
          'SELECT channelId FROM chatgpt_pool WHERE owner=? AND profileId=?',
          owner,
          profileId,
        )
        requireThat(
          !prior || !requested || requested === prior.channelId,
          409,
          '已入池账号请在「渠道管理」中变更所属渠道',
        )
        const channelId = prior?.channelId ?? requested ?? defaultChannelId('chatgpt')
        const channel = listChannels(this.db, owner, 'chatgpt').find((c) => c.id === channelId)
        requireThat(channel, 404, '未找到指定的套餐渠道')
        requireThat(channel.enabled, 409, '请先启用目标套餐渠道')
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
          `INSERT INTO chatgpt_pool(owner,profileId,membership,channelId) VALUES (?,?,?,?)
        ON CONFLICT(profileId) DO UPDATE SET membership=excluded.membership,paused=0 WHERE paused<>0`,
          owner,
          profileId,
          id(),
          channelId,
        )
      } else this.remove(owner, profileId)
    })
  }
  remove(owner: string, profileId: string) {
    this.db.run('DELETE FROM chatgpt_pool WHERE owner=? AND profileId=?', owner, profileId)
    this.loads.delete(owner + ':' + profileId)
    this.traffic.stopAccount(owner, 'chatgpt', profileId)
  }
  close() {
    this.cursor.clear()
    this.traffic.sessions.chatgpt.clear()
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
    this.clearAssignments(owner)
    return { order }
  }
  private clearAssignments(owner: string, channelId?: string) {
    const rows = this.db.all<{ membership: string }>(
      `SELECT p.membership FROM chatgpt_pool p
       JOIN channels c ON p.channelId=c.id AND p.owner=c.owner
       WHERE p.owner=? AND ((? IS NULL AND c.accountOrder='inherit') OR c.id=?)`,
      owner,
      channelId ?? null,
      channelId ?? null,
    )
    this.traffic.sessions.chatgpt.clearMembers(owner, new Set(rows.map((row) => row.membership)))
  }
  prioritize(owner: string, profileId: string) {
    const channelId = this.db.atomic(() => {
      const member = this.db.one<{ channelId: string }>(
        'SELECT channelId FROM chatgpt_pool WHERE owner=? AND profileId=?',
        owner,
        profileId,
      )
      requireThat(member, 409, '请先将该账号加入套餐号池')
      const top = this.db.one<{ max: number | null }>(
        'SELECT MAX(priority) AS max FROM chatgpt_pool WHERE owner=? AND channelId=?',
        owner,
        member.channelId,
      )
      this.db.run(
        'UPDATE chatgpt_pool SET priority=? WHERE owner=? AND profileId=?',
        (top?.max ?? 0) + 1,
        owner,
        profileId,
      )
      return member.channelId
    })
    this.clearAssignments(owner, channelId)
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
  private groups(key: APIKey, pin?: string, model?: string, diagnostic?: GatewayDiagnostic) {
    const channels = permittedChannels(this.db, key, model)
    if (model) diagnostic?.mark('permitted')
    const groups = planGroups(this.db, key.owner, channels, this.policy(key.owner))
      .filter((g) => !pin || g.accountIds.includes(pin))
      .map((g) => ({
        ...g,
        members: g.members.filter(
          (m) =>
            allowsModel(key.models, m.model) &&
            (!model || m.model === model) &&
            (!pin || pin === m.profileId),
        ),
      }))
    const available = groups.filter((g) => g.members.length)
    if (available.length) return available
    // 只在筛选失败时说明候选情况，不在诊断中保存授权、会话标识或原始模型参数。
    let unchecked = 0
    let unavailable = 0
    if (diagnostic && model) {
      const checked = new Set(
        this.db
          .all<{ profileId: string }>(
            `SELECT c.profileId FROM chatgpt_checks c JOIN chatgpt_pool p ON c.profileId=p.profileId
          WHERE p.owner=? AND c.model=? AND c.status=200`,
            key.owner,
            model,
          )
          .map((c) => c.profileId),
      )
      for (const g of groups) {
        for (const profileId of g.accountIds) {
          if (pin && profileId !== pin) continue
          if (g.paused.some((item) => item.profileId === profileId))
            diagnostic.skipped(profileId, 'account_paused')
          else if (g.blocked) diagnostic.skipped(profileId, 'pool_paused')
          else if (!checked.has(profileId)) {
            unchecked++
            diagnostic.skipped(profileId, 'unchecked')
          } else {
            unavailable++
            diagnostic.skipped(profileId, 'outlet')
          }
        }
      }
    }
    const blocked = groups.find((g) => g.blocked)
    if (blocked && (model || groups.every((g) => g.blocked)))
      throw new Problem(
        blocked.blocked === 429 ? 429 : 403,
        'ChatGPT 套餐号池已暂停，请在「我的号池」核对授权和用量后手动处理',
        'pool_paused',
      )
    if (model) {
      const paused = groups
        .flatMap((g) => g.paused)
        .find((p) => (pin ? p.profileId === pin : p.model === model))
      if (paused)
        throw new Problem(
          paused.paused === 429 ? 429 : 403,
          pin
            ? '指定的 ChatGPT 账号已暂停调度，请在「我的号池」核对授权和用量后手动恢复'
            : '此模型已入池的 ChatGPT 账号均已暂停，请在「我的号池」核对授权和用量后手动恢复',
          'account_paused',
        )
      throw new Problem(
        503,
        '套餐号池暂无此模型可用的账号，请先完成授权、模型质检并加入号池',
        unavailable ? 'outlet' : unchecked ? 'unchecked' : 'no_account',
      )
    }
    return []
  }
  private stillEligible(owner: string, group: PlanGroup, candidate: PlanMember) {
    const [current] = planGroups(this.db, owner, [group.channel], group.policy)
    return current.members.some(
      (m) => m.membership === candidate.membership && m.model === candidate.model,
    )
  }
  private select(
    owner: string,
    model: string,
    group: PlanGroup,
    order: Exclude<ChannelOrder, 'inherit'>,
    pin?: string,
    membership?: string,
  ) {
    const { members: eligible, channel, policy } = group
    if (pin) return [eligible[0]]
    const sticky = eligible.find((m) => m.membership === membership)
    const now = Date.now()
    let cursor = 0
    const rotate = order === 'round_robin' || order === 'least_concurrent'
    if (rotate && !sticky) {
      const key = owner + ':' + channel.id + ':' + model
      cursor = (this.cursor.get(key) ?? 0) % eligible.length
      this.cursor.set(key, (cursor + 1) % eligible.length)
    }
    const seats: PlanSeatInput[] = eligible.map(({ profileId: id }) =>
      rotate
        ? { id }
        : {
            id,
            management: this.management.status(owner, id),
            recentTokens: this.recentTokens(owner, id, now),
          },
    )
    const ordered = orderPlanSeats(
      seats,
      order === 'least_concurrent' ? 'round_robin' : order,
      now,
      sticky?.profileId,
      cursor,
    )
    if (order === 'least_concurrent') {
      const load = (i: number) =>
        eligible[i] === sticky ? -1 : this.traffic.count(owner, channel.id, eligible[i].profileId)
      ordered.sort((a, b) => load(a) - load(b))
    }
    return (policy === 'failover' ? ordered : ordered.slice(0, 1)).map((i) => eligible[i])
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
  async handle(
    key: APIKey,
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    diagnostic: GatewayDiagnostic,
  ) {
    // 上游可能已经消耗额度。明确通知支持该响应头的 SDK 不要自动重放。
    res.setHeader('x-should-retry', 'false')
    requireThat(planAccess(this.config, req), 403, 'ChatGPT 套餐密钥仅供本人在本机使用')
    const pin = idField.optional().parse(req.headers['x-routerapi-profile'])
    if (path === '/v1/models' && req.method === 'GET') {
      const ids = new Set(this.groups(key, pin).flatMap((g) => g.members.map((m) => m.model)))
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
    const parsed = parseRequest(await readJson(req, 16 * 1024 * 1024), req.headers['user-agent'])
    if (parsed.omittedOutputLimit) res.setHeader('x-routerapi-ignored-fields', 'max_output_tokens')
    await this.invoke(key, req, res, parsed, diagnostic, { pin })
  }
  async benchmark(key: APIKey, req: IncomingMessage, res: ServerResponse, job: Job) {
    return observeGateway(this.db, '/v1/responses', undefined, async (diagnostic) => {
      diagnostic.authenticated(key)
      requireThat(planAccess(this.config, req), 403, 'ChatGPT 套餐密钥仅供本人在本机使用')
      return this.invoke(key, req, res, parseRequest(benchmarkRequest(job)), diagnostic, { job })
    })
  }
  private async invoke(
    authenticated: APIKey,
    req: IncomingMessage,
    res: ServerResponse,
    parsed: ReturnType<typeof parseRequest>,
    diagnostic: GatewayDiagnostic,
    { pin, job }: { pin?: string; job?: never } | { job: Job; pin?: never },
  ) {
    const key = currentKey(this.db, authenticated)
    requireThat(key.scope === 'chatgpt', 403, '请使用套餐密钥')
    const { owner } = key
    const { payload, collaborationAlias } = parsed
    const { model, stream } = payload
    diagnostic.stream = stream
    diagnostic.mark('validated')
    const groups = this.groups(key, pin, model, diagnostic)
    diagnostic.candidates(model)
    // 每次智商测试都是独立请求，不使用浏览器提供的账号、会话或续轮标记。
    const headers: IncomingHttpHeaders = job ? {} : req.headers
    // 账号分配优先采用客户端的会话或线程标识，避免变化的缓存键覆盖稳定的线程。
    const clientSession =
      safeSessionId(headers['session-id']) ??
      safeSessionId(headers['session_id']) ??
      safeSessionId(headers['x-session-id'])
    const threadId = safeSessionId(headers['thread-id']) ?? safeSessionId(headers['thread_id'])
    const sessionId = clientSession ?? threadId ?? safeSessionId(payload.prompt_cache_key)
    const turnState = safeTurnState(headers['x-codex-turn-state'])
    const session = this.traffic.sessions.chatgpt.get(
      owner,
      model,
      clientSession ?? threadId ?? payload.prompt_cache_key,
    )
    const preferred = groups.find((g) =>
      g.members.some((m) => m.membership === session?.membership),
    )
    const now = Date.now()
    const channels = groups.map(({ channel, members }) => {
      if (preferred || groups.length === 1) return channel
      // 同优先级才参考已同步的窗口。缺失、读取失败或已重置的快照不能当成零额度。
      const quotaTier = Math.min(
        ...members.map((m) => {
          const snapshot = this.management.status(owner, m.profileId)
          return snapshot?.error ? 0 : inspectSeatQuota(snapshot, now).tier
        }),
      )
      return { ...channel, quotaTier }
    })
    return this.traffic.run(key, model, channels, preferred?.channel.id, async (channel, slot) => {
      const group = groups.find((g) => g.channel.id === channel.id)!
      const order = channel.order === 'inherit' ? this.order(owner) : channel.order
      diagnostic.selected(channel, model, slot, channels.length, group.members.length, order)
      const { policy } = group
      const candidates = this.select(owner, model, group, order, pin, session?.membership)
      if (!job) res.setHeader('x-routerapi-channel', channel.id)
      const deadline = AbortSignal.timeout(this.config.timeout)
      const ip = clientIp(this.config, req)
      let clientClosed = false
      const onClose = () => {
        clientClosed = true
      }
      res.once('close', onClose)
      try {
        for (const [i, candidate] of candidates.entries()) {
          const { profileId, membership } = candidate
          if (i > 0) {
            this.checkKey(key)
            // 并发请求可能已经暂停了某个候选账号。先复核，避免用失效候选覆盖新的会话绑定。
            if (!this.stillEligible(owner, group, candidate)) {
              if (i + 1 < candidates.length) continue
              throw new Problem(409, '套餐号池已变更，已取消此次调用')
            }
          }
          const controller = new AbortController()
          slot.accountId = profileId
          const stop = () => controller.abort()
          if (clientClosed || res.destroyed) controller.abort()
          else res.once('close', stop)
          const signal = AbortSignal.any([controller.signal, slot.controller.signal, deadline])
          const start = Date.now()
          let status = 502
          let result: unknown
          let line: LineAttempt | undefined
          let responseTurnState: string | undefined
          let outputStarted = false
          let benchmarkText = ''
          if (session && !pin)
            diagnostic.assignment(
              this.db,
              key,
              session.track(
                { channelId: channel.id, accountId: profileId },
                session.membership === membership ? 'bound' : 'selected',
              ),
            )
          const observation = diagnostic.attempt(
            profileId,
            pin ? 'pinned' : session?.membership === membership ? 'bound' : 'selected',
          )
          const attempt = session?.begin(membership, !!pin, i === 0 ? turnState : undefined)
          try {
            const access = await this.profiles.access(owner, profileId, {
              membership,
              signal,
            })
            const { network, token } = access
            line = access.line
            this.checkKey(key)
            requireThat(
              !res.destroyed && !signal.aborted && this.stillEligible(owner, group, candidate),
              409,
              '套餐号池已变更，已取消此次调用',
            )
            const write = async (frame: PlanEvent) => {
              signal.throwIfAborted()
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
                  'event: ' +
                    frame.type +
                    '\ndata: ' +
                    JSON.stringify(publicEvent(frame, collaborationAlias)) +
                    '\n\n',
                )
              )
                await once(res, 'drain', { signal })
            }
            observation.sending()
            const completed = await responses(
              network,
              token,
              signal,
              payload,
              async (frame) => {
                observation.event(frame)
                // 非流式客户端也会在网关内接收 SSE，已开始输出后不能重放到另一账号。
                if (
                  !['response.created', 'response.queued', 'response.in_progress'].includes(
                    frame.type,
                  )
                )
                  outputStarted = true
                if (
                  job &&
                  frame.type === 'response.output_text.delta' &&
                  typeof frame.delta === 'string'
                )
                  benchmarkText += frame.delta.slice(0, benchmarkTextLimit - benchmarkText.length)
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
                    if (
                      isRecord(item) &&
                      (item.status === undefined || item.status === 'completed')
                    )
                      await write({
                        type: 'response.output_item.done',
                        output_index: index,
                        item,
                      })
                  }
                }
                await write(frame)
              },
              {
                sessionId,
                threadId,
                turnState: attempt?.turnState,
                onStatus: (status) => observation.headers(status),
                onResponseHeaders: ({ turnState: next }) => {
                  responseTurnState = next
                },
              },
            )
            result = completed
            signal.throwIfAborted()
            this.recordLoad(owner, profileId, completed, Date.now())
            if (job) {
              // 部分上游只在增量事件中发送正文，仍须收到完整的完成事件才能保存。
              const content = textContent(completed) || benchmarkText.trim()
              requireThat(content, 502, '上游未返回可展示的文本')
              status = 200
              return content
            }
            status = 200
            if (stream) res.end()
            else {
              res.setHeader('x-routerapi-profile', profileId)
              if (responseTurnState) res.setHeader('x-codex-turn-state', responseTurnState)
              json(res, publicResult(completed, collaborationAlias))
            }
            return
          } catch (error) {
            // 续期失效会同时触发移出号池和中断，保留原始授权错误。
            status =
              error instanceof ExpiredGrant
                ? error.status
                : slot.controller.signal.aborted
                  ? 499
                  : error instanceof Problem && [401, 403].includes(error.status)
                    ? error.status
                    : controller.signal.aborted
                      ? 499
                      : signal.aborted
                        ? 504
                        : error instanceof Problem
                          ? error.status
                          : 502
            if (error instanceof ExpiredGrant) observation.failure('grant')
            else if (slot.controller.signal.aborted) observation.failure('cancelled')
            else if (status === 499) observation.failure('client_closed')
            else if (error instanceof Problem && error.diagnosticReason)
              observation.failure(error.diagnosticReason)
            else if (
              error instanceof PlanError &&
              error.code === 'subscription_sharing_usage_limit_exceeded'
            )
              observation.failure('plan_limit')
            else if (error instanceof PlanError && status >= 500 && status !== 504)
              observation.failure('upstream_error')
            this.pause(owner, profileId, status, membership)
            if (res.destroyed) return
            const canFailover =
              policy === 'failover' &&
              !pin &&
              [401, 403, 429].includes(status) &&
              i + 1 < candidates.length &&
              !outputStarted &&
              !res.headersSent &&
              !clientClosed &&
              !signal.aborted
            if (canFailover) continue
            const upstream = error instanceof PlanError ? error : undefined
            const capabilityHint =
              upstream?.code === 'subscription_sharing_unsupported_capability' &&
              (!upstream.param || /^input(?:$|[.\[])/.test(upstream.param))
                ? inspectInputCapabilities(payload.input)
                : []
            const baseMessage =
              status === 499
                ? '套餐授权、密钥或渠道已变更，调用已中断'
                : error instanceof Problem
                  ? error.message
                  : '未能完成套餐调用'
            if (job) throw new Problem(status === 499 ? 409 : status, baseMessage)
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
            attempt?.finish(status === 200, responseTurnState)
            res.off('close', stop)
            this.management.afterUsage(owner, profileId, status)
            const usage = measure(
              this.db,
              this.config,
              {
                key,
                line,
                channelId: channel.id,
                channelName: channel.name,
                accountName: profileLabel(profileId),
                model,
                stream,
                endpoint: '/v1/responses',
                strength: payload.reasoning?.effort ?? '默认',
                task: job ? `ChatGPT ${job.task}` : 'ChatGPT API',
                variant: job?.variant ?? false,
                ip,
                start,
              },
              status,
              result,
            )
            observation.finish(status, usage, line?.outlet)
          }
        }
      } finally {
        res.off('close', onClose)
      }
    })
  }
}
