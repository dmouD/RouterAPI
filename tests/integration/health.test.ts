import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { client, provision } from './client'
import { fixture } from './fixture'

let app: Awaited<ReturnType<typeof fixture>>
let member: Awaited<ReturnType<typeof provision>>
beforeEach(async () => {
  app = await fixture()
  member = await provision(app)
})
afterEach(async () => {
  await app.close()
})

const line = async () => (await member.state()).lines[0]
const interval = (minutes: number, status = 200) =>
  member.call('/api/lines/interval', { id: member.lineId, minutes }, status)
const manual = (status = 200) => member.call('/api/lines/recheck', { id: member.lineId }, status)
function change(sql = 'UPDATE lines SET checkedAt=0') {
  const db = new DatabaseSync(join(app.dir, 'workspace.db'))
  try {
    db.exec(sql)
  } finally {
    db.close()
  }
}

it('旧库和新线路默认每五分钟复检，周期只允许本人修改，关闭后保留手动检测', async () => {
  const initial = await line()
  expect(initial).toMatchObject({
    intervalMinutes: 5,
    nextCheckAt: initial.checkedAt + 300000,
    previousIp: '',
    changedAt: 0,
    failures: 0,
  })
  change(`DROP INDEX IF EXISTS due_lines;
    ALTER TABLE lines DROP COLUMN intervalMinutes;
    ALTER TABLE lines DROP COLUMN previousIp;
    ALTER TABLE lines DROP COLUMN changedAt;
    ALTER TABLE lines DROP COLUMN failures;`)
  await app.restart()
  expect(await line()).toEqual(initial)
  const other = client(app.base)
  await other.call('/api/register', {
    email: 'second@example.org',
    password: 'test-guest',
    invite: (await member.state()).invite,
  })
  await other.call('/api/lines/interval', { id: member.lineId, minutes: 0 }, 404)
  await interval(2, 400)
  await member.call('/api/lines/interval', { id: member.lineId, minutes: '5' }, 400)
  for (const minutes of [1, 5, 15, 30, 60]) {
    await interval(minutes)
    expect((await line()).nextCheckAt).toBe(initial.checkedAt + minutes * 60000)
  }
  await interval(0)
  change()
  await app.restart()
  const before = app.calls.length
  await app.tick()
  expect(await line()).toMatchObject({ intervalMinutes: 0, nextCheckAt: 0 })
  expect(app.calls).toHaveLength(before)
  await manual()
  expect(app.calls.slice(before)).toEqual([{ url: '/ip', identity: '' }])
})

it('旧版账号和用量升级不推断历史出口，新增请求才计入线路统计', async () => {
  const initial = await member.state()
  change(`DROP INDEX IF EXISTS usage_lines;
    ALTER TABLE usage DROP COLUMN lineId;
    ALTER TABLE usage DROP COLUMN lineDuration;
    ALTER TABLE accounts DROP COLUMN backupLineId;
    ALTER TABLE accounts DROP COLUMN backupExitIp;
    ALTER TABLE accounts DROP COLUMN policy;
    ALTER TABLE chatgpt_lines DROP COLUMN backupLineId;
    ALTER TABLE chatgpt_lines DROP COLUMN backupExitIp;
    ALTER TABLE chatgpt_lines DROP COLUMN policy;`)
  await app.restart()
  const migrated = await member.state()
  expect(migrated.totals).toEqual(initial.totals)
  expect(migrated.history[0].lineId).toBeNull()
  expect(migrated.accounts[0].lineId).toBe(member.lineId)
  expect(migrated.lines[0].metrics).toEqual({
    requests: 0,
    successes: 0,
    failures: 0,
    averageMs: null,
  })
  await member.call('/api/accounts/check', { id: member.accountId, confirm: true })
  await app.restart()
  expect((await line()).metrics).toMatchObject({ requests: 1, successes: 1, failures: 0 })
})

