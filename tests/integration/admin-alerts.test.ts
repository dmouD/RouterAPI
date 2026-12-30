import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { client } from './client'
import { fixture } from './fixture'
import { Store, id } from '../../server/store'
import { AdminMonitor } from '../../server/admin-monitor'
import { AlertService } from '../../server/alert-service'
import { ChannelTraffic } from '../../server/channel-routing'
import type { MailMessage } from '../../server/mail'
import {
  adminAlertsSchema,
  defaultAlertRule,
  alertKinds,
  type AlertKind,
  type AlertRule,
  type AlertItem,
} from '../../src/lib/admin-alerts'

let app: Awaited<ReturnType<typeof fixture>>
let db: Store
let admin: ReturnType<typeof client>
let actor: string
let now: number
const minute = 60_000
const account = { email: 'alerts-owner@example.org', password: id() }
const send = vi.fn(async (_message: MailMessage) => {})
const mailer = { enabled: true, send }
const list = '/api/admin/alerts'
const summary = '/api/admin/alert-summary'
const save = '/api/admin/alert-rule'
const email = '/api/admin/alert-email'
const action = '/api/admin/alert-action'

beforeEach(async () => {
  mailer.enabled = true
  send.mockReset()
  app = await fixture(0, { mailer, secondUpstream: true })
  db = new Store(app.config)
  admin = client(app.base)
  await admin.call('/api/register', account)
  actor = (await admin.state()).user.id
  now = Date.now()
  vi.spyOn(Date, 'now').mockImplementation(() => now)
}, 20_000)
afterEach(async () => {
  vi.restoreAllMocks()
  db?.close()
  await app?.close()
})

const read = async (body: object = {}) => adminAlertsSchema.parse(await admin.call(list, body))
async function rule(kind: AlertKind, patch: Partial<AlertRule>) {
  const current = (await read()).rules.find((r) => r.kind === kind)!
  const next = { ...current, ...patch }
  await admin.call(save, { confirm: true, rule: next })
  return next
}
const change = (item: AlertItem, action: string, minutes?: number) => ({
  id: item.id,
  version: item.version,
  action,
  minutes,
  confirm: true,
})
function sample({
  time = now,
  reason = 'ok',
  subject = 'default',
  prefix = '00000001',
  source = 'gateway',
  health = 1,
  ttft = 100,
  input = 100,
  cached = 75,
} = {}) {
  const requestId = id()
  const fields = [
    time,
    ttft,
    reason === 'ok' ? 200 : 503,
    reason,
    input,
    cached < 0 ? 0 : cached,
    cached < 0 ? 0 : input,
  ]
  db.run(
    `INSERT INTO gateway_requests(id,endpoint,source,owner,scope,upstreamId,model,duration,stream,metered,time,ttft,status,reason,input,cached,cacheInput)
  VALUES(?,'/v1/responses',?,?,?,?,'test-model',500,1,1,?,?,?,?,?,?,?)`,
    requestId,
    source,
    actor,
    subject === 'chatgpt' ? 'chatgpt' : 'api',
    subject,
    ...fields,
  )
  db.run(
    `INSERT INTO gateway_attempts(requestId,seq,accountPrefix,upstreamId,model,duration,stream,metered,health,time,ttft,status,reason,input,cached,cacheInput)
  VALUES(?,1,?,?,'test-model',500,1,1,?,?,?,?,?,?,?,?)`,
    requestId,
    prefix,
    subject,
    health,
    ...fields,
  )
  return requestId
}
function clear() {
  db.run('DELETE FROM gateway_requests')
}

