import * as z from 'zod/mini'
import { proxyBackends, proxyProtocols } from './line.ts'
import { adminAccessFields } from './admin-permissions.ts'
import { upstreamProtocols } from './admin-catalog.ts'
import { planPoolOrders, channelOrders, channelProtocols } from './channel-options.ts'
import { resourceLimitsSchema, resourceUsageSchema } from './resource-quotas.ts'

export const plans = ['API', 'PLUS', 'PRO 100X', 'PRO 200X', 'PRO 500X', 'TEAM', '未知'] as const
export const benchmarkNames = ['鹈鹕测试', '糖果测试', '字符测试'] as const
const planBenchmarks = benchmarkNames.map((name) => `ChatGPT ${name}` as const)
export const strengths = ['default', 'low', 'medium', 'high', 'xhigh'] as const
export const checkIntervals = [0, 1, 5, 15, 30, 60] as const
export const routePolicies = ['primary', 'auto', 'backup'] as const
export type RoutePolicy = (typeof routePolicies)[number]
export const planPoolPolicies = ['pool_pause', 'account_pause', 'failover'] as const
export type PlanPoolPolicy = (typeof planPoolPolicies)[number]
export * from './channel-options.ts'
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
  channelId: str,
  name: str,
  lineId: str,
  plan: z.enum(plans),
  status: z.enum(['正常', '已暂停', '待处理', '掉授权']),
  models: z.array(str),
  gatewayModels: z.optional(z.array(str)),
  probeModel: str,
  checkedAt: num,
  reason: str,
  cooldown: num,
  expires: str,
  samples: z.array(rateSample),
})
const keyScope = z.enum(['api', 'chatgpt'])
export type KeyScope = z.infer<typeof keyScope>
export const channelPolicies = ['inherit', ...planPoolPolicies] as const
export const channelOutletPolicies = ['inherit', 'bound', 'primary', 'backup'] as const
export function defaultChannelId(scope: KeyScope) {
  return scope === 'api' ? 'default-api' : 'default-chatgpt'
}
const channel = z.object({
  id: str,
  name: str,
  scope: keyScope,
  upstreamId: str,
  protocol: z.enum(channelProtocols),
  enabled: bool,
  priority: num,
  weight: num,
  maxConcurrency: num,
  models: z.array(str),
  order: z.enum(channelOrders),
  policy: z.enum(channelPolicies),
  outletPolicy: z.enum(channelOutletPolicies),
  accountIds: z.array(str),
  availableModels: z.array(str),
  inFlight: num,
  requests: num,
  tokens: num,
})
export type Channel = z.infer<typeof channel>
export type ChannelOrder = Channel['order']
export type ChannelPolicy = Channel['policy']
const upstream = z.object({
  id: str,
  name: str,
  host: str,
  protocol: z.optional(z.enum(upstreamProtocols)),
  enabled: z.optional(bool),
})
export type Upstream = z.infer<typeof upstream>
const key = z.object({
  id: str,
  name: str,
  active: bool,
  createdAt: num,
  hint: str,
  scope: keyScope,
  channelIds: z.array(str),
  models: z.array(str),
  maxConcurrency: num,
})
const usage = z.object({
  id: str,
  channelId: z.optional(z.nullable(str)),
  channelName: z.optional(z.nullable(str)),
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
    ...adminAccessFields,
    quotas: resourceLimitsSchema,
    resourceUsage: resourceUsageSchema,
    totp: bool,
    id: str,
    limit: num,
    planPolicy: z.enum(planPoolPolicies),
    planOrder: z.enum(planPoolOrders),
  }),
  lines: z.array(line),
  accounts: z.array(account),
  channels: z.array(channel),
  upstreams: z.array(upstream),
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

// 管理接口只返回各自的字段白名单，始终独立于普通工作空间会话。
export * from './admin-users.ts'
export * from './admin-analytics.ts'
export * from './diagnostic-events.ts'
export * from './admin-monitor.ts'
export * from './admin-cache.ts'
export * from './admin-alerts.ts'
export * from './admin-diagnostics.ts'
export * from './admin-permissions.ts'
export * from './admin-catalog.ts'
export * from './resource-quotas.ts'
const adminMember = z.object({ id: str, email: str })
const adminPageFields = { page: num, pageSize: num, total: num }
export const invitationViews = ['invited', 'unused', 'used'] as const
export type InvitationView = (typeof invitationViews)[number]
export const adminInvitationsSchema = z.object({
  ...adminPageFields,
  counts: z.object({ invited: num, unused: num, used: num }),
  items: z.array(
    z.object({
      source: adminMember,
      created: num,
      member: z.nullable(z.extend(adminMember, { joined: num, activated: bool })),
    }),
  ),
})
export const adminActions = [
  'overview',
  'users',
  'user',
  'usage',
  'requests',
  'diagnostics',
  'diagnostic',
  'alert-rule',
  'alert-action',
  'alert-email',
  'invitations',
  'note',
  'remove-note',
  'cdk',
  'smtp',
  'administrators',
  'administrator',
  'grant-admin',
  'edit-admin',
  'revoke-admin',
  'quotas',
  'quota',
  'update-quota',
  'reset-quota',
  'upstreams',
  'save-upstream',
  'delete-upstream',
  'check-upstream',
  'models',
  'save-model',
  'delete-model',
] as const
export type AdminAction = (typeof adminActions)[number]
export const adminAuditSchema = z.object({
  ...adminPageFields,
  items: z.array(
    z.object({
      id: num,
      actor: adminMember,
      action: z.enum(adminActions),
      target: z.nullable(adminMember),
      details: z.nullable(str),
      time: num,
    }),
  ),
})

export function allowsModel(models: readonly string[], model: string) {
  return models.length === 0 || models.includes(model)
}

export function keyModels(
  channels: readonly Channel[],
  key: Pick<ApiKey, 'channelIds' | 'scope' | 'models'>,
) {
  const models = new Set<string>()
  for (const ch of channels) {
    if (!ch.enabled || ch.scope !== key.scope || !key.channelIds.includes(ch.id)) continue
    for (const model of ch.availableModels) {
      if (allowsModel(ch.models, model) && allowsModel(key.models, model)) models.add(model)
    }
  }
  return [...models]
}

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
// 渠道只筛选账号已选定的出口，不能绕过主备策略、可用性或确认 IP 的核对。
export function channelAllowsOutlet(
  channel: Pick<Channel, 'scope' | 'outletPolicy'>,
  binding: OutletBinding | null | undefined,
  lines: readonly { id: string; healthy: boolean | number; exitIp: string }[],
) {
  if (!binding?.lineId) return channel.scope === 'chatgpt' && channel.outletPolicy === 'inherit'
  const route = selectOutlet(binding, lines)
  if (!route) return false
  if (channel.outletPolicy === 'primary') return route.id === binding.lineId
  if (channel.outletPolicy === 'backup') return route.id === binding.backupLineId
  return channel.outletPolicy === 'inherit' || channel.outletPolicy === 'bound'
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
  const channels = w.channels.filter(
    (c) =>
      c.scope === 'api' &&
      c.enabled &&
      c.availableModels.length &&
      w.accounts.some(
        (a) => a.channelId === c.id && a.status === '正常' && channelAllowsOutlet(c, a, w.lines),
      ),
  )
  return [
    w.lines.some((l) => l.healthy),
    w.accounts.length > 0,
    channels.length > 0,
    w.keys.some((k) => k.active && k.scope === 'api' && keyModels(channels, k).length > 0),
  ]
}
