import {
  alertKinds,
  alertRuleSchema,
  defaultAlertRule,
  alertInterval,
  type AlertRule,
  type AlertKind,
  type AlertItem,
} from '../src/lib/admin-alerts.ts'
import type { Signal } from './alert-samples.ts'
import { enqueueOpened, enqueueResolved } from './alert-mail.ts'
import type { Config } from './config.ts'
import { id, type Store } from './store.ts'
import { upstreamOptions } from './upstreams.ts'

export type EventRow = Omit<AlertItem, 'upstreamId' | 'state' | 'missing' | 'storage'> & {
  missing: number
}

export function alertSources(config: Config, db: Store) {
  const sources = new Map<string, string>([['chatgpt', 'ChatGPT 官方套餐']])
  for (const item of upstreamOptions(config, db)) {
    if (!('enabled' in item) || item.enabled) sources.set(item.id, item.name)
  }
  return sources
}
export function loadRules(db: Store) {
  const stored = new Map<AlertKind, AlertRule>()
  for (const row of db.all<{ kind: string; settings: string }>(
    'SELECT kind,settings FROM alert_rules',
  )) {
    const rule = alertRuleSchema.parse(JSON.parse(row.settings))
    if (rule.kind === row.kind) stored.set(rule.kind, rule)
  }
  return alertKinds.map((kind) => stored.get(kind) ?? defaultAlertRule(kind))
}
export function resolveAlert(
  db: Store,
  row: EventRow,
  reason: NonNullable<AlertItem['resolution']>,
  now: number,
) {
  db.run(
    `UPDATE admin_alerts SET resolved=?,resolution=?,missing=0,version=version+1 WHERE id=? AND resolved IS NULL`,
    now,
    reason,
    row.id,
  )
  enqueueResolved(
    db,
    row.id,
    reason === 'recovered' && (!row.mutedUntil || row.mutedUntil <= now),
    now,
  )
}

export function exceeds(rule: AlertRule, signal: Signal) {
  if (signal.value === null) return false
  switch (rule.kind) {
    case 'upstream':
    case 'latency':
      return signal.value > rule.threshold
    case 'system':
      return signal.subject === 'writes' ? signal.value > 0 : signal.value < rule.threshold
    case 'cache':
      return signal.value + 1e-9 >= rule.threshold
    default:
      return signal.value >= rule.threshold
  }
}
type Streak = { start: number; last: number; version: number }
const keyOf = (row: { kind: AlertKind; subject: string }) => row.kind + ':' + row.subject

// 连续采样记录仅在本实例内有效。重启、长时间未采样、缺样和规则变化都重新计时。
export class AlertEvents {
  private streaks = new Map<string, Streak>()
  observe(
    db: Store,
    rules: AlertRule[],
    sources: Map<string, string>,
    signals: Signal[],
    now: number,
    mail: boolean,
  ) {
    const active = new Map(
      db
        .all<EventRow>('SELECT * FROM admin_alerts WHERE resolved IS NULL')
        .map((row) => [keyOf(row), row]),
    )
    const next = new Map<string, Streak>()
    for (const signal of signals) {
      const { kind, subject, value, samples, baseline } = signal
      const rule = rules.find((item) => item.kind === kind)!
      if (!rule.enabled || ((kind === 'upstream' || kind === 'latency') && !sources.has(subject)))
        continue
      const key = keyOf(signal)
      const row = active.get(key)
      if (value === null) continue
      active.delete(key)
      if (!exceeds(rule, signal)) {
        if (row) resolveAlert(db, row, 'recovered', now)
        continue
      }
      if (row) {
        db.run(
          `UPDATE admin_alerts SET lastSeen=?,hits=hits+1,value=?,samples=?,baseline=?,threshold=?,missing=0
          WHERE id=? AND lastSeen<?`,
          now,
          value,
          samples,
          baseline,
          rule.threshold,
          row.id,
          now,
        )
        continue
      }
      const previous = this.streaks.get(key)
      const start =
        previous &&
        previous.version === rule.version &&
        now >= previous.last &&
        now - previous.last <= alertInterval * 2
          ? previous.start
          : now
      if (now - start < rule.holdMinutes * 60_000) {
        next.set(key, { start, last: now, version: rule.version })
        continue
      }
      const alertId = id()
      db.run(
        `INSERT INTO admin_alerts(id,kind,subject,opened,lastSeen,hits,value,samples,baseline,threshold)
        VALUES(?,?,?,?,?,1,?,?,?,?)`,
        alertId,
        kind,
        subject,
        now,
        now,
        value,
        samples,
        baseline,
        rule.threshold,
      )
      if (mail) enqueueOpened(db, alertId, now)
    }
    for (const row of active.values()) {
      if (!rules.some((rule) => rule.kind === row.kind && rule.enabled))
        resolveAlert(db, row, 'disabled', now)
      else if ((row.kind === 'upstream' || row.kind === 'latency') && !sources.has(row.subject))
        resolveAlert(db, row, 'removed', now)
      else if (row.kind === 'concurrency') resolveAlert(db, row, 'recovered', now)
      else if (!row.missing) db.run('UPDATE admin_alerts SET missing=1 WHERE id=?', row.id)
    }
    this.streaks = next
  }
}
