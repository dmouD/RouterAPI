import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { id } from '../../server/store'
import { adminUser, adminUsers } from '../../src/lib/workspace'
import { client, provision } from './client'
import { fixture } from './fixture'

const list = '/api/admin/users'
const detail = '/api/admin/user'
const day = 24 * 3600 * 1000
let app: Awaited<ReturnType<typeof fixture>>
let db: DatabaseSync

beforeEach(async () => {
  app = await fixture()
  db = new DatabaseSync(join(app.dir, 'workspace.db'))
})
afterEach(async () => {
  vi.restoreAllMocks()
  db?.close()
  await app?.close()
})

it('用户详情按归属汇总资源，只返回脱敏资料和有效会话数，不触发上游请求', async () => {
  const admin = await provision(app, 'private-account')
  const { user, invite } = await admin.state()
  const guest = client(app.base)
  await guest.call('/api/register', {
    email: 'guest@example.org',
    password: 'fixture-guest',
    invite,
  })
  const userId = (await guest.state()).user.id
  const { value: cdk } = await admin.call('/api/cdk', {})
  const other = client(app.base)
  await other.call('/api/register', {
    email: 'another@example.org',
    password: 'fixture-other',
    cdk,
  })
  const otherId = (await other.state()).user.id
  const expired = Date.now() - day
  db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(id(), userId, expired)
  db.prepare('UPDATE users SET totp=?,activated=1 WHERE id=?').run('private-totp', userId)
  const profile = db.prepare(
    'INSERT INTO chatgpt_profiles(id,owner,registration,sealed,active) VALUES (?,?,?,?,0)',
  )
  const pool = db.prepare(
    'INSERT INTO chatgpt_pool(profileId,owner,membership,paused) VALUES (?,?,?,?)',
  )
  const quotas = db.prepare(
    'INSERT INTO chatgpt_management(profileId,owner,slot,snapshot,checkedAt,nextAt,error) VALUES (?,?,?,?,?,0,?)',
  )
  for (const owner of [user.id, userId, userId]) {
    const profileId = id()
    profile.run(profileId, owner, id(), 'private-profile')
    pool.run(profileId, owner, id(), owner === user.id ? 0 : 429)
    quotas.run(
      profileId,
      owner,
      id(),
      'private-snapshot',
      owner === user.id ? 0 : expired,
      owner === user.id ? 'private-error' : '',
    )
  }
  db.prepare("UPDATE channels SET enabled=0 WHERE owner=? AND scope='api'").run(userId)

  const calls = app.calls.length
  await guest.call(detail, { userId: user.id }, 403)
  await guest.call(list, {}, 403)
  await client(app.base).call(list, {}, 401)
  const raw = await admin.call(detail, { userId })
  const data = adminUser.parse(raw)
  expect(raw).toEqual(data)
  expect(data).toMatchObject({
    id: userId,
    email: 'g***@example.org',
    admin: false,
    source: 'invite',
    inviterId: user.id,
    lastLogin: expect.any(Number),
    lastCall: null,
    sessions: 1,
    totp: true,
    profileCount: 2,
    profiles: { pooled: 2, paused: 2 },
    management: { linked: 2, failed: 0, lastSync: expired },
    accounts: { normal: 0, paused: 0 },
    lines: { total: 0, healthy: 0 },
    channels: { api: 1, activeApi: 0, plan: 1, activePlan: 1 },
    keys: { api: 0, activeApi: 0, plan: 0, activePlan: 0 },
  })
  const root = await admin.call(detail, { userId: user.id })
  expect(root).toMatchObject({
    source: 'initial',
    inviterId: null,
    totp: false,
    invited: 1,
    activated: 1,
    profileCount: 1,
    profiles: { pooled: 1, paused: 0 },
    management: { linked: 1, failed: 1, lastSync: null },
    accountCount: 1,
    accounts: { normal: 1, paused: 0 },
    lines: { total: 1, healthy: 1 },
    channels: { api: 1, activeApi: 1, plan: 1, activePlan: 1 },
    keys: { api: 1, activeApi: 1, plan: 0, activePlan: 0 },
  })
  expect(await admin.call(detail, { userId: otherId })).toMatchObject({ source: 'cdk' })
  const users = await admin.call(list, {})
  expect(users).toEqual(adminUsers.parse(users))
  const serialized = JSON.stringify([users, root, raw])
  for (const privateValue of [
    'private-',
    user.email,
    'guest@example.org',
    cdk,
    invite,
    admin.key.value,
  ])
    expect(serialized.includes(privateValue)).toBe(false)
  expect(app.calls.length).toBe(calls)
}, 20000)

