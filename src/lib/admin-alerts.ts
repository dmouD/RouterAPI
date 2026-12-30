import * as z from 'zod/mini'
import { upstreamIdPattern } from './admin-monitor.ts'

export const alertLabels = {
  upstream: '上游失败率',
  latency: '首字延迟',
  concurrency: '渠道并发',
  cache: '缓存命中率下降',
  plan: '套餐额度拒绝',
  isp: 'ISP 线路异常',
  system: '系统存储',
} as const
export type AlertKind = keyof typeof alertLabels
export const alertKinds = Object.keys(alertLabels) as AlertKind[]
export const alertStates = ['pending', 'acknowledged', 'muted', 'resolved'] as const
export type AlertState = (typeof alertStates)[number]
export const alertStateLabels: Record<AlertState, string> = {
  pending: '待处理',
  acknowledged: '已确认',
  muted: '暂时静默',
  resolved: '已恢复',
}
export const alertMuteMinutes = [15, 60, 240, 1440] as const
export const alertInterval = 30_000
export const alertHistoryDays = 30
export const alertBaselineMinutes = 60

const count = z.int().check(z.nonnegative())
const kind = z.enum(alertKinds)
const settings = z.strictObject({
  kind,
  enabled: z.boolean(),
  threshold: count,
  windowMinutes: count,
  samples: count,
  holdMinutes: count,
  cooldownMinutes: count,
  version: count,
})
export type AlertRule = z.infer<typeof settings>
type Parameter = Exclude<keyof AlertRule, 'kind' | 'version' | 'enabled'>
type Field = { key: Parameter; label: string; min: number; max: number; initial: number }
const thresholds: Record<AlertKind, [string, number, number]> = {
  upstream: ['失败率超过（%）', 99, 20],
  latency: ['P95 首字延迟超过（秒）', 600, 10],
  concurrency: ['渠道并发达到上限的（%）', 100, 90],
  cache: ['命中率下降至少（百分点）', 100, 30],
  plan: ['达到限额的账号数', 10000, 2],
  isp: ['异常线路数', 10000, 2],
  system: ['可用空间低于（MiB）', 1048576, 512],
}
export function alertFields(kind: AlertKind): Field[] {
  const [label, max, initial] = thresholds[kind]
  const fields: Field[] = [{ key: 'threshold', label, max, initial, min: 1 }]
  if (['upstream', 'latency', 'cache', 'plan', 'system'].includes(kind))
    fields.push({
      key: 'windowMinutes',
      label: kind === 'system' ? '写入故障回看（分钟）' : '统计窗口（分钟）',
      min: 1,
      max: 60,
      initial: 5,
    })
  if (['upstream', 'latency', 'cache'].includes(kind))
    fields.push({
      key: 'samples',
      label: kind === 'cache' ? '每个窗口最少报告数' : '最少样本数',
      min: 1,
      max: 100000,
      initial: kind === 'latency' ? 5 : 20,
    })
  if (kind === 'isp')
    fields.push({ key: 'samples', label: '每条线路连续失败次数', min: 1, max: 100, initial: 3 })
  if (kind === 'concurrency' || kind === 'latency')
    fields.push({ key: 'holdMinutes', label: '持续时间（分钟）', min: 0, max: 60, initial: 5 })
  fields.push({
    key: 'cooldownMinutes',
    label: '同类邮件冷却（分钟）',
    min: 1,
    max: 1440,
    initial: 30,
  })
  return fields
}
export function sameAlertSettings(a: AlertRule, b: AlertRule) {
  return (
    a.kind === b.kind &&
    a.enabled === b.enabled &&
    alertFields(a.kind).every(({ key }) => a[key] === b[key])
  )
}
export function defaultAlertRule(kind: AlertKind): AlertRule {
  const rule: AlertRule = {
    kind,
    enabled: true,
    threshold: 0,
    samples: 0,
    windowMinutes: 0,
    holdMinutes: 0,
    cooldownMinutes: 0,
    version: 0,
  }
  for (const field of alertFields(kind)) rule[field.key] = field.initial
  return rule
}
export const alertRuleSchema = settings.check(
  z.refine((rule) => {
    const fields = alertFields(rule.kind)
    const keys: Parameter[] = [
      'threshold',
      'samples',
      'windowMinutes',
      'holdMinutes',
      'cooldownMinutes',
    ]
    return keys.every((key) => {
      const field = fields.find((f) => f.key === key)
      return field ? rule[key] >= field.min && rule[key] <= field.max : rule[key] === 0
    })
  }),
)
export const alertRulesSchema = z
  .array(alertRuleSchema)
  .check(
    z.refine(
      (items) =>
        items.length === alertKinds.length &&
        new Set(items.map((i) => i.kind)).size === alertKinds.length,
    ),
  )
export function alertCondition(rule: AlertRule) {
  const { threshold: n, samples: s, windowMinutes: w, holdMinutes: h } = rule
  const hold = h ? '，持续 ' + h + ' 分钟' : ''
  switch (rule.kind) {
    case 'upstream':
      return `近 ${w} 分钟同一上游至少 ${s} 次有效尝试，失败率超过 ${n}%`
    case 'latency':
      return `近 ${w} 分钟同一上游至少 ${s} 次流式首字样本，P95 超过 ${n} 秒${hold}`
    case 'concurrency':
      return `单个渠道并发达到上限的 ${n}%${hold}`
    case 'cache':
      return `近 ${w} 分钟命中率比之前 ${alertBaselineMinutes} 分钟下降至少 ${n} 个百分点，两个窗口各有至少 ${s} 份报告`
    case 'plan':
      return `近 ${w} 分钟至少 ${n} 个套餐账号收到明确的额度拒绝`
    case 'isp':
      return `至少 ${n} 条 ISP 线路各连续检测失败 ${s} 次`
    case 'system':
      return `可用磁盘空间低于 ${n} MiB，或近 ${w} 分钟出现数据库写入故障`
  }
}
const alertItemSchema = z.object({
  id: z.string().check(z.regex(/^[a-f0-9]{32}$/)),
  kind,
  upstreamId: z.nullable(z.string().check(z.regex(upstreamIdPattern))),
  subject: z.string(),
  storage: z.nullable(z.enum(['writes', 'disk'])),
  state: z.enum(alertStates),
  value: z.number(),
  samples: count,
  baseline: z.nullable(z.number()),
  opened: count,
  lastSeen: count,
  hits: count,
  acknowledged: z.nullable(count),
  mutedUntil: z.nullable(count),
  resolved: z.nullable(count),
  resolution: z.nullable(z.enum(['recovered', 'disabled', 'removed'])),
  missing: z.boolean(),
  version: count,
  threshold: count,
})
export type AlertItem = z.infer<typeof alertItemSchema>
export const alertSummarySchema = z.object({ pending: count })
export const adminAlertsSchema = z.object({
  now: count,
  checked: z.nullable(count),
  degraded: z.boolean(),
  rules: alertRulesSchema,
  counts: z.object({ pending: count, acknowledged: count, muted: count, resolved: count }),
  email: z.object({
    enabled: z.boolean(),
    subscribed: z.boolean(),
    pending: count,
    failed: count,
    sent: z.nullable(count),
  }),
  page: count,
  pageSize: count,
  total: count,
  items: z.array(alertItemSchema),
})
export type AdminAlertsData = z.infer<typeof adminAlertsSchema>
export const alertResultSchema = z.object({ ok: z.literal(true) })
