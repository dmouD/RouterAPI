import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { adminOverview, adminRequests, adminUsage } from '../../server/admin-analytics'
import { hour } from '../../server/config'
import { id, Store } from '../../server/store'
import { client } from './client'
import { fixture } from './fixture'

let app: Awaited<ReturnType<typeof fixture>>
let db: Store
let admin: ReturnType<typeof client>
let guest: ReturnType<typeof client>
let adminId: string
let guestId: string
const now = new Date(2025, 4, 21, 12).getTime()

beforeAll(async () => {
  app = await fixture()
  db = new Store(app.config)
  vi.spyOn(Date, 'now').mockReturnValue(now)
  admin = client(app.base)
  guest = client(app.base)
  await admin.call('/api/register', { email: 'operator@example.org', password: id() })
  const workspace = await admin.state()
  adminId = workspace.user.id
  await guest.call('/api/register', {
    email: 'member@example.org',
    password: id(),
    invite: workspace.invite,
  })
  guestId = (await guest.state()).user.id
}, 20_000)

beforeEach(() => {
  db.run('DELETE FROM usage')
})

afterAll(async () => {
  vi.restoreAllMocks()
  db?.close()
  await app?.close()
})

function record(
  owner: string,
  fields: {
    time?: number
    model?: string
    keyId?: string
    task?: string
    status?: number
    input?: number
    cached?: number
    reported?: number | null
    cost?: number
    channel?: string | null
  } = {},
) {
  const recordId = id()
  const {
    time = now,
    model = 'test-model',
    keyId = 'hidden-key',
    task = 'API 调用',
    status = 200,
    input = 10,
    cached = 0,
    reported = 1,
    cost = null,
    channel = 'default-api',
  } = fields
  db.run(
    `INSERT INTO usage(id,owner,keyId,keyName,accountName,model,stream,task,strength,variant,time,duration,
        input,output,cached,status,endpoint,ip,cost,cacheReported,channelId,channelName)
      VALUES (?,?,?,'hidden-key-name','hidden-account',?,1,?,'默认',0,?,40,?,2,?,?,
        '/v1/responses','192.0.2.1',?,?,?,'hidden-channel')`,
    recordId,
    owner,
    keyId,
    model,
    task,
    time,
    input,
    cached,
    status,
    cost,
    reported,
    channel,
  )
  return recordId
}

it('概览按服务端当日汇总活跃用户和排行，近 24 小时按请求时间补齐分桶', () => {
  const empty = adminOverview(db, {}, 0, true)
  expect(empty).toMatchObject({
    totalUsers: 2,
    newUsers: 2,
    activeUsers: 0,
    apiAccounts: 0,
    planAccounts: 0,
    inFlight: 0,
    today: { requests: 0, knownCost: null, averageMs: null, cacheInput: 0 },
    topUsers: [],
  })
  record(guestId, { time: now - 24 * hour - 1 })
  record(guestId, { time: now - 24 * hour, status: 502 })
  record(adminId, { time: now - 12 * hour, cost: 0 })
  record(guestId, { input: 20, status: 429 })
  record(guestId, { time: now + 1 })
  const overview = adminOverview(db, {}, 3, true)
  expect(adminOverview(db, {}, 3, false).topUsers).toEqual([])
  expect(overview).toMatchObject({
    activeUsers: 2,
    inFlight: 3,
    today: { requests: 2, successes: 1, knownCost: 0, unpricedRequests: 1, averageMs: 40 },
    topUsers: [
      { userId: guestId, email: 'm***@example.org', requests: 1, tokens: 22 },
      { userId: adminId, email: 'o***@example.org', requests: 1, tokens: 12 },
    ],
  })
  expect(overview.trend).toHaveLength(24)
  expect(overview.trend[0]).toEqual({ time: now - 24 * hour, requests: 1, failures: 1, tokens: 12 })
  expect(overview.trend[1]).toEqual({ time: now - 23 * hour, requests: 0, failures: 0, tokens: 0 })
  expect(overview.trend[23]).toEqual({ time: now - hour, requests: 1, failures: 1, tokens: 22 })
  expect(overview.trend.reduce((sum, row) => sum + row.requests, 0)).toBe(3)
})

it('用量只汇总有缓存明细的输入，区分未知单价、已知费用和套餐，跨用户不合并同 ID 渠道', () => {
  record(guestId, { reported: null, cached: 3, cost: 0.25 })
  record(guestId, { reported: null, input: 80, status: 502 })
  record(guestId, { input: 30, cost: 0.5 })
  record(guestId, { reported: 0, cached: 20, input: 20, model: 'unreported' })
  record(guestId, { task: 'ChatGPT 糖果测试', cached: 2, channel: null })
  record(adminId, { input: 90, cached: 90 })
  const site = adminUsage(db, {})
  expect(site.userId).toBeNull()
  expect(site.channels).toMatchObject([
    { userId: guestId, email: 'm***@example.org', channelId: 'default-api', requests: 4 },
    { userId: adminId, email: 'o***@example.org', channelId: 'default-api', requests: 1 },
    { userId: guestId, channelId: null, requests: 1 },
  ])
  expect(site.statuses).toEqual([
    { status: 200, requests: 5 },
    { status: 502, requests: 1 },
  ])
  const member = adminUsage(db, { userId: guestId })
  expect(member).toMatchObject({
    userId: guestId,
    email: 'm***@example.org',
    totals: {
      requests: 5,
      successes: 4,
      input: 150,
      output: 10,
      cached: 5,
      cacheInput: 50,
      unpricedRequests: 2,
      planRequests: 1,
      knownCost: 0.75,
    },
    models: [
      { model: 'test-model', requests: 4 },
      { model: 'unreported', requests: 1 },
    ],
  })
  expect(adminUsage(db, { scope: 'chatgpt' }).totals).toMatchObject({
    requests: 1,
    knownCost: null,
    planRequests: 1,
    unpricedRequests: 0,
  })
  expect(adminUsage(db, { scope: 'api', userId: guestId }).totals).toMatchObject({
    requests: 4,
    cacheInput: 40,
    cached: 3,
    planRequests: 0,
  })
})

