import * as z from 'zod/mini'
import { diagnosticReasons } from './diagnostic-events.ts'

export const monitorRanges = ['5m', '15m', '1h', '24h', '7d'] as const
export type MonitorRange = (typeof monitorRanges)[number]
const minute = 60_000
export const monitorWindowMs: Record<MonitorRange, number> = {
  '5m': 5 * minute,
  '15m': 15 * minute,
  '1h': 60 * minute,
  '24h': 24 * 60 * minute,
  '7d': 7 * 24 * 60 * minute,
}
export const upstreamIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/
export const monitorThresholds = { samples: 20, healthy: 98, degraded: 90 } as const
export const monitorSnapshotMs: Record<MonitorRange, number> = {
  '5m': 4_000,
  '15m': 4_000,
  '1h': 4_000,
  '24h': 15_000,
  '7d': 30_000,
}

const count = z.int().check(z.nonnegative())
const latency = z.nullable(z.number().check(z.nonnegative()))
const metrics = z.object({
  requests: count,
  successes: count,
  metered: count,
  tokens: count,
  cached: count,
  cacheInput: count,
  rateLimited: count,
  streams: count,
  interrupted: count,
  averageMs: latency,
  p95Ms: latency,
  ttftMs: latency,
  rpm: z.number(),
  tpm: z.number(),
})
export type MonitorMetrics = z.infer<typeof metrics>

const upstream = z.extend(metrics, {
  id: z.string(),
  name: z.string(),
  enabled: z.boolean(),
  inFlight: count,
  health: z.enum(['none', 'low', 'healthy', 'degraded', 'unhealthy']),
  lastSuccess: z.nullable(count),
  lastFailure: z.nullable(count),
})
export type MonitorUpstream = z.infer<typeof upstream>

export const adminMonitorSchema = z.object({
  now: count,
  range: z.enum(monitorRanges),
  upstreamId: z.nullable(z.string()),
  inFlight: count,
  peak: z.nullable(count),
  impact: z.nullable(z.object({ users: count, channels: count, failed: count, recovered: count })),
  totals: metrics,
  trend: z.array(
    z.object({
      time: count,
      requests: count,
      successes: count,
      metered: count,
      tokens: count,
      averageMs: latency,
      ttftMs: latency,
    }),
  ),
  errors: z.array(z.object({ reason: z.enum(diagnosticReasons), count })),
  upstreams: z.array(upstream),
  models: z.array(z.extend(metrics, { model: z.string() })),
})
export type AdminMonitorData = z.infer<typeof adminMonitorSchema>
