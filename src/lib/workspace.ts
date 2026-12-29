import * as z from 'zod/mini'
import { proxyBackends, proxyProtocols } from './line.ts'

export const plans = ['API', 'PLUS', 'PRO 100X', 'PRO 200X', 'PRO 500X', 'TEAM', '未知'] as const
export const benchmarkNames = ['鹈鹕测试', '糖果测试', '字符测试'] as const
const planBenchmarks = benchmarkNames.map((name) => `ChatGPT ${name}` as const)
export const strengths = ['default', 'low', 'medium', 'high', 'xhigh'] as const
export const checkIntervals = [0, 1, 5, 15, 30, 60] as const
export const routePolicies = ['primary', 'auto', 'backup'] as const
export type RoutePolicy = (typeof routePolicies)[number]
export const planPoolPolicies = ['pool_pause', 'account_pause', 'failover'] as const
export type PlanPoolPolicy = (typeof planPoolPolicies)[number]
export const planPoolOrders = ['round_robin', 'priority', 'smart', 'pace', 'least_used'] as const
export type PlanPoolOrder = (typeof planPoolOrders)[number]
const str = z.string(),
  num = z.number(),
  bool = z.boolean()
export const routeFields = {
  backupLineId: z.optional(str),
  backupExitIp: z.optional(str),
  policy: z.optional(z.enum(routePolicies)),
}
const line = z.object({
  id: str,
  name: str,
  host: str,
  port: num,
  protocol: z.optional(z.enum(proxyProtocols)),
  backend: z.optional(z.enum(proxyBackends)),
  summary: z.optional(str),
  note: str,
  exitIp: str,
  country: z.optional(str),
  planBindings: z.optional(num),
  backupBindings: z.optional(num),
  intervalMinutes: z.optional(num),
  nextCheckAt: z.optional(num),
  previousIp: z.optional(str),
  changedAt: z.optional(num),
  failures: z.optional(num),
  metrics: z.optional(
    z.object({
      requests: num,
      successes: num,
      failures: num,
      averageMs: z.nullable(num),
    }),
  ),
  checkedAt: num,
  latency: num,
  healthy: bool,
})
const limitField = z.nullable(num)
export const rateSample = z.object({
  model: str,
  checkedAt: num,
  requests: limitField,
  requestsLeft: limitField,
  requestsReset: str,
  tokens: limitField,
  tokensLeft: limitField,
  tokensReset: str,
})
export type RateSample = z.infer<typeof rateSample>
const account = z.object({
  ...routeFields,
  id: str,
  name: str,
  lineId: str,
  plan: z.enum(plans),
  status: z.enum(['正常', '已暂停', '待处理', '掉授权']),
  models: z.array(str),
  probeModel: str,
  checkedAt: num,
  reason: str,
  cooldown: num,
  expires: str,
  samples: z.array(rateSample),
})
const keyScope = z.enum(['api', 'chatgpt'])
const key = z.object({
  id: str,
  name: str,
  active: bool,
  createdAt: num,
  hint: str,
  scope: keyScope,
})
const usage = z.object({
  id: str,
  lineId: z.optional(z.nullable(str)),
  keyId: str,
  keyName: str,
  accountName: str,
  model: str,
  stream: bool,
  task: z.enum([
    ...benchmarkNames,
    ...planBenchmarks,
    'API 调用',
    '模型质检',
    'ChatGPT 对话',
    'ChatGPT 质检',
    'ChatGPT API',
  ]),
  strength: str,
  variant: bool,
  time: num,
  duration: num,
  input: num,
  output: num,
  cached: num,
  cacheReported: z.optional(bool),
  status: num,
  endpoint: str,
  ip: str,
  cost: z.nullable(num),
})
export const job = z.object({
  keyId: str,
  model: str,
  task: z.enum(benchmarkNames),
  strength: z.enum(strengths),
  variant: bool,
})
const data = z.object({
  views: num,
  reactions: z.array(z.object({ version: str, reaction: str, count: num, selected: bool })),
  user: z.object({
    email: str,
    admin: bool,
    totp: bool,
    id: str,
    limit: num,
    planPolicy: z.enum(planPoolPolicies),
    planOrder: z.enum(planPoolOrders),
  }),
  lines: z.array(line),
  accounts: z.array(account),
  keys: z.array(key),
  history: z.array(usage),
  invite: str,
  guests: z.array(z.object({ email: str, joined: num, active: bool })),
  results: z.array(
    z.object({
      id: str,
      scope: keyScope,
      task: str,
      model: str,
      strength: str,
      time: num,
      content: str,
      variant: bool,
    }),
  ),
  schedule: z.nullable(z.extend(job, { next: num, error: str })),
  totals: z.object({ requests: num, tokens: num, todayRequests: num, todayTokens: num }),
})
export const proxyCapabilities = z.object({
  protocols: z.array(z.enum(proxyProtocols)),
  backends: z.array(z.enum(['direct', 'local', 'external'])),
  localCore: z.optional(z.enum(['sing-box', 'mihomo'])),
  externalCore: z.optional(z.enum(['sidecar', 'config'])),
  externalEngine: z.optional(z.enum(['sing-box', 'mihomo'])),
  allowInsecure: bool,
})
export type ProxyCapabilities = z.infer<typeof proxyCapabilities>
export const session = z.object({
  first: bool,
  provider: str,
  smtp: z.optional(bool),
  proxy: z.optional(proxyCapabilities),
  workspace: z.nullable(data),
})
export type Session = z.infer<typeof session>
export type Workspace = z.infer<typeof data>
export type Line = z.infer<typeof line>
export type Account = z.infer<typeof account>
export type ApiKey = z.infer<typeof key>
export type Usage = z.infer<typeof usage>
export type Job = z.infer<typeof job>

export function isPlanTask(task: Usage['task']) {
  return task.startsWith('ChatGPT ')
}

export type OutletBinding = {
  lineId?: string | null
  exitIp?: string | null
  backupLineId?: string | null
  backupExitIp?: string | null
  policy?: RoutePolicy | null
}

// 前端显示、服务端调度和发起请求前的最后核对使用同一选择规则。
export function selectOutlet<T extends { id: string; healthy: boolean | number; exitIp: string }>(
  binding: OutletBinding,
  lines: readonly T[],
): T | undefined {
  if (!binding.lineId) return
  if (binding.policy !== 'backup') {
    const primary = lines.find(
      (l) =>
        l.id === binding.lineId &&
        l.healthy &&
        (binding.exitIp == null || l.exitIp === binding.exitIp),
    )
    if (primary || binding.policy !== 'auto') return primary
  }
  if (!binding.backupExitIp || binding.backupLineId === binding.lineId) return
  return lines.find(
    (l) => l.id === binding.backupLineId && l.healthy && l.exitIp === binding.backupExitIp,
  )
}
export function availableAccounts(w: Pick<Workspace, 'lines' | 'accounts'>) {
  return w.accounts.filter((a) => a.status === '正常' && selectOutlet(a, w.lines))
}
export function catalog(
  accounts: Pick<Account, 'id' | 'status' | 'models' | 'probeModel'>[],
  scope: string,
) {
  const active = accounts.filter((a) => a.status === '正常' && (!scope || a.id === scope))
  const proven = active.filter((a) => a.models.includes(a.probeModel)).map((a) => a.probeModel)
  return [...new Set([...proven, ...active.flatMap((a) => a.models)])]
}
export function readySteps(w: Workspace) {
  return [
    w.lines.some((l) => l.healthy),
    w.accounts.length > 0,
    availableAccounts(w).length > 0,
    w.keys.some((k) => k.active && k.scope === 'api'),
  ]
}
