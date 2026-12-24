import * as z from 'zod/mini'
const windowSchema = z.object({
  kind: z.enum(['primary', 'secondary']),
  remaining: z.number(),
  minutes: z.nullable(z.number()),
  resetsAt: z.nullable(z.number()),
})
const bucket = z.object({
  id: z.string(),
  windows: z.array(windowSchema),
  balance: z.nullable(z.string()),
  unlimited: z.boolean(),
})
export const quota = z.object({
  plan: z.string(),
  buckets: z.array(bucket),
  resetCredits: z.nullable(z.number()),
})
export const management = z.object({
  snapshot: quota,
  checkedAt: z.number(),
  nextAt: z.number(),
  error: z.string(),
})
export type Quota = z.infer<typeof quota>
export type Managed = z.infer<typeof management>
export type QuotaWindow = z.infer<typeof windowSchema>

export function windowName(window: QuotaWindow) {
  const minutes = window.minutes
  if (!minutes) return window.kind === 'primary' ? '主要窗口' : '次要窗口'
  if (minutes === 10080) return '每周'
  if (minutes % 1440 === 0) return minutes / 1440 + ' 天'
  if (minutes % 60 === 0) return minutes / 60 + ' 小时'
  return minutes + ' 分钟'
}
export function remainingText(window: QuotaWindow, now = Date.now()) {
  if (window.resetsAt !== null && window.resetsAt <= now) return '待同步'
  return window.remaining + '%'
}