it('默认规则和严格输入，失败率按有效尝试判断，合并、静默、确认和恢复均保留到重启后', async () => {
  const first = await read()
  expect(first.rules).toEqual(alertKinds.map(defaultAlertRule))
  expect(first.email).toMatchObject({ enabled: true, subscribed: false })
  await admin.call(list, { owner: actor }, 400)
  await admin.call(summary, { kind: 'plan' }, 400)
  const base = defaultAlertRule('upstream')
  await admin.call(save, { rule: base }, 400)
  for (const patch of [
    { threshold: 100 },
    { samples: 0 },
    { windowMinutes: 61 },
    { holdMinutes: 1 },
    { cooldownMinutes: 0 },
    { evil: 'extra' },
  ]) {
    await admin.call(save, { rule: { ...base, ...patch }, confirm: true }, 400)
  }
  const stale = await rule('upstream', { samples: 5 })
  await admin.call(save, { rule: stale, confirm: true }, 409)
  sample({ reason: 'upstream_error' })
  for (let i = 0; i < 4; i++) sample()
  sample({ reason: 'upstream_error', health: 0 })
  sample({ reason: 'upstream_error', source: 'benchmark' })
  sample({ reason: 'upstream_error', subject: 'new-api' })
  await app.tick()
  expect((await read()).total).toBe(0)
  sample({ reason: 'upstream_error' })
  now += 30000
  await app.tick()
  const [opened] = (await read()).items
  expect(opened).toMatchObject({
    kind: 'upstream',
    upstreamId: 'default',
    samples: 6,
    hits: 1,
    state: 'pending',
    threshold: 20,
  })
  expect(opened.value).toBeCloseTo(100 / 3)
  expect(await admin.call(summary, {})).toEqual({ pending: 1 })
  await admin.call(action, change(opened, 'mute', 999), 400)
  await admin.call(action, change(opened, 'mute', 15))
  await admin.call(action, change(opened, 'ack'), 409)
  expect(await admin.call(summary, {})).toEqual({ pending: 0 })
  await app.restart()
  now += 30000
  await app.tick()
  const [muted] = (await read({ state: 'muted' })).items
  expect(muted).toMatchObject({ id: opened.id, hits: 2, mutedUntil: opened.opened + 15 * minute })
  await admin.call(action, change(muted, 'unmute'))
  const [pending] = (await read({ state: 'pending' })).items
  await admin.call(action, change(pending, 'ack'))
  expect(await admin.call(summary, {})).toEqual({ pending: 0 })
  now += 6 * minute
  await app.tick()
  const [staleItem] = (await read({ state: 'acknowledged' })).items
  expect(staleItem).toMatchObject({ missing: true, hits: 2 })
  for (let i = 0; i < 5; i++) sample()
  await app.tick()
  expect((await read()).total).toBe(0)
  expect((await read({ state: 'resolved' })).items).toMatchObject([
    { id: opened.id, resolution: 'recovered', missing: false },
  ])
  await admin.call(action, change(staleItem, 'mute', 60), 409)
  expect(send).not.toHaveBeenCalled()
  expect(app.targets).toHaveLength(0)
  expect((await admin.call('/api/admin/audit', { action: 'alert-action' })).total).toBe(3)
  db.run('UPDATE admin_alerts SET resolved=?', now - 31 * 24 * 60 * minute)
  await app.tick()
  expect((await read({ state: 'resolved' })).total).toBe(0)
}, 20000)

it('订阅仅限本人，合并和重启不重复发信，恢复仅通知原收件人，冷却内的短暂抖动不发信', async () => {
  await admin.call(email, { enabled: true, confirm: true, to: 'other@example.org' }, 400)
  await admin.call(email, { enabled: true }, 400)
  await admin.call(email, { enabled: true, confirm: true })
  await rule('upstream', { samples: 1, cooldownMinutes: 3 })
  sample({ reason: 'upstream_error' })
  await Promise.all([app.tick(), app.tick()])
  expect(send).toHaveBeenCalledTimes(1)
  expect(send.mock.calls[0][0]).toMatchObject({
    to: account.email,
    subject: expect.stringContaining('待处理'),
  })
  const text = send.mock.calls[0][0].text
  for (const field of [actor, '@', 'default', 'test-model', '00000001', 'upstream.test', 'https:'])
    expect(text).not.toContain(field)
  await app.restart()
  now += 30000
  await app.tick()
  expect(send).toHaveBeenCalledTimes(1)
  clear()
  sample()
  now += 30000
  await app.tick()
  expect(send).toHaveBeenCalledTimes(2)
  expect(send.mock.calls[1][0].subject).toContain('已恢复')
  clear()
  sample({ reason: 'upstream_error' })
  now += 30000
  await app.tick()
  expect((await read()).email.pending).toBe(1)
  clear()
  sample()
  now += 30000
  await app.tick()
  expect(send).toHaveBeenCalledTimes(2)
  expect((await read()).email.pending).toBe(0)
  clear()
  sample({ reason: 'upstream_error' })
  now += 30000
  await app.tick()
  expect((await read()).email.pending).toBe(1)
  await app.restart()
  now += 30000
  await app.tick()
  expect(send).toHaveBeenCalledTimes(3)
  await admin.call(email, { enabled: false, confirm: true })
  clear()
  sample()
  now += 30000
  await app.tick()
  expect(send).toHaveBeenCalledTimes(3)
  expect((await read()).email).toMatchObject({ subscribed: false, pending: 0, sent: null })
  expect((await admin.call('/api/admin/audit', { action: 'alert-email' })).total).toBe(2)
  expect(app.targets).toEqual([])
}, 20000)

