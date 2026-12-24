import * as z from 'zod/mini'

export const plans = ['API', 'PLUS', 'PRO 100X', 'PRO 200X', 'PRO 500X', 'TEAM', '未知'] as const
export const benchmarkNames = ['鹈鹕测试', '糖果测试', '字符测试'] as const
export const strengths = ['default', 'low', 'medium', 'high', 'xhigh'] as const
const str = z.string(),
  num = z.number(),
  bool = z.boolean()
const line = z.object({
  id: str,
  name: str,
  host: str,
  port: num,
  note: str,
  exitIp: str,
  country: z.optional(str),
  planBindings: z.optional(num),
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
const key = z.object({
  id: str,
  name: str,
  active: bool,
  createdAt: num,
  hint: str,
  scope: z.enum(['api', 'chatgpt']),
})
const usage = z.object({
  id: str,
  keyId: str,
  keyName: str,
  accountName: str,
  model: str,
  stream: bool,
  task: z.enum([
    ...benchmarkNames,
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
  user: z.object({ email: str, admin: bool, totp: bool, id: str, limit: num }),
  lines: z.array(line),
  accounts: z.array(account),
  keys: z.array(key),
  history: z.array(usage),
  invite: str,
  guests: z.array(z.object({ email: str, joined: num, active: bool })),
  results: z.array(
    z.object({
      id: str,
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
export const session = z.object({ first: bool, provider: str, workspace: z.nullable(data) })
export type Session = z.infer<typeof session>
export type Workspace = z.infer<typeof data>
export type Line = z.infer<typeof line>
export type Account = z.infer<typeof account>
export type ApiKey = z.infer<typeof key>
export type Usage = z.infer<typeof usage>
export type Job = z.infer<typeof job>

export function isPlanTask(task: Usage['task']) {
  return task === 'ChatGPT 对话' || task === 'ChatGPT 质检' || task === 'ChatGPT API'
}

export function availableAccounts(w: Pick<Workspace, 'lines' | 'accounts'>) {
  return w.accounts.filter(
    (a) => a.status === '正常' && w.lines.some((l) => l.id === a.lineId && l.healthy),
  )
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
