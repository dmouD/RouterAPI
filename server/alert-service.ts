import { statfs } from 'node:fs/promises'
import { alertHistoryDays, alertInterval } from '../src/lib/admin-alerts.ts'
import type { AdminMonitor } from './admin-monitor.ts'
import { AlertEvents, alertSources, loadRules } from './alert-events.ts'
import { cleanSubscribers, deliverAlerts } from './alert-mail.ts'
import type { Signal } from './alert-samples.ts'
import type { ChannelTraffic } from './channel-routing.ts'
import { hour, type Config } from './config.ts'
import type { MailSender } from './mail.ts'
import { digest, type Store } from './store.ts'

function concurrency(db: Store, traffic: ChannelTraffic) {
  const signals: Signal[] = []
  for (const { owner, channelId, count } of traffic.channelLoads()) {
    const row = db.one<{ maxConcurrency: number }>(
      'SELECT maxConcurrency FROM channels WHERE owner=? AND id=? AND enabled=1',
      owner,
      channelId,
    )
    if (!row?.maxConcurrency) continue
    // 默认渠道编号可跨用户重复。只保存每个渠道的匿名代号，不暴露租户、名称或标识。
    signals.push({
      kind: 'concurrency',
      subject: digest(owner + ':' + channelId).slice(0, 16),
      value: (100 * count) / row.maxConcurrency,
      samples: count,
      baseline: row.maxConcurrency,
    })
  }
  return signals
}

export class AlertService {
  private events = new AlertEvents()
  private running?: Promise<void>
  private sending?: Promise<void>
  private closed = false
  private failed = false
  checked: number | null = null
  readonly mailer: MailSender
  private db: Store
  private monitor: AdminMonitor
  private config: Config
  private traffic: ChannelTraffic
  constructor(
    db: Store,
    config: Config,
    traffic: ChannelTraffic,
    monitor: AdminMonitor,
    mailer: MailSender,
  ) {
    this.db = db
    this.config = config
    this.traffic = traffic
    this.monitor = monitor
    this.mailer = mailer
    db.run("UPDATE alert_deliveries SET status='failed' WHERE status='sending'")
  }

  get degraded() {
    return this.failed || (this.checked !== null && Date.now() - this.checked > alertInterval * 3)
  }

  tick(now: number) {
    if (this.closed) return
    if (!this.running) {
      this.running = this.evaluate(now)
        .catch(() => {
          // 不泄漏错误正文。即使数据库完全无法写入，管理页也能提示采集异常。
          this.failed = true
        })
        .finally(() => {
          this.running = undefined
        })
    }
    return this.running.then(() => this.sending)
  }

  async close() {
    this.closed = true
    await this.running
    await this.sending
  }

  private async evaluate(now: number) {
    const db = this.db
    const rules = loadRules(db)
    const system = rules.find((rule) => rule.kind === 'system' && rule.enabled)
    const signals = rules.some((rule) => rule.kind === 'concurrency' && rule.enabled)
      ? concurrency(db, this.traffic)
      : []
    const needsWorker = rules.some(
      (rule) => rule.enabled && rule.kind !== 'system' && rule.kind !== 'concurrency',
    )
    const [history, disk] = await Promise.allSettled([
      needsWorker ? this.monitor.readAlerts(rules, now) : Promise.resolve([]),
      system ? statfs(this.config.directory) : Promise.resolve(null),
    ])
    if (this.closed) return
    // 统计期间管理员可能改了规则，旧版本的结果不能覆盖新配置。
    if (loadRules(db).some((r, i) => r.version !== rules[i].version)) return
    if (history.status === 'fulfilled') signals.push(...history.value)
    if (system) {
      const stat = disk.status === 'fulfilled' ? disk.value : null
      const free =
        stat && stat.bsize > 0 && stat.blocks > 0
          ? Math.max(0, (stat.bavail * stat.bsize) / 1048576)
          : null
      const fault = db.lastWriteFailure
      signals.push(
        { kind: 'system', subject: 'disk', value: free, samples: 1, baseline: null },
        {
          kind: 'system',
          subject: 'writes',
          value:
            fault !== undefined && fault <= now && now - fault < system.windowMinutes * 60_000
              ? 1
              : 0,
          samples: 1,
          baseline: null,
        },
      )
    }
    db.atomic(() => {
      cleanSubscribers(db)
      this.events.observe(
        db,
        rules,
        alertSources(this.config, db),
        signals,
        now,
        this.mailer.enabled,
      )
      db.run('DELETE FROM admin_alerts WHERE resolved<?', now - alertHistoryDays * 24 * hour)
    })
    this.checked = now
    this.failed = history.status === 'rejected' || disk.status === 'rejected'
    // SMTP 可能耗时超过一个采样周期。后续采样继续执行，投递批次始终串行。
    if (!this.sending)
      this.sending = deliverAlerts(db, this.mailer, rules, now, () => this.closed)
        .catch(() => {
          this.failed = true
        })
        .finally(() => {
          this.sending = undefined
        })
  }
}
