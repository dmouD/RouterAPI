import { z } from 'zod'
import {
  adminAlertsSchema,
  alertCondition,
  sameAlertSettings,
  alertKinds,
  alertLabels,
  alertMuteMinutes,
  alertRuleSchema,
  alertStates,
  type AlertState,
  type AlertRule,
} from '../src/lib/admin-alerts.ts'
import { adminPage, adminPageSize, adminUserId, recordAdminAction } from './admin-common.ts'
import { alertSources, loadRules, resolveAlert, type EventRow } from './alert-events.ts'
import { requireThat } from './config.ts'
import type { Resources } from './resources.ts'
import type { Store } from './store.ts'

const query = z.strictObject({
  page: adminPage,
  state: z.enum(['active', ...alertStates]).default('active'),
  kind: z.enum(alertKinds).optional(),
})
const actionFields = { id: adminUserId, version: z.int().positive(), confirm: z.literal(true) }
const changeInput = z.discriminatedUnion('action', [
  z.strictObject({ ...actionFields, action: z.literal('ack') }),
  z.strictObject({
    ...actionFields,
    action: z.literal('mute'),
    minutes: z.literal(alertMuteMinutes),
  }),
  z.strictObject({ ...actionFields, action: z.literal('unmute') }),
])
const statusSql = `CASE WHEN resolved IS NOT NULL THEN 'resolved' WHEN mutedUntil>? THEN 'muted'
 WHEN acknowledged IS NOT NULL THEN 'acknowledged' ELSE 'pending' END`

function subjectName(row: EventRow, sources: Map<string, string>) {
  switch (row.kind) {
    case 'latency':
    case 'upstream':
      return sources.get(row.subject) ?? '上游已停用或移除'
    case 'concurrency':
      return '渠道代号 ' + row.subject.slice(0, 8)
    case 'system':
      return row.subject === 'disk' ? '磁盘可用空间' : '数据库写入'
    case 'cache':
      return '网关请求'
    case 'plan':
      return 'ChatGPT 套餐'
    case 'isp':
      return '实例线路'
  }
}
export function alertSummary(db: Store, input: unknown) {
  z.strictObject({}).parse(input)
  return db.one<{ pending: number }>(
    `SELECT count(*) AS pending FROM admin_alerts WHERE resolved IS NULL AND acknowledged IS NULL
    AND (mutedUntil IS NULL OR mutedUntil<=?)`,
    Date.now(),
  )!
}

export function adminAlerts(resources: Resources, actor: string, input: unknown) {
  const { db, config, alerts } = resources
  const { page: requested, state, kind } = query.parse(input)
  const now = Date.now()
  const counts = { pending: 0, acknowledged: 0, muted: 0, resolved: 0 }
  const from = ' FROM admin_alerts WHERE 1=1' + (kind ? ' AND kind=?' : '')
  const args = kind ? [now, kind] : [now]
  for (const row of db.all<{ state: AlertState; total: number }>(
    `SELECT ${statusSql} AS state,count(*) AS total ${from} GROUP BY state`,
    ...args,
  ))
    counts[row.state] = row.total
  const total =
    state === 'active' ? counts.pending + counts.acknowledged + counts.muted : counts[state]
  const page = Math.min(requested, Math.max(1, Math.ceil(total / adminPageSize)))
  const rows = db.all<EventRow & { state: AlertState }>(
    `SELECT * FROM (SELECT *,${statusSql} AS state ${from})
    WHERE ${state === 'active' ? 'resolved IS NULL' : 'state=?'}
    ORDER BY (state='pending') DESC,coalesce(resolved,opened) DESC,id DESC LIMIT ? OFFSET ?`,
    ...args,
    ...(state === 'active' ? [] : [state]),
    adminPageSize,
    (page - 1) * adminPageSize,
  )
  const sources = alertSources(config, db)
  const email = db.one<{ pending: number; failed: number; sent: number | null }>(
    `
    SELECT count(*) FILTER(WHERE status IN ('pending','sending')) AS pending,
      count(*) FILTER(WHERE status='failed') AS failed,max(sent) AS sent
    FROM alert_deliveries WHERE userId=?`,
    actor,
  )
  return adminAlertsSchema.parse({
    now,
    checked: alerts.checked,
    degraded: alerts.degraded,
    rules: loadRules(db),
    counts,
    total,
    page,
    pageSize: adminPageSize,
    email: {
      ...email,
      enabled: alerts.mailer.enabled,
      subscribed: !!db.one('SELECT 1 FROM alert_subscriptions WHERE userId=?', actor),
    },
    items: rows.map((row) => ({
      ...row,
      subject: subjectName(row, sources),
      storage: row.kind === 'system' ? row.subject : null,
      missing: !!row.missing,
      upstreamId:
        (row.kind === 'upstream' || row.kind === 'latency') && sources.has(row.subject)
          ? row.subject
          : null,
    })),
  })
}

