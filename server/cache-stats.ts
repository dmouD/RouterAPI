import { type AdminCacheData, type CacheMetrics, type CacheScope } from '../src/lib/admin-cache.ts'
import { monitorWindowMs, type MonitorRange } from '../src/lib/admin-monitor.ts'
import { buckets } from './monitor-stats.ts'
import type { Store } from './store.ts'

type Reader = Pick<Store, 'one' | 'all'>
export type CacheSnapshot = Omit<AdminCacheData, 'active' | 'scope' | 'range'>
export const cacheRequests = `r.source='gateway' AND r.upstreamId IS NOT NULL AND r.model IS NOT NULL
  AND r.endpoint IN ('/v1/responses','/v1/responses/compact')`
export const cacheReport = 'r.metered=1 AND r.cacheInput>0 AND r.cached BETWEEN 0 AND r.cacheInput'

// 按输入 Token 加权。没上报缓存明细的请求仍计入有用量的输入与报告覆盖率分母。
const metrics = `
 count(*) AS requests,
 count(*) FILTER(WHERE r.metered=1 AND r.input>0) AS inputs,
 coalesce(sum(r.input) FILTER(WHERE r.metered=1),0) AS input,
 count(*) FILTER(WHERE ${cacheReport}) AS reported,
 coalesce(sum(r.cacheInput) FILTER(WHERE ${cacheReport}),0) AS cacheInput,
 coalesce(sum(r.cached) FILTER(WHERE ${cacheReport}),0) AS cached,
 count(*) FILTER(WHERE r.sessionEvent='new') AS created,
 count(*) FILTER(WHERE r.sessionEvent='expired') AS expired,
 count(*) FILTER(WHERE r.sessionEvent IN ('reused','reassigned')) AS opportunities,
 count(*) FILTER(WHERE r.sessionEvent='reused') AS reused,
 coalesce(sum(r.accountChanges),0) AS accountChanges,
 coalesce(sum(r.channelChanges),0) AS channelChanges,
 count(r.sessionEvent) AS tracked`
const empty: CacheMetrics = {
  requests: 0,
  inputs: 0,
  input: 0,
  reported: 0,
  cacheInput: 0,
  cached: 0,
  created: 0,
  expired: 0,
  opportunities: 0,
  reused: 0,
  accountChanges: 0,
  channelChanges: 0,
  tracked: 0,
}

export function cacheSnapshot(
  db: Reader,
  range: MonitorRange,
  scope: CacheScope,
  now: number,
): CacheSnapshot {
  const count = buckets[range]
  const since = now - monitorWindowMs[range]
  const step = monitorWindowMs[range] / count
  const where =
    ` WHERE r.time BETWEEN ? AND ? AND ${cacheRequests}` + (scope === 'all' ? '' : ' AND r.scope=?')
  const args = scope === 'all' ? [since, now] : [since, now, scope]
  const from = ' FROM gateway_requests r' + where
  const models = db.all<CacheSnapshot['models'][number]>(
    'SELECT r.model,' +
      metrics +
      from +
      ' GROUP BY r.model ORDER BY input DESC,requests DESC,r.model',
    ...args,
  )
  const totals = { ...empty }
  const fields = Object.keys(empty) as (keyof CacheMetrics)[]
  for (const row of models) for (const field of fields) totals[field] += row[field]
  const trend = Array.from({ length: count }, (_, i) => ({ time: since + i * step, ...empty }))
  for (const { slot, ...row } of db.all<CacheMetrics & { slot: number }>(
    `SELECT min(?,CAST((r.time-?)/? AS INTEGER)) AS slot,${metrics} ${from} GROUP BY slot`,
    count - 1,
    since,
    step,
    ...args,
  )) {
    trend[slot] = { time: since + slot * step, ...row }
  }
  const reasons = totals.accountChanges
    ? db.all<CacheSnapshot['reasons'][number]>(
        `SELECT a.switchReason AS reason,count(*) AS count FROM gateway_requests r JOIN gateway_attempts a ON a.requestId=r.id
      ${where} AND r.accountChanges>0 AND a.switchReason IS NOT NULL GROUP BY a.switchReason ORDER BY count DESC,a.switchReason`,
        ...args,
      )
    : []
  return { now, totals, models, trend, reasons }
}
