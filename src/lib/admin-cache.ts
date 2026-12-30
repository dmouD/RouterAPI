import * as z from 'zod/mini'
import { monitorRanges } from './admin-monitor.ts'

export const cacheScopes = ['all', 'api', 'chatgpt'] as const
export type CacheScope = (typeof cacheScopes)[number]
export const sessionDecisions = [
  'new',
  'expired',
  'reused',
  'reassigned',
  'unbound',
  'rotated',
] as const
export type SessionDecision = (typeof sessionDecisions)[number]
export const switchLabels = {
  planLimit: '套餐或应用限额',
  rateLimit: '上游限流或额度受限',
  auth: '账号授权不可用',
  paused: '原账号已暂停或冷却',
  outlet: 'ISP 出口不可用',
  model: '模型不可用或未通过质检',
  permission: '密钥未授权原渠道',
  channel: '原渠道停用或配置变更',
  priority: '手动调整调度顺序',
  rotation: '按请求轮询',
  rejected: '上游拒绝后换号',
  unavailable: '原账号不可用或绑定已变化',
} as const
export type SwitchReason = keyof typeof switchLabels
export const switchReasons = Object.keys(switchLabels) as SwitchReason[]
const n = z.int().check(z.nonnegative())
const metrics = {
  requests: n,
  inputs: n,
  input: n,
  reported: n,
  cacheInput: n,
  cached: n,
  created: n,
  expired: n,
  opportunities: n,
  reused: n,
  accountChanges: n,
  channelChanges: n,
  tracked: n,
}
export const adminCacheSchema = z.object({
  range: z.enum(monitorRanges),
  scope: z.enum(cacheScopes),
  now: n,
  active: n,
  totals: z.object(metrics),
  models: z.array(
    z.object({
      ...metrics,
      model: z.string().check(z.regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,199}$/)),
    }),
  ),
  reasons: z.array(z.object({ reason: z.enum(switchReasons), count: n })),
  trend: z.array(z.object({ time: n, ...metrics })),
})
export type AdminCacheData = z.infer<typeof adminCacheSchema>
export type CacheMetrics = AdminCacheData['totals']
