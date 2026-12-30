import { alertBaselineMinutes, type AlertKind, type AlertRule } from '../src/lib/admin-alerts.ts'
import { cacheReport, cacheRequests } from './cache-stats.ts'
import type { Store } from './store.ts'

export type Signal = {
  kind: AlertKind
  subject: string
  value: number | null
  samples: number
  baseline: number | null
}
export type AlertSamples = { signals: Signal[] }
type Reader = Pick<Store, 'one' | 'all'>
const minute = 60_000
const health = `FROM gateway_attempts a JOIN gateway_requests r ON r.id=a.requestId
 WHERE a.health=1 AND r.source='gateway' AND a.time>? AND a.time<=?`

function cacheRate(db: Reader, from: number, to: number) {
  return db.one<{ samples: number; rate: number | null }>(
    `
    SELECT count(*) AS samples,100.0*sum(r.cached)/sum(r.cacheInput) AS rate
    FROM gateway_requests r WHERE r.time>? AND r.time<=? AND ${cacheRequests} AND ${cacheReport}`,
    from,
    to,
  )!
}

// 只读线程中读取同一个 SQLite 快照。只返回判定所需的汇总值。
export function alertSamples(db: Reader, rules: AlertRule[], now: number): AlertSamples {
  const signals: Signal[] = []
  for (const rule of rules) {
    if (!rule.enabled) continue
    const { kind } = rule
    const since = now - rule.windowMinutes * minute
    switch (kind) {
      case 'upstream':
      case 'latency': {
        const sql =
          kind === 'upstream'
            ? `SELECT a.upstreamId AS subject,count(*) AS samples,100.0*sum(a.reason<>'ok')/count(*) AS value
            ${health} GROUP BY a.upstreamId`
            : `WITH ranked AS (SELECT a.upstreamId AS subject,a.ttft,
            count(*) OVER(PARTITION BY a.upstreamId) AS samples,
            row_number() OVER(PARTITION BY a.upstreamId ORDER BY a.ttft DESC) AS pos
            ${health} AND a.stream=1 AND a.ttft IS NOT NULL)
            SELECT subject,samples,ttft/1000.0 AS value FROM ranked WHERE pos=1+samples/20`
        for (const row of db.all<{ subject: string; samples: number; value: number }>(
          sql,
          since,
          now,
        ))
          signals.push({
            kind,
            ...row,
            baseline: null,
            value: row.samples >= rule.samples ? row.value : null,
          })
        break
      }
      case 'cache': {
        const base = cacheRate(db, since - alertBaselineMinutes * minute, since)
        const current = cacheRate(db, since, now)
        const valid = base.samples >= rule.samples && current.samples >= rule.samples
        const drop =
          valid && base.rate !== null && current.rate !== null ? base.rate - current.rate : null
        signals.push({
          kind,
          subject: '',
          samples: current.samples,
          value: drop,
          baseline: base.rate,
        })
        break
      }
      case 'plan': {
        // 仅使用明确分类的额度事件，普通 429 不参与，重复拒绝按账号去重。
        const { value } = db.one<{ value: number }>(
          `SELECT count(*) AS value FROM (
          SELECT r.owner,a.accountPrefix FROM gateway_attempts a JOIN gateway_requests r ON r.id=a.requestId
          WHERE a.time>? AND a.time<=? AND r.source='gateway' AND r.scope='chatgpt' AND a.reason='plan_limit'
          GROUP BY r.owner,a.accountPrefix)`,
          since,
          now,
        )!
        signals.push({ kind, subject: '', samples: value, value, baseline: null })
        break
      }
      case 'isp': {
        const { value } = db.one<{ value: number }>(
          'SELECT count(*) AS value FROM lines WHERE healthy=0 AND failures>=?',
          rule.samples,
        )!
        signals.push({ kind, subject: '', samples: value, value, baseline: null })
        break
      }
    }
  }
  return { signals }
}