it('仅单用户用量按密钥统计调用次数，不暴露完整 ID、名称或非密钥来源', () => {
  const first = 'a'.repeat(32)
  const second = 'a'.repeat(8) + 'b'.repeat(24)
  record(guestId, { keyId: first })
  record(guestId, { keyId: first, status: 429 })
  record(guestId, { keyId: second, task: 'ChatGPT API' })
  record(adminId, { keyId: id() })
  for (const keyId of [
    'probe',
    'chatgpt-cli',
    first.toUpperCase(),
    first.slice(1),
    first + 'a',
    first + '\0suffix',
    first.slice(1) + 'g',
  ]) {
    record(guestId, { keyId })
  }
  expect(adminUsage(db, {}).keys).toEqual([])
  const member = adminUsage(db, { userId: guestId })
  expect(member.keys).toMatchObject([
    { keyPrefix: 'aaaaaaaa', requests: 2, successes: 1 },
    { keyPrefix: 'aaaaaaaa', requests: 1, planRequests: 1 },
  ])
  const response = JSON.stringify(member)
  expect(response).not.toMatch(/hidden-|keyId/)
  expect(response).not.toContain(first)
  expect(response).not.toContain(second)
  expect(adminUsage(db, { userId: guestId, scope: 'api' }).keys).toHaveLength(1)
  for (let i = 0; i < 12; i++) record(guestId, { keyId: id() })
  expect(adminUsage(db, { userId: guestId }).keys).toHaveLength(10)
})

it('日志支持按用户、范围、模型子串和状态筛选，稳定分页并保留未知缓存', () => {
  const first = record(guestId, { model: 'org/test_model', status: 429, reported: null })
  const second = record(guestId, { model: 'org/test-model', status: 429 })
  record(adminId, { model: 'org/test_model', status: 429 })
  record(guestId, { model: 'org/test_model', task: 'ChatGPT API', channel: 'default-chatgpt' })
  record(guestId, { time: now - 31 * 24 * hour })
  for (let i = 0; i < 20; i++) record(guestId, { model: 'other-' + i })
  const logs = adminRequests(db, { userId: guestId, page: 2, scope: 'api' })
  expect(logs).toMatchObject({
    userId: guestId,
    email: 'm***@example.org',
    page: 2,
    pageSize: 20,
    total: 22,
    items: [
      { id: second, cached: 0, scope: 'api', stream: true },
      { id: first, cached: null, scope: 'api', stream: true },
    ],
  })
  expect(adminRequests(db, { userId: guestId, model: 'TEST_', status: 429 }).items).toMatchObject([
    { id: first },
  ])
  expect(adminRequests(db, { status: 'failed' }).total).toBe(3)
  expect(adminRequests(db, { status: 'success', range: '30d' }).total).toBe(21)
  expect(adminRequests(db, { scope: 'chatgpt' }).items).toMatchObject([
    { scope: 'chatgpt', cost: null },
  ])
  expect(adminRequests(db, { range: 'all' }).total).toBe(25)
  expect(adminUsage(db, {}).models).toHaveLength(10)
})

it('管理员接口只返回脱敏字段，严格校验查询和目标用户，普通会话无法读取', async () => {
  record(guestId, { cached: 2 })
  for (const path of ['/api/admin/overview', '/api/admin/usage', '/api/admin/requests']) {
    await guest.call(path, {}, 403)
    await client(app.base).call(path, {}, 401)
    await admin.call(path, { owner: guestId }, 400)
    const data = JSON.stringify(await admin.call(path, {}))
    expect(data).toContain('m***@example.org')
    expect(data).not.toMatch(
      /member@example|hidden-|192\.0\.2\.1|keyName|accountName|channelName|endpoint/,
    )
  }
  for (const path of ['/api/admin/usage', '/api/admin/requests']) {
    await admin.call(path, { userId: id() }, 404)
    await admin.call(path, { userId: '' }, 400)
    await admin.call(path, { range: 'unlimited' }, 400)
    const data = await admin.call(path, { userId: guestId })
    expect(data).toMatchObject({ userId: guestId, email: 'm***@example.org' })
  }
  for (const input of [
    { page: 0 },
    { model: '%' },
    { status: '429' },
    { status: 600 },
    { scope: 'all' },
  ]) {
    await admin.call('/api/admin/requests', input, 400)
  }
  const actions = db.all(
    `SELECT actor,action,target FROM admin_audit
     WHERE action IN ('overview','usage','requests') ORDER BY id`,
  )
  expect(actions).toEqual([
    { actor: adminId, action: 'overview', target: null },
    { actor: adminId, action: 'usage', target: null },
    { actor: adminId, action: 'requests', target: null },
    { actor: adminId, action: 'usage', target: guestId },
    { actor: adminId, action: 'requests', target: guestId },
  ])
})
