import * as z from 'zod/mini'
import { management } from './quota.ts'
import { apiRequest, ApiError, post } from './api.ts'
import {
  planPoolOrders,
  planPoolPolicies,
  routeFields,
  type Line,
  type PlanPoolOrder,
  type PlanPoolPolicy,
} from './workspace.ts'
import { describeOutlet } from './outlet.ts'

const str = z.string()
const check = z.object({
  model: str,
  checkedAt: z.number(),
  status: z.number(),
  duration: z.number(),
})
export type PlanCheck = z.infer<typeof check>
const profile = z.object({
  id: str,
  email: str,
  lineId: z.optional(str),
  exitIp: z.optional(str),
  ...routeFields,
  checks: z.optional(z.array(check)),
  pool: z.optional(
    z.object({
      paused: z.number(),
      priority: z.optional(z.number()),
      rank: z.optional(z.number()),
    }),
  ),
  management: z.optional(management),
  label: str,
  active: z.boolean(),
  status: z.enum(['ready', 'identity', 'signed_out']),
})
const state = z.object({
  local: z.boolean(),
  remote: z.optional(z.boolean()),
  poolPolicy: z.optional(z.enum(planPoolPolicies)),
  poolOrder: z.optional(z.enum(planPoolOrders)),
  terminalUntil: z.optional(z.nullable(z.number())),
  profiles: z.array(profile),
  welcome: z.boolean(),
})
export const catalog = z.object({ models: z.array(z.object({ slug: str, name: str })) })
const record = z.union([
  z.object({ text: str }),
  z.object({ done: z.literal(true) }),
  z.object({ error: z.object({ status: z.number(), message: str }) }),
])
export type PlanState = z.infer<typeof state>
export type PlanProfile = z.infer<typeof profile>
export type Model = z.infer<typeof catalog>['models'][number]
export type Turn = { role: 'user' | 'assistant'; content: string }
export const usageUrl = 'https://chatgpt.com/settings/usage'
export const planStatus = () => post('chatgpt/status', {}, state)
export const planModels = (id: string) => post('chatgpt/models', { id }, catalog)
export const checkModel = (id: string, model: string) =>
  post('chatgpt/check', { id, model, confirm: true }, check)
export const disconnect = (id: string, forget: boolean) =>
  post('chatgpt/' + (forget ? 'forget' : 'signout'), { id }, z.object({ revoked: z.boolean() }))

const directStart = z.union([
  z.object({ launch: str }),
  z.object({
    flow: str,
    url: str,
    until: z.number(),
    manual: z.literal(true),
  }),
])
export type DirectManualAuth = { flow: string; url: string; until: number; manual: true }

export async function startAuthorize(id?: string, retry = false) {
  return post('chatgpt/start', { id, retry }, directStart)
}

export const submitDirectCallback = (flow: string, callbackUrl: string) =>
  post('chatgpt/callback', { flow, callbackUrl }, z.object({ notice: str }))

export function cancelDirectAuth(flow: string) {
  void apiRequest('chatgpt/cancel', { flow }, undefined, true).catch(() => {})
}

export async function authorize(id?: string, retry = false) {
  const result = await startAuthorize(id, retry)
  if ('launch' in result) {
    window.location.assign('/api/chatgpt/authorize?ticket=' + encodeURIComponent(result.launch))
    return undefined
  }
  return result
}

export const updatePlanPoolPolicy = (policy: PlanPoolPolicy) =>
  post('chatgpt/pool/policy', { policy }, z.object({ policy: z.enum(planPoolPolicies) }))

export const updatePlanPoolOrder = (order: PlanPoolOrder) =>
  post('chatgpt/pool/order', { order }, z.object({ order: z.enum(planPoolOrders) }))

export const prioritizePlanProfile = (id: string) =>
  post('chatgpt/pool/prioritize', { id }, z.object({}))

export const planPoolOrderMeta: Record<
  PlanPoolOrder,
  { label: string; summary: string; detail: string }
> = {
  round_robin: {
    label: '逐次轮流（默认）',
    summary: '在可用账号间依次轮换',
    detail: '每次新请求按顺序在所有已入池且可用的账号之间依次轮流分配。',
  },
  priority: {
    label: '主号优先',
    summary: '优先固定调用主账号，异常或不可用时再顺延',
    detail:
      '始终优先调用排在最前的可用账号（可在「我的号池」点击「设为优先」置顶主号），同会话保持亲和以提升 Prompt Cache 命中率；仅在该账号暂停、移出或线路不可用时顺延至下一个可用账号。',
  },
  smart: {
    label: '智能到期优先（Smart）',
    summary: '优先消耗最快重置且未临限额的账号，支持会话亲和',
    detail:
      '借鉴 Magpie Smart 策略：将 5 小时窗口已用 ≥ 90% 的账号降档保护，优先分配给余量充裕且周窗口最快重置的账号（重置时间按小时归并防抖），避免到期浪费；带 prompt_cache_key 的同会话在 60 分钟内自动粘住原账号（耗尽或手动切换时释放）。',
  },
  pace: {
    label: '节奏防浪费（Pace）',
    summary: '按每小时剩余额度排序，10% 带宽防抖 + 会话亲和',
    detail:
      '借鉴 Magpie Pace 策略：按「剩余周额度 ÷ 距重置小时数」降序优先消耗最容易在重置前浪费掉的账号，同时以 10% 带宽合并相近账号并结合近期 Token 负载与 60 分钟会话亲和，减少频繁切号。',
  },
  least_used: {
    label: '余量最充裕（Least Used）',
    summary: '优先分配给当前已用比例最低的已知账号，均衡消耗',
    detail:
      '借鉴 Magpie Least Used 策略：优先选择已同步额度中已用比例最低的账号（未同步额度的账号不会误当 0% 抢在已知充裕账号之前），同比例按近期 Token 负载较轻者优先，并保留 60 分钟会话亲和。',
  },
}