it('临时静默到期自动回到待处理，停用规则关闭事件，SMTP 不可用和发送失败不泄露详情', async () => {
  mailer.enabled = false
  await admin.call(email, { enabled: true, confirm: true }, 409)
  mailer.enabled = true
  await admin.call(email, { enabled: true, confirm: true })
  await rule('plan', { threshold: 1 })
  send.mockRejectedValueOnce(Error('private-provider-error'))
  sample({ subject: 'chatgpt', reason: 'plan_limit', health: 0 })
  await app.tick()
  const data = await read()
  expect(data.email.failed).toBe(1)
  expect(data.degraded).toBe(false)
  expect(JSON.stringify(data)).not.toContain('private-provider-error')
  await admin.call(action, change(data.items[0], 'mute', 15))
  now += 15 * minute
  sample({ subject: 'chatgpt', reason: 'plan_limit', health: 0 })
  await app.tick()
  expect(await admin.call(summary, {})).toEqual({ pending: 1 })
  await rule('plan', { enabled: false })
  expect((await read()).items).toEqual([])
  expect((await read({ state: 'resolved' })).items[0].resolution).toBe('disabled')
  await app.tick()
  expect(send).toHaveBeenCalledTimes(1)
  expect((await read()).total).toBe(0)
}, 15000)

it('缓存下降按有明细的 Token 加权，两个窗口都须满足报告数，套餐只统计明确拒绝且按账号去重', async () => {
  await rule('cache', { samples: 2 })
  const older = now - 10 * minute
  sample({ time: older, input: 100, cached: 100 })
  sample({ time: older, input: 100, cached: 60 })
  sample({ input: 100, cached: 0 })
  sample({ input: 900, cached: -1 })
  sample({ input: 200, cached: 0, source: 'benchmark' })
  sample({ subject: 'chatgpt', reason: 'plan_limit', health: 0, input: 0, cached: 0 })
  sample({ subject: 'chatgpt', reason: 'plan_limit', health: 0, input: 0, cached: 0 })
  sample({
    subject: 'chatgpt',
    prefix: '00000002',
    reason: 'upstream_limit',
    health: 0,
    input: 0,
    cached: 0,
  })
  sample({
    subject: 'chatgpt',
    prefix: '00000003',
    source: 'benchmark',
    reason: 'plan_limit',
    health: 0,
  })
  await app.tick()
  expect((await read()).total).toBe(0)
  sample({ input: 300, cached: 200 })
  sample({
    subject: 'chatgpt',
    prefix: '00000002',
    reason: 'plan_limit',
    health: 0,
    input: 0,
    cached: 0,
  })
  now += 30000
  await app.tick()
  expect((await read({ kind: 'plan' })).items).toMatchObject([{ value: 2 }])
  expect((await read({ kind: 'cache' })).items).toMatchObject([
    { value: 30, samples: 2, baseline: 80 },
  ])
  expect(await admin.call('/api/admin/cache', { scope: 'api' })).toMatchObject({
    totals: {
      requests: 5,
      cached: 360,
      cacheInput: 600,
      input: 1500,
      tracked: 0,
      inputs: 5,
      reported: 4,
    },
  })
  now += 6 * minute
  await app.tick()
  expect((await read({ kind: 'plan', state: 'resolved' })).total).toBe(1)
  expect((await read({ kind: 'cache' })).items[0].missing).toBe(true)
  sample({ cached: 100 })
  sample({ cached: 100 })
  await app.tick()
  expect((await read({ kind: 'cache', state: 'resolved' })).total).toBe(1)
}, 15000)