it('只检测到期出口，连续故障暂停调度，恢复后记录最近一次 IP 变化，不调用模型或计量', async () => {
  const initial = await member.state()
  const before = app.calls.length
  const models = async () => {
    const response = await fetch(app.base + '/v1/models', {
      headers: { authorization: 'Bearer ' + member.key.value },
    })
    return (await response.json()).data
  }
  await app.tick()
  expect(app.calls).toHaveLength(before)
  const first = app.exit.ip
  app.exit.ip = 'invalid'
  for (const failures of [1, 2]) {
    change()
    await Promise.all([app.tick(), app.tick()])
    const failed = await line()
    expect(failed).toMatchObject({ healthy: false, failures, exitIp: first, previousIp: '' })
    expect(failed.nextCheckAt).toBe(failed.checkedAt + 300000)
    expect(await models()).toEqual([])
  }
  app.exit.ip = '203.0.113.45'
  change()
  app.config.origin = 'https://workspace.test'
  await app.tick()
  app.config.origin = undefined
  const recovered = await line()
  expect(recovered).toMatchObject({
    healthy: true,
    exitIp: app.exit.ip,
    previousIp: first,
    changedAt: recovered.checkedAt,
    failures: 0,
  })
  expect(await models()).toContainEqual(expect.objectContaining({ id: 'test-model' }))
  await manual()
  expect(await line()).toMatchObject({ previousIp: first, changedAt: recovered.changedAt })
  expect(app.calls.slice(before)).toEqual(Array(4).fill({ url: '/ip', identity: '' }))
  expect((await member.state()).history).toEqual(initial.history)
})

// 让模拟出口保留旧响应，直到加速执行的定时器、手动操作或重启已完成。
async function hold(start: () => Promise<unknown>, act: () => Promise<void>, count = 1) {
  const before = app.calls.length
  let release!: () => void
  app.exit.wait = new Promise((resolve) => {
    release = resolve
  })
  const pending = start()
  try {
    await vi.waitFor(() => expect(app.calls).toHaveLength(before + count), { timeout: 3000 })
    app.exit.wait = undefined
    await act()
  } finally {
    app.exit.wait = undefined
    release()
    await pending
  }
}

it('手动优先，关闭自动检测和服务重启都会取消旧探测，迟到结果不会覆盖健康状态', async () => {
  change()
  await hold(app.tick, async () => {
    app.exit.ip = '203.0.113.46'
    await manual()
  })
  expect(await line()).toMatchObject({ healthy: true, exitIp: app.exit.ip, failures: 0 })
  change()
  const saved = await line()
  app.exit.ip = 'invalid'
  await hold(app.tick, () => interval(0))
  expect(await line()).toEqual({ ...saved, intervalMinutes: 0, nextCheckAt: 0 })
  await interval(5)
  await hold(app.tick, app.restart)
  expect(await line()).toEqual(saved)
  app.exit.ip = '203.0.113.47'
  const before = app.calls.length
  await hold(manual, async () => {
    await app.tick()
    expect(app.calls).toHaveLength(before + 1)
  })
  expect(await line()).toMatchObject({
    healthy: true,
    exitIp: app.exit.ip,
    previousIp: saved.exitIp,
  })
})

it('每轮最多八条，同时最多四条，重复触发不叠加，自动检测不占用手动次数', async () => {
  for (let i = 0; i < 8; i++) {
    const { ticket } = await member.call('/api/lines/check', member.line)
    await member.call('/api/lines/create', { name: 'test-' + i, ticket, note: '' })
  }
  change()
  const before = app.calls.length
  await hold(
    () => Promise.all([app.tick(), app.tick()]),
    async () => {
      expect(app.calls).toHaveLength(before + 4)
    },
    4,
  )
  expect(app.calls).toHaveLength(before + 8)
  await app.tick()
  expect(app.calls).toHaveLength(before + 9)
  for (let i = 0; i < 3; i++) await manual()
  await manual(429)
}, 15000)
