import { alertLabels, type AlertKind, type AlertRule } from '../src/lib/admin-alerts.ts'
import { canAdmin } from '../src/lib/admin-permissions.ts'
import { adminAccess } from './admin-permissions.ts'
import type { MailSender } from './mail.ts'
import type { Store } from './store.ts'

export function cleanSubscribers(db: Store) {
  for (const { userId } of db.all<{ userId: string }>('SELECT userId FROM alert_subscriptions')) {
    if (!canAdmin(adminAccess(db, userId), 'alerts'))
      db.run('DELETE FROM alert_subscriptions WHERE userId=?', userId)
  }
}

// 只给触发时已订阅的用户入队。恢复、撤权或退订时可以取消尚未发送的通知。
export function enqueueOpened(db: Store, id: string, now: number) {
  db.run(
    `INSERT INTO alert_deliveries(alertId,userId,phase,status,nextAt)
    SELECT ?,userId,'opened','pending',? FROM alert_subscriptions`,
    id,
    now,
  )
}
export function enqueueResolved(db: Store, id: string, notify: boolean, now: number) {
  db.run("UPDATE alert_deliveries SET status='skipped' WHERE alertId=? AND status='pending'", id)
  if (notify)
    db.run(
      `INSERT INTO alert_deliveries(alertId,userId,phase,status,nextAt)
    SELECT alertId,userId,'resolved','pending',? FROM alert_deliveries
    WHERE alertId=? AND phase='opened' AND status='sent'`,
      now,
      id,
    )
}

type Delivery = { alertId: string; userId: string; phase: 'opened' | 'resolved' }
type Recipient = {
  email: string
  kind: AlertKind
  subject: string
  opened: number
  resolved: number | null
  mutedUntil: number | null
  acknowledged: number | null
}

// 每批只处理少数收件人，发送前重新核对权限、订阅和状态。SMTP 结果不明时不自动重发。
export async function deliverAlerts(
  db: Store,
  mailer: MailSender,
  rules: AlertRule[],
  now: number,
  closing: () => boolean,
) {
  if (!mailer.enabled) return
  const due = db.all<Delivery>(
    `SELECT d.alertId,d.userId,d.phase FROM alert_deliveries d JOIN admin_alerts a ON a.id=d.alertId
    WHERE d.status='pending' AND d.nextAt<=? AND (a.mutedUntil IS NULL OR a.mutedUntil<=?) ORDER BY d.nextAt,d.rowid LIMIT 12`,
    now,
    now,
  )
  for (const { alertId, userId, phase } of due) {
    if (closing()) return
    const keys = [alertId, userId, phase]
    const recipient = db.one<Recipient>(
      `
      SELECT u.email,a.kind,a.subject,a.opened,a.resolved,a.mutedUntil,a.acknowledged
      FROM alert_deliveries d JOIN admin_alerts a ON a.id=d.alertId JOIN users u ON u.id=d.userId
      WHERE d.alertId=? AND d.userId=? AND d.phase=? AND d.status='pending'`,
      ...keys,
    )
    if (!recipient) continue
    if (!canAdmin(adminAccess(db, userId), 'alerts')) {
      db.run('DELETE FROM alert_subscriptions WHERE userId=?', userId)
      continue
    }
    const recovery = phase === 'resolved'
    const { kind, subject, opened, resolved, mutedUntil, acknowledged } = recipient
    const where = ' WHERE alertId=? AND userId=? AND phase=?'
    if (!recovery && (resolved !== null || acknowledged !== null)) {
      db.run("UPDATE alert_deliveries SET status='skipped'" + where, ...keys)
      continue
    }
    if (mutedUntil && mutedUntil > now) continue
    if (!recovery) {
      // 在实际投递前核对最近的成功时间，覆盖上封仍在发送时发生的恢复与再次告警。
      const last = db.one<{ sent: number }>(
        `SELECT d.sent FROM alert_deliveries d JOIN admin_alerts a ON a.id=d.alertId
        WHERE d.userId=? AND d.phase='opened' AND d.status='sent' AND a.kind=? AND a.subject=?
        ORDER BY d.sent DESC LIMIT 1`,
        userId,
        kind,
        subject,
      )
      const rule = rules.find((rule) => rule.kind === kind)!
      if (last && last.sent + rule.cooldownMinutes * 60_000 > now) {
        db.run(
          'UPDATE alert_deliveries SET nextAt=?' + where,
          last.sent + rule.cooldownMinutes * 60_000,
          ...keys,
        )
        continue
      }
    }
    if (
      !db.run(
        "UPDATE alert_deliveries SET status='sending'" + where + " AND status='pending'",
        ...keys,
      )
    )
      continue
    const state = recovery ? '已恢复' : '待处理'
    const event =
      kind === 'system'
        ? subject === 'writes'
          ? '数据库写入异常'
          : '磁盘可用空间不足'
        : alertLabels[kind]
    const when = new Date(resolved ?? opened).toISOString()
    try {
      await mailer.send({
        to: recipient.email,
        subject: `[RouterAPI] ${state} · ${event}`,
        text: `RouterAPI 站内告警（${alertId.slice(0, 8)}）\n${event} · ${state}\n${when}\n\n请登录实例，在管理后台的「异常告警」中查看详情或取消邮件订阅。`,
      })
    } catch {
      db.run("UPDATE alert_deliveries SET status='failed'" + where, ...keys)
      continue
    }
    db.atomic(() => {
      const sent = Date.now()
      if (
        !db.run("UPDATE alert_deliveries SET status='sent',sent=?" + where, sent, ...keys) ||
        recovery
      )
        return
      // 首封邮件仍在 SMTP 传输时可能已恢复。只向成功收取首封的订阅者补入对应的恢复通知。
      db.run(
        `INSERT OR IGNORE INTO alert_deliveries(alertId,userId,phase,status,nextAt)
        SELECT id,?,'resolved','pending',? FROM admin_alerts WHERE id=? AND resolution='recovered'
        AND (mutedUntil IS NULL OR mutedUntil<=resolved)`,
        userId,
        sent,
        alertId,
      )
    })
  }
}