function describe(rule: AlertRule) {
  return (
    (rule.enabled ? '已开启' : '已停用') +
    ' · ' +
    alertCondition(rule) +
    ' · 邮件冷却 ' +
    rule.cooldownMinutes +
    ' 分钟'
  )
}
export function saveAlertRule(db: Store, actor: string, input: unknown) {
  const { rule } = z.strictObject({ rule: z.unknown(), confirm: z.literal(true) }).parse(input)
  const parsed = alertRuleSchema.safeParse(rule)
  requireThat(parsed.success, 400, '告警参数超出允许范围，请检查规则')
  const next = { ...parsed.data, version: parsed.data.version + 1 }
  return db.atomic(() => {
    const previous = loadRules(db).find((row) => row.kind === next.kind)!
    requireThat(previous.version === parsed.data.version, 409, '规则已变更，请刷新后重新确认')
    requireThat(!sameAlertSettings(next, previous), 409, '告警规则没有变化')
    db.run(
      `INSERT INTO alert_rules(kind,settings) VALUES(?,?) ON CONFLICT(kind) DO UPDATE SET settings=excluded.settings`,
      next.kind,
      JSON.stringify(next),
    )
    if (!next.enabled) {
      const now = Date.now()
      for (const row of db.all<EventRow>(
        'SELECT * FROM admin_alerts WHERE kind=? AND resolved IS NULL',
        next.kind,
      ))
        resolveAlert(db, row, 'disabled', now)
    }
    recordAdminAction(
      db,
      actor,
      'alert-rule',
      null,
      alertLabels[next.kind] + '\n' + describe(previous) + ' → ' + describe(next),
    )
    return { ok: true }
  })
}
export function changeAlert(db: Store, actor: string, input: unknown) {
  const data = changeInput.parse(input)
  return db.atomic(() => {
    const now = Date.now()
    const row = db.one<EventRow>('SELECT * FROM admin_alerts WHERE id=?', data.id)
    requireThat(row, 404, '未找到此告警')
    requireThat(
      row.version === data.version && row.resolved === null,
      409,
      '告警状态已变更，请刷新后重试',
    )
    const muted = row.mutedUntil !== null && row.mutedUntil > now
    let label: string
    if (data.action === 'ack') {
      requireThat(!muted && row.acknowledged === null, 409, '只能确认待处理的告警')
      label = '确认'
      db.run('UPDATE admin_alerts SET acknowledged=?,version=version+1 WHERE id=?', now, row.id)
      db.run(
        "UPDATE alert_deliveries SET status='skipped' WHERE alertId=? AND status='pending'",
        row.id,
      )
    } else {
      requireThat(muted === (data.action === 'unmute'), 409, '静默状态已变化，请刷新后重试')
      const minutes = data.action === 'mute' ? data.minutes : 0
      label = minutes ? '静默 ' + minutes + ' 分钟' : '解除静默'
      db.run(
        'UPDATE admin_alerts SET mutedUntil=?,version=version+1 WHERE id=?',
        minutes ? now + minutes * 60_000 : null,
        row.id,
      )
    }
    recordAdminAction(
      db,
      actor,
      'alert-action',
      null,
      label + ' · ' + alertLabels[row.kind] + ' · ' + row.id.slice(0, 8),
    )
    return { ok: true }
  })
}
export function changeAlertEmail(resources: Resources, actor: string, input: unknown) {
  const { enabled } = z
    .strictObject({ enabled: z.boolean(), confirm: z.literal(true) })
    .parse(input)
  const { db, alerts } = resources
  requireThat(!enabled || alerts.mailer.enabled, 409, '当前实例未启用 SMTP 邮件服务')
  return db.atomic(() => {
    const changed = enabled
      ? db.run('INSERT OR IGNORE INTO alert_subscriptions(userId) VALUES(?)', actor)
      : db.run('DELETE FROM alert_subscriptions WHERE userId=?', actor)
    requireThat(changed, 409, '邮件订阅已变化，请刷新后确认')
    recordAdminAction(
      db,
      actor,
      'alert-email',
      null,
      enabled ? '订阅本人告警邮件' : '取消本人告警邮件',
    )
    return { ok: true }
  })
}