it('P95 取最近秩，持续窗口在样本中断、重启与规则修改时重新计时', async () => {
  await rule('latency', { holdMinutes: 1 })
  sample({ ttft: 20000 })
  for (let i = 0; i < 19; i++) sample({ ttft: 10000 })
  await app.tick()
  now += minute
  await app.tick()
  expect((await read()).total).toBe(0)
  sample({ ttft: 12000 })
  now += 30000
  await app.tick()
  now += 2 * minute
  await app.tick()
  expect((await read()).total).toBe(0)
  now += 30000
  await app.tick()
  await app.restart()
  now += 30000
  await app.tick()
  expect((await read()).total).toBe(0)
  await rule('latency', { threshold: 11 })
  now += 30000
  await app.tick()
  now += 30000
  await app.tick()
  expect((await read()).total).toBe(0)
  // 所有原始样本已离开 5 分钟窗口，补入持续超限的有效流式样本。
  for (let i = 0; i < 20; i++) sample({ ttft: 12000 })
  for (let i = 0; i < 3; i++) {
    now += 30000
    await app.tick()
  }
  expect((await read({ kind: 'latency' })).items).toMatchObject([{ value: 12, threshold: 11 }])
  clear()
  for (let i = 0; i < 10; i++) sample({ ttft: 600 })
  now += 30000
  await app.tick()
  expect((await read({ state: 'resolved' })).items[0].kind).toBe('latency')
}, 20000)

it('隔离管理员权限，撤权和到期移除本人订阅，查询期间撤销缓存权限立即生效', async () => {
  mailer.enabled = false
  const guest = client(app.base)
  const login = { email: 'delegate@example.org', password: id() }
  await guest.call('/api/register', { ...login, invite: (await admin.state()).invite })
  const userId = (await guest.state()).user.id
  mailer.enabled = true
  const proof = { userId, password: account.password, reason: '检查告警' }
  const grant = async (version: number, permission: string, expires: number | null = null) => {
    await admin.call('/api/admin/save-administrator', {
      ...proof,
      version,
      permissions: [permission],
      expires,
    })
    await guest.call('/api/login', login)
  }
  await guest.call(list, {}, 403)
  await grant(0, 'alerts')
  await guest.call(email, { enabled: true, confirm: true })
  for (const name of ['users', 'audit', 'diagnostics', 'cache', 'monitor'])
    await guest.call('/api/admin/' + name, {}, 403)
  await grant(1, 'cache')
  for (const path of [list, summary, action, email, save]) await guest.call(path, {}, 403)
  await guest.call('/api/admin/cache', {})
  await guest.call('/api/admin/cache', { userId }, 400)
  await guest.call('/api/admin/cache', { range: '30d' }, 400)
  await guest.call('/api/admin/cache', { scope: 'private' }, 400)
  const original = AdminMonitor.prototype.readCache
  vi.spyOn(AdminMonitor.prototype, 'readCache').mockImplementationOnce(async function (
    this: AdminMonitor,
    ...args
  ) {
    const result = await original.apply(this, args)
    await admin.call('/api/admin/revoke-administrator', { ...proof, version: 2 })
    return result
  })
  await guest.call('/api/admin/cache', {}, 403)
  await grant(3, 'alerts', now + minute)
  expect((await guest.call(list, {})).email.subscribed).toBe(false)
  await guest.call(email, { enabled: true, confirm: true })
  await rule('plan', { threshold: 1 })
  now += minute
  sample({ subject: 'chatgpt', reason: 'plan_limit' })
  await app.tick()
  expect(send).not.toHaveBeenCalled()
  expect(db.all('SELECT * FROM alert_subscriptions')).toEqual([])
  await guest.call(summary, {}, 401)
  await guest.call('/api/login', login)
  await guest.call(summary, {}, 403)
}, 30000)

it('读库故障不会误报恢复，重新采样会丢弃正在修改的旧版规则', async () => {
  await rule('upstream', { samples: 1 })
  sample({ reason: 'upstream_error' })
  const original = AdminMonitor.prototype.readAlerts
  vi.spyOn(AdminMonitor.prototype, 'readAlerts').mockImplementationOnce(async function (
    this: AdminMonitor,
    ...args
  ) {
    const result = await original.apply(this, args)
    await rule('upstream', { threshold: 21 })
    return result
  })
  await app.tick()
  expect((await read()).total).toBe(0)
  await app.tick()
  expect((await read()).total).toBe(1)
  vi.spyOn(AdminMonitor.prototype, 'readAlerts').mockRejectedValueOnce(new Error('do-not-report'))
  clear()
  sample()
  now += 30000
  await app.tick()
  const issue = await read()
  expect(issue.degraded).toBe(true)
  expect(issue.items[0].missing).toBe(true)
  expect(JSON.stringify(issue)).not.toContain('do-not-report')
  await app.tick()
  expect((await read()).degraded).toBe(false)
  expect((await read({ state: 'resolved' })).total).toBe(1)
}, 15000)