export const planPoolPolicyMeta: Record<
  PlanPoolPolicy,
  { label: string; summary: string; detail: string }
> = {
  pool_pause: {
    label: '整池熔断（默认）',
    summary: '任一账号异常即暂停整池',
    detail: '任意入池账号遇 401/403/429 时立即暂停整个套餐号池，防止误刷，全部需在号池手动处理。',
  },
  account_pause: {
    label: '单账号隔离暂停',
    summary: '仅暂停异常账号，后续请求切号',
    detail:
      '遇 401/403/429 仅暂停异常账号，当次请求照实返回错误不重放，后续新请求自动分配给其余正常账号。被暂停账号需手动恢复。',
  },
  failover: {
    label: '当次无感自动切换',
    summary: '未输出前自动切号重试',
    detail:
      '遇 401/403/429 且尚未向客户端输出内容时，暂停异常账号并立即切到下一个可用账号完成当次请求（流中断、超时与指定单号绝不重放）。建议多账号各自绑定独立 ISP。',
  },
}

export async function sendChat(
  id: string,
  model: string,
  input: Turn[],
  signal: AbortSignal,
  append: (text: string) => void,
) {
  const res = await apiRequest('chatgpt/chat', { id, model, input, confirm: true }, signal)
  await readPlanStream(res, signal, append)
}
export async function readPlanStream(
  res: Response,
  signal: AbortSignal,
  append: (text: string) => void,
) {
  const interrupted = new ApiError(502, '回答未完整送达。请检查网络或重新发送。')
  if (!res.body || !res.headers.get('content-type')?.startsWith('application/x-ndjson'))
    throw interrupted
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  const stop = () => void reader.cancel().catch(() => {})
  signal.addEventListener('abort', stop, { once: true })
  let buffer = ''
  try {
    while (true) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) throw interrupted
      buffer += value
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        const part = record.parse(JSON.parse(line))
        if ('text' in part) append(part.text)
        else if ('error' in part) throw new ApiError(part.error.status, part.error.message)
        else return
      }
    }
  } catch (e) {
    if (e instanceof ApiError) throw e
    throw interrupted
  } finally {
    signal.removeEventListener('abort', stop)
    stop()
  }
}

const mgmt = 'chatgpt/management/'
const snapshots = z.object({ profiles: z.array(z.object({ id: str, management })) })
export const quotaSnapshots = (signal: AbortSignal) =>
  post(mgmt + 'snapshots', {}, snapshots, signal)
const flowTicket = z.object({
  flow: str,
  until: z.number(),
  manual: z.optional(z.boolean()),
  url: z.optional(str),
})
const managementProgress = z.object({
  phase: z.enum(['waiting', 'verified', 'failed']),
  unopened: z.boolean(),
  manual: z.optional(z.boolean()),
  until: z.number(),
  error: z.optional(str),
  management: z.optional(management),
})
export type ManagementFlow = z.infer<typeof managementProgress> & { flow: string; url?: string }
export const beginManagement = (id: string) =>
  post(mgmt + 'start', { id, confirm: true }, flowTicket)
export const pollManagement = (flow: string) =>
  post(mgmt + 'progress', { flow }, managementProgress)
export const submitManagementCallback = (flow: string, callbackUrl: string) =>
  post(mgmt + 'callback', { flow, callbackUrl }, managementProgress)
export const saveManagement = (flow: string) =>
  post(mgmt + 'confirm', { flow, confirm: true }, management)
export const refreshQuota = (id: string) => post(mgmt + 'refresh', { id }, management)
export const unlinkManagement = (id: string) =>
  post(
    mgmt + 'disconnect',
    { id, confirm: true },
    z.object({ revoked: z.boolean(), removed: z.boolean() }),
  )
export function cancelManagement(flow: string) {
  void apiRequest(mgmt + 'cancel', { flow }, undefined, true).catch(() => {})
}
export function planOutlet(profile: PlanProfile, lines: Line[], remote = false) {
  if (!profile.lineId)
    return {
      label: remote ? '服务器直连 OpenAI' : '本机直连 OpenAI',
      issue: '',
      notice: '',
      summary: '',
    }
  const { current, active, issue, notice, summary } = describeOutlet(profile, lines)
  const label =
    !profile.backupLineId && current
      ? '绑定 ISP · ' + current.name + ' · ' + current.exitIp
      : active
  return { label, issue, notice, summary: profile.backupLineId || issue ? summary : '' }
}

export const poolModels = (
  profiles: PlanProfile[],
  lines: Line[],
  policy: PlanPoolPolicy = 'pool_pause',
) =>
  policy === 'pool_pause' && profiles.some((p) => p.pool?.paused)
    ? []
    : [
        ...new Set(
          profiles.flatMap((p) =>
            p.pool && !p.pool.paused && p.status === 'ready' && !planOutlet(p, lines).issue
              ? (p.checks?.filter((c) => c.status === 200).map((c) => c.model) ?? [])
              : [],
          ),
        ),
      ]
