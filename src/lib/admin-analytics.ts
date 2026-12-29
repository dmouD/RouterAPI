import * as z from 'zod/mini'

export const adminRanges = ['today', '24h', '7d', '30d', 'all'] as const
export type AdminRange = (typeof adminRanges)[number]
const num = z.number()
const str = z.string()
const scope = z.enum(['api', 'chatgpt'])

// 比例基于汇总后的分子、分母计算。没有已计价的请求时 knownCost 保持为空。
const metrics = z.object({
  requests: num,
  successes: num,
  input: num,
  output: num,
  cached: num,
  cacheInput: num,
  averageMs: z.nullable(num),
  knownCost: z.nullable(num),
  unpricedRequests: num,
  planRequests: num,
})
export type AdminMetrics = z.infer<typeof metrics>

export const adminTrafficSchema = z.object({ inFlight: z.int().check(z.nonnegative()) })
export const adminOverviewSchema = z.object({
  now: num,
  totalUsers: num,
  newUsers: num,
  activeUsers: num,
  apiAccounts: num,
  planAccounts: num,
  inFlight: adminTrafficSchema.shape.inFlight,
  today: metrics,
  trend: z.array(z.object({ time: num, requests: num, tokens: num, failures: num })),
  topUsers: z.array(z.object({ userId: str, email: str, requests: num, tokens: num })),
})
export type AdminOverviewData = z.infer<typeof adminOverviewSchema>

const target = {
  userId: z.nullable(str),
  email: z.nullable(str),
}
export const adminUsageSchema = z.object({
  ...target,
  totals: metrics,
  models: z.array(z.extend(metrics, { model: str })),
  channels: z.array(z.extend(metrics, { userId: str, email: str, channelId: z.nullable(str) })),
  keys: z.array(z.extend(metrics, { keyPrefix: z.string().check(z.regex(/^[a-f0-9]{8}$/)) })),
  statuses: z.array(z.object({ status: num, requests: num })),
})
export type AdminUsageData = z.infer<typeof adminUsageSchema>

export const adminRequestsSchema = z.object({
  ...target,
  page: num,
  pageSize: num,
  total: num,
  items: z.array(
    z.object({
      id: str,
      diagnosticId: z.optional(z.nullable(str)),
      userId: str,
      email: str,
      channelId: z.nullable(str),
      model: str,
      scope,
      time: num,
      duration: num,
      status: num,
      input: num,
      output: num,
      cached: z.nullable(num),
      cost: z.nullable(num),
      stream: z.boolean(),
    }),
  ),
})
export type AdminRequestsData = z.infer<typeof adminRequestsSchema>