it('ISP 按线路分别观察连续失败并聚合，不展示线路身份，恢复或静默时不滥发邮件', async () => {
  await admin.call(email, { enabled: true, confirm: true })
  for (let i = 0; i < 3; i++) {
    db.run(
      `INSERT INTO lines(id,owner,name,host,port,note,sealed,exitIp,checkedAt,latency,healthy,priority,intervalMinutes,failures)
      VALUES(?,?,?,'proxy.test',9999,'','','192.0.2.1',?,2,?,0,0,?)`,
      id(),
      actor,
      'private-route-' + i,
      now,
      i === 2 ? 1 : 0,
      i === 1 ? 2 : 3,
    )
  }
  await app.tick()
  expect((await read({ kind: 'isp' })).total).toBe(0)
  db.run("UPDATE lines SET failures=3 WHERE name='private-route-1'")
  now += 30000
  await app.tick()
  const data = await read({ kind: 'isp' })
  expect(data.items).toMatchObject([{ samples: 2, value: 2 }])
  for (const field of ['private-route', 'proxy.test', '192.0.2.1', actor]) {
    expect(JSON.stringify(data)).not.toContain(field)
    expect(send.mock.calls[0][0].text).not.toContain(field)
  }
  await admin.call(action, change(data.items[0], 'mute', 15))
  db.run("UPDATE lines SET failures=0,healthy=1 WHERE name='private-route-1'")
  now += 30000
  await app.tick()
  expect((await read({ kind: 'isp', state: 'resolved' })).items[0].resolution).toBe('recovered')
  expect(send).toHaveBeenCalledTimes(1)
  expect(app.targets).toEqual([])
}, 15000)

it('SMTP 发送较慢时仍按时采样，发送途中恢复再触发只补一次恢复通知并遵守冷却', async () => {
  await admin.call(email, { enabled: true, confirm: true })
  await rule('upstream', { samples: 1, cooldownMinutes: 2 })
  let release = () => {}
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  send.mockImplementationOnce(() => pending)
  sample({ reason: 'upstream_error' })
  const first = app.tick()
  let second, third
  try {
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1), { timeout: 5000 })
    now += 30000
    clear()
    sample()
    second = app.tick()
    await vi.waitFor(async () => expect((await read({ state: 'resolved' })).total).toBe(1), {
      timeout: 5000,
    })
    now += 30000
    clear()
    sample({ reason: 'upstream_error' })
    third = app.tick()
    await vi.waitFor(async () => expect((await read({ state: 'pending' })).total).toBe(1), {
      timeout: 5000,
    })
  } finally {
    release()
    await Promise.all([first, second, third])
  }
  expect((await read()).email.pending).toBe(2)
  now += 30000
  await app.tick()
  await app.tick()
  expect(send.mock.calls.map(([message]) => message.subject)).toEqual([
    expect.stringContaining('待处理'),
    expect.stringContaining('已恢复'),
  ])
  expect((await read()).email.pending).toBe(1)
  now += 90000
  await app.tick()
  expect(send).toHaveBeenCalledTimes(3)
  expect((await read()).email.pending).toBe(0)
}, 18000)

it('SQLite 暂时只读时标记采集失败，恢复写入后留存故障并按时间窗口恢复', async () => {
  const monitor = new AdminMonitor(db, app.config)
  const service = new AlertService(db, app.config, new ChannelTraffic(), monitor, mailer)
  try {
    db.run('PRAGMA query_only=ON')
    expect(() => db.run('DELETE FROM alert_rules')).toThrow()
    expect(db.lastWriteFailure).toBe(now)
    await service.tick(now)
    expect(service.degraded).toBe(true)
    db.run('PRAGMA query_only=OFF')
    await service.tick(now)
    expect(service.degraded).toBe(false)
    expect((await read({ kind: 'system' })).items).toContainEqual(
      expect.objectContaining({ storage: 'writes', state: 'pending' }),
    )
    now += 5 * minute
    await service.tick(now)
    expect((await read({ kind: 'system', state: 'resolved' })).items).toContainEqual(
      expect.objectContaining({ storage: 'writes', resolution: 'recovered' }),
    )
  } finally {
    await service.close()
    await monitor.close()
  }
}, 15000)
