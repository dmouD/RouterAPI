import {
  monitorWindowMs,
  type AdminMonitorData,
  type MonitorMetrics,
  type MonitorRange,
  type MonitorUpstream,
} from '../src/lib/admin-monitor.ts'
import type { Store } from './store.ts'

type Reader = Pick<Store, 'one' | 'all'>
export const buckets: Record<MonitorRange, number> = {
  '5m': 30,
  '15m': 30,
  '1h': 60,
  '24h': 48,
  '7d': 56,
}

// 全站按逻辑请求计数，包括调度前拒绝。上游单独按真实尝试计数，
// 只使用发起时已分类的有效样本，不把本地拒绝、线路故障等归因于供应商。
const requests = `FROM gateway_requests WHERE time BETWEEN ? AND ?
  AND endpoint IN ('/v1/responses','/v1/responses/compact')`
const attempts = 'FROM gateway_attempts WHERE time BETWEEN ? AND ? AND health=1'
const selectedAttempts = attempts + ' AND upstreamId=?'
const volume = `
  count(*) AS requests,
  count(*) FILTER (WHERE reason='ok') AS successes,
  count(*) FILTER (WHERE metered=1) AS metered,
  coalesce(sum(input+output) FILTER (WHERE metered=1),0) AS tokens,
  round(avg(duration)) AS averageMs,
  round(avg(ttft) FILTER (WHERE stream=1)) AS ttftMs`

type Summary = MonitorMetrics & Pick<MonitorUpstream, 'lastSuccess' | 'lastFailure'>
export const empty: Summary = {
  requests: 0,
  successes: 0,
  metered: 0,
  tokens: 0,
  cacheInput: 0,
  cached: 0,
  rateLimited: 0,
  streams: 0,
  interrupted: 0,
  rpm: 0,
  tpm: 0,
  averageMs: null,
  p95Ms: null,
  ttftMs: null,
  lastSuccess: null,
  lastFailure: null,
}

function summarize(
  db: Reader,
  range: MonitorRange,
  by: 'all' | 'upstreamId' | 'model',
  args: (string | number)[],
) {
  const group = by === 'all' ? "''" : by
  const from = by === 'all' ? requests : by === 'model' ? selectedAttempts : attempts
  const rows = db.all<Omit<Summary, 'rpm' | 'tpm' | 'p95Ms'> & { label: string }>(
    `SELECT ${group} AS label,${volume},
       coalesce(sum(cached) FILTER (WHERE metered=1),0) AS cached,
       coalesce(sum(cacheInput) FILTER (WHERE metered=1),0) AS cacheInput,
       count(*) FILTER (WHERE status=429) AS rateLimited,
       count(*) FILTER (WHERE stream=1) AS streams,
       count(*) FILTER (WHERE stream=1 AND reason='stream_interrupted') AS interrupted,
       max(time) FILTER (WHERE reason='ok') AS lastSuccess,
       max(time) FILTER (WHERE reason<>'ok') AS lastFailure
     ${from} ${by === 'all' ? 'HAVING count(*)>0' : 'GROUP BY label'}
     ${by === 'model' ? 'ORDER BY requests DESC,label LIMIT 10' : ''}`,
    ...args,
  )
  // 第 ceil(n × 0.95) 小的值等于降序跳过 floor(n / 20) 项后的首项。
  // 只为已展示的分组排序耗时列，避免全量排序宽行或将每条请求加载到 JS。
  const percentile = `SELECT duration ${from} ${by === 'all' ? '' : 'AND ' + group + '=?'}
    ORDER BY duration DESC LIMIT 1 OFFSET ?`
  const minutes = monitorWindowMs[range] / 60_000
  return new Map(
    rows.map(({ label, ...row }) => {
      const params = by === 'all' ? args : [...args, label]
      const p95Ms =
        db.one<{ duration: number }>(percentile, ...params, Math.floor(row.requests / 20))
          ?.duration ?? null
      return [label, { ...row, p95Ms, rpm: row.requests / minutes, tpm: row.tokens / minutes }]
    }),
  )
}

export function snapshot(
  db: Reader,
  range: MonitorRange,
  upstreamId: string | undefined,
  now: number,
) {
  const since = now - monitorWindowMs[range]
  const bySource = summarize(db, range, 'upstreamId', [since, now])
  const from = upstreamId ? selectedAttempts : requests
  const args = upstreamId ? [since, now, upstreamId] : [since, now]
  const totals =
    (upstreamId ? bySource.get(upstreamId) : summarize(db, range, 'all', args).get('')) ?? empty
  const models = upstreamId
    ? Array.from(summarize(db, range, 'model', args), ([model, summary]) => ({ model, ...summary }))
    : []
  const errors = db.all<AdminMonitorData['errors'][number]>(
    `SELECT reason,count(*) AS count ${from} AND reason<>'ok' GROUP BY reason ORDER BY count DESC,reason`,
    ...args,
  )
  const count = buckets[range]
  const step = monitorWindowMs[range] / count
  const trend: AdminMonitorData['trend'] = Array.from({ length: count }, (_, index) => ({
    time: since + index * step,
    requests: 0,
    successes: 0,
    metered: 0,
    tokens: 0,
    averageMs: null,
    ttftMs: null,
  }))
  type Bucket = Omit<AdminMonitorData['trend'][number], 'time'> & { slot: number }
  for (const { slot, ...row } of db.all<Bucket>(
    `SELECT min(?,CAST((time-?)/? AS INTEGER)) AS slot,${volume} ${from} GROUP BY slot`,
    count - 1,
    since,
    step,
    ...args,
  )) {
    trend[slot] = { time: since + slot * step, ...row }
  }
  // 只统计已结束请求真正占用名额时观察到的并发，不能从今天的配置反推旧请求。
  const peak =
    db.one<{ value: number | null }>(
      upstreamId
        ? 'SELECT max(upstreamInFlight) AS value FROM gateway_requests WHERE time BETWEEN ? AND ? AND upstreamId=?'
        : 'SELECT max(inFlight) AS value ' + requests,
      ...args,
    )?.value ?? null
  // 一次失败尝试可能在同一请求内换号成功。最终失败的用户、渠道需要按租户去重。
  const impact = upstreamId
    ? (db.one<NonNullable<AdminMonitorData['impact']>>(
        `WITH affected AS (
        SELECT DISTINCT r.id,r.owner,r.channelId,r.reason='ok' AS recovered
        FROM gateway_attempts a JOIN gateway_requests r ON r.id=a.requestId
        WHERE a.time BETWEEN ? AND ? AND a.upstreamId=? AND a.health=1 AND a.reason<>'ok'
      )
      SELECT count(*) FILTER(WHERE NOT recovered) AS failed,count(*) FILTER(WHERE recovered) AS recovered,
        count(DISTINCT owner) FILTER(WHERE NOT recovered) AS users,
        (SELECT count(*) FROM (SELECT owner,channelId FROM affected
          WHERE NOT recovered AND owner IS NOT NULL AND channelId IS NOT NULL GROUP BY owner,channelId)) AS channels
      FROM affected`,
        ...args,
      ) ?? null)
    : null
  return { now, totals, trend, models, errors, bySource, peak, impact }
}

export type MonitorSnapshot = ReturnType<typeof snapshot>