it('按服务端自然日计算调用和缓存，区分旧记录、零命中、未报告以及昨日调用', async () => {
  const admin = client(app.base)
  await admin.call('/api/register', { email: 'owner@example.org', password: 'fixture-owner' })
  const { user, invite } = await admin.state()
  const guest = client(app.base)
  await guest.call('/api/register', {
    email: 'guest@example.org',
    password: 'fixture-guest',
    invite,
  })
  const userId = (await guest.state()).user.id
  const now = Date.now()
  vi.spyOn(Date, 'now').mockReturnValue(now)
  const start = new Date(now).setHours(0, 0, 0, 0)
  const insert = db.prepare(
    `INSERT INTO usage(id,owner,keyId,keyName,accountName,model,stream,task,strength,variant,time,
      duration,input,output,cached,cacheReported,status,endpoint,ip)
     VALUES (?,?,'','','','test-model',0,'','',0,?,100,?,2,?,?,200,'','')`,
  )
  insert.run(id(), user.id, start - 1, 8, 3, 1)
  insert.run(id(), user.id, now + 1, 8, 3, 1)
  insert.run(id(), userId, start - 1, 8, 3, 1)
  insert.run(id(), userId, start, 10, 4, 1)
  insert.run(id(), userId, now, 20, 0, 1)
  insert.run(id(), userId, now, 30, 0, 0)
  insert.run(id(), userId, now, 40, 0, null)
  insert.run(id(), userId, now, 50, 12, null)
  insert.run(id(), userId, now + 1, 50, 12, 1)
  const expected = {
    id: userId,
    todayRequests: 5,
    todayTokens: 160,
    cached: 16,
    cacheInput: 80,
    lastCall: now,
  }
  expect(await admin.call(list, { activity: 'today' })).toMatchObject({
    total: 1,
    items: [expected],
  })
  expect(await admin.call(detail, { userId })).toMatchObject(expected)
  expect(await admin.call(detail, { userId: user.id })).toMatchObject({
    lastCall: start - 1,
    todayRequests: 0,
    todayTokens: 0,
    cacheInput: 0,
  })
  expect(await admin.call(list, { activity: 'never' })).toMatchObject({ total: 0 })
}, 15000)

it('用户列表稳定分页，可组合筛选，拒绝多余字段和无效页码，仅完整邮箱能匹配', async () => {
  const admin = client(app.base)
  await admin.call('/api/register', { email: 'owner@example.org', password: 'fixture-owner' })
  const insert = db.prepare(
    "INSERT INTO users(id,email,password,admin,invite,joined) VALUES (?,?,'',0,?,?)",
  )
  const now = Date.now()
  const ids = Array.from({ length: 22 }, (_, index) => {
    const userId = id()
    insert.run(userId, 'member' + index + '@example.org', id(), now - (index < 20 ? 2 : 12) * day)
    return userId
  })
  const first = adminUsers.parse(await admin.call(list, { role: 'user' }))
  const second = adminUsers.parse(await admin.call(list, { role: 'user', page: 2 }))
  expect(first).toMatchObject({ total: 22, page: 1, pageSize: 20 })
  expect(first.items.map((row) => row.id)).toEqual(ids.slice(0, 20).sort().reverse())
  expect(second.items.map((row) => row.id)).toEqual(ids.slice(20).sort().reverse())
  expect(await admin.call(list, { role: 'user', joined: '7d', activity: 'never' })).toMatchObject({
    total: 20,
  })
  expect(await admin.call(list, { role: 'admin', joined: '30d' })).toMatchObject({ total: 1 })
  for (const query of [' MEMBER1@EXAMPLE.ORG ', ids[1].slice(0, 18)]) {
    expect(await admin.call(list, { query })).toMatchObject({
      total: 1,
      items: [{ id: ids[1], email: 'm***@example.org', lastLogin: null }],
    })
  }
  for (const query of ['member1', '%@example.org', '_', '%']) {
    expect(await admin.call(list, { query })).toMatchObject({ total: 0 })
  }
  for (const bad of [
    { page: 0 },
    { page: 1.5 },
    { role: 'guest' },
    { owner: ids[1] },
    { query: 'x'.repeat(255) },
  ])
    await admin.call(list, bad, 400)
  await admin.call(detail, { userId: id() }, 404)
  await admin.call(detail, { userId: 'invalid' }, 400)
  await admin.call(detail, { userId: ids[1], owner: ids[2] }, 400)
})
