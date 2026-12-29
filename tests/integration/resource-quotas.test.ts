import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { id } from '../../server/store'
import {
  defaultResourceOverrides,
  resourceQuotaSchema,
  resourceQuotasSchema,
  type ResourceOverrides,
} from '../../src/lib/workspace'
import { client, provision } from './client'
import { fixture } from './fixture'
import { simulatedCallback } from './plan-fixture'

const list = '/api/admin/quotas'
const detail = '/api/admin/quota'
const update = '/api/admin/update-quota'
const reset = '/api/admin/reset-quota'
const owner = { email: 'quota-owner@example.org', password: 'fixture-quota' }
const reason = '调整测试资源名额'
type Client = ReturnType<typeof client>
let app: Awaited<ReturnType<typeof fixture>>
let db: DatabaseSync

beforeEach(async () => {
  app = await fixture()
  db = new DatabaseSync(join(app.dir, 'workspace.db'))
})
afterEach(async () => {
  db?.close()
  await app?.close()
})

function change(userId: string, revision: number, values: Partial<ResourceOverrides>) {
  return { userId, revision, reason, overrides: { ...defaultResourceOverrides, ...values } }
}
async function register(account = owner, invite?: string) {
  const member = client(app.base)
  await member.call('/api/register', { ...account, invite })
  return member
}
async function requestStatus(member: Client, path: string, body: object) {
  const response = await fetch(app.base + path, {
    method: 'POST',
    headers: { cookie: member.cookie(), 'X-RouterApi': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  await response.body?.cancel()
  return response.status
}

it('旧实例沿用默认配额，邀请奖励随激活生效，固定上限与恢复默认经过重启仍一致', async () => {
  const admin = await register()
  const { user, invite } = await admin.state()
  const userId = user.id
  const guest = await register({ email: 'guest@example.org', password: 'fixture-guest' }, invite)
  const guestId = (await guest.state()).user.id
  db.exec('DROP TABLE resource_quotas')
  await app.restart()
  const raw = await admin.call(detail, { userId })
  expect(raw).toEqual(resourceQuotaSchema.parse(raw))
  expect(raw).toMatchObject({
    id: userId,
    role: 'owner',
    email: 'q***@example.org',
    editable: true,
    custom: false,
    revision: 0,
    limits: {
      accounts: 10,
      profiles: null,
      lines: 10,
      channels: 64,
      keys: null,
      reward: 0,
      stackRewards: true,
    },
    used: { accounts: 0, profiles: 0, lines: 0, channels: 2, keys: 0 },
  })
  const first = await admin.call(
    update,
    change(userId, 0, { accounts: 30, profiles: 0, channels: 3, lines: 14, keys: 15 }),
  )
  expect(first).toMatchObject({ custom: true, revision: 1, limits: { accounts: 30 } })
  db.prepare('UPDATE users SET activated=1 WHERE id=?').run(guestId)
  expect((await admin.state()).user).toMatchObject({
    limit: 32,
    quotas: { accounts: 32, reward: 2 },
  })
  const fixed = await admin.call(update, change(userId, 1, { accounts: 7, stackRewards: false }))
  expect(fixed).toMatchObject({
    revision: 2,
    limits: { accounts: 7, stackRewards: false, reward: 2 },
  })
  await app.restart()
  expect((await admin.state()).user).toMatchObject({
    limit: 7,
    quotas: fixed.limits,
    resourceUsage: fixed.used,
  })
  expect((await guest.state()).user.quotas).toMatchObject({ accounts: 10, reward: 0 })
  expect(await admin.call(reset, { userId, revision: 2, reason })).toMatchObject({
    revision: 3,
    custom: false,
    limits: { accounts: 12 },
  })
  await app.restart()
  await admin.call(update, change(userId, 0, { accounts: 99 }), 409)
  expect((await admin.state()).user.limit).toBe(12)
  expect(await admin.call(list, { filter: 'custom' })).toMatchObject({ total: 0 })
  const audit = await admin.call('/api/admin/audit', { action: 'update-quota' })
  expect(audit).toMatchObject({
    total: 2,
    items: [{ actor: { id: userId }, target: { id: userId } }, { target: { id: userId } }],
  })
  expect(audit.items[0].details).toContain('32')
  expect(audit.items[0].details).toContain('7')
  expect(audit.items[0].details).toContain(reason)
  expect(JSON.stringify(db.prepare('SELECT details FROM admin_audit').all())).not.toContain(reason)
  expect(await admin.call('/api/admin/audit', { action: 'reset-quota' })).toMatchObject({
    total: 1,
  })
}, 20000)

it('仅授权的管理员可改普通用户，目标被提权后旧窗口失效，普通用户不能提交资源上限', async () => {
  const admin = await register()
  const { user, invite } = await admin.state()
  const managerAccount = { email: 'manager@example.org', password: 'fixture-manager' }
  const manager = await register(managerAccount, invite)
  const other = await register({ email: 'other@example.org', password: 'fixture-other' }, invite)
  const userId = (await other.state()).user.id
  const managerId = (await manager.state()).user.id
  await client(app.base).call(list, {}, 401)
  for (const path of [list, detail, update, reset]) await manager.call(path, {}, 403)
  const grant = (target: string, permissions: string[]) =>
    admin.call('/api/admin/save-administrator', {
      userId: target,
      password: owner.password,
      version: 0,
      reason,
      permissions,
      expires: null,
    })
  await grant(managerId, ['quotas'])
  await manager.call('/api/login', managerAccount)
  for (const protectedId of [managerId, user.id]) {
    expect(await manager.call(detail, { userId: protectedId })).toMatchObject({ editable: false })
    await manager.call(update, change(protectedId, 0, { keys: 2 }), 403)
    await manager.call(reset, { userId: protectedId, revision: 0, reason }, 403)
  }
  expect(await manager.call(update, change(userId, 0, { keys: 1 }))).toMatchObject({
    editable: true,
    revision: 1,
  })
  expect((await other.state()).user.quotas.keys).toBe(1)
  await grant(userId, ['overview'])
  await manager.call(update, change(userId, 1, { keys: 3 }), 403)
  expect(await admin.call(reset, { userId, revision: 1, reason })).toMatchObject({
    role: 'admin',
    custom: false,
  })
}, 25000)

it('配额更新拒绝越界、额外字段和无效目标，同版本并发调整只能成功一次', async () => {
  const admin = await register()
  const userId = (await admin.state()).user.id
  const valid = change(userId, 0, { keys: 1 })
  await admin.call(detail, { userId: id() }, 404)
  await admin.call(update, { ...valid, userId: id() }, 404)
  for (const extra of [
    { reason: '  ' },
    { reason: 'x'.repeat(201) },
    { revision: -1 },
    { owner: userId },
    { overrides: { keys: 2 } },
    { overrides: { ...valid.overrides, channels: 65 } },
    { overrides: { ...valid.overrides, profiles: -1 } },
    { overrides: { ...valid.overrides, stackRewards: false } },
    { overrides: { ...valid.overrides, role: 'admin' } },
  ])
    await admin.call(update, { ...valid, ...extra }, 400)
  await admin.call(reset, valid, 400)
  await admin.call(update, change(userId, 0, {}), 409)
  const statuses = await Promise.all(
    [valid, change(userId, 0, { keys: 2 })].map((body) => requestStatus(admin, update, body)),
  )
  expect(statuses.sort()).toEqual([200, 409])
  expect(await admin.call('/api/admin/audit', { action: 'update-quota' })).toMatchObject({
    total: 1,
  })
  expect(await admin.call(detail, { userId })).toMatchObject({ revision: 1 })
})

it('资源列表脱敏、精确邮箱和 ID 片段搜索，跨页区分接近上限、已满与超限', async () => {
  const admin = await register()
  const userId = (await admin.state()).user.id
  const insert = db.prepare(
    "INSERT INTO users(id,email,password,admin,invite,joined) VALUES (?,?,'',0,?,?)",
  )
  for (let n = 0; n < 20; n++) insert.run(id(), 'member' + n + '@example.org', id(), Date.now())
  for (let i = 1; i <= 4; i++) await admin.call('/api/keys/create', { name: 'test-' + i })
  const data = await admin.call(list, { page: 2 })
  expect(data).toEqual(resourceQuotasSchema.parse(data))
  expect(data).toMatchObject({
    page: 2,
    total: 21,
    pageSize: 20,
    counts: { all: 21, custom: 0, near: 0, full: 0, over: 0 },
  })
  for (const search of [' MEMBER1@EXAMPLE.ORG ', userId.slice(0, 18)]) {
    const result = await admin.call(list, { search })
    expect(result.total).toBe(1)
    expect(result.counts.all).toBe(1)
    expect(result.items[0].email).toContain('***')
    expect(JSON.stringify(result)).not.toContain(owner.email)
  }
  for (const search of ['member', '%@example.org', '_'])
    expect((await admin.call(list, { search })).total).toBe(0)
  for (const input of [{ page: 0 }, { filter: 'unknown' }, { owner: userId }])
    await admin.call(list, input, 400)
  await admin.call(update, change(userId, 0, { keys: 5 }))
  for (const filter of ['custom', 'near'])
    expect(await admin.call(list, { filter })).toMatchObject({ total: 1, items: [{ id: userId }] })
  await admin.call(update, change(userId, 1, { keys: 4 }))
  expect((await admin.call(list, { filter: 'near' })).total).toBe(0)
  expect((await admin.call(list, { filter: 'full' })).total).toBe(1)
  expect((await admin.call(list, { filter: 'over' })).total).toBe(0)
  await admin.call(update, change(userId, 2, { keys: 3 }))
  expect(await admin.call(list, { filter: 'over' })).toMatchObject({
    total: 1,
    counts: { all: 21, custom: 1, near: 0, full: 1, over: 1 },
  })
  expect((await admin.state()).keys).toHaveLength(4)
})

it('收紧配额保留既有账号、线路、渠道和两类密钥，只禁止新增，仍能完成重授权和编辑', async () => {
  const member = await provision(app)
  const { call, line, lineId, accountId, key } = member
  const userId = (await member.state()).user.id
  const checked = await call('/api/lines/check', line)
  const { ticket } = await call('/api/accounts/discover', { lineId, token: 'fixture-next' })
  const account = { ticket, name: 'second', model: 'test-model', confirm: true }
  await call(update, change(userId, 0, { lines: 0, accounts: 0, channels: 2, keys: 1 }))
  const calls = app.calls.length
  await call('/api/lines/create', { name: 'new-line', ticket: checked.ticket, note: '' }, 409)
  await call('/api/accounts/create', account, 409)
  expect(app.calls.length).toBe(calls)
  for (const scope of ['api', 'chatgpt']) {
    await call('/api/channels/create', { name: 'more', scope }, 409)
    await call('/api/keys/create', { name: 'another', scope, confirm: true }, 409)
  }
  await call('/api/keys/disable', { id: key.id })
  await call('/api/keys/create', { name: 'another' }, 409)
  await call('/api/keys/enable', { id: key.id })
  await call('/api/lines/recheck', { id: lineId })
  await call('/api/channels/edit', { id: 'default-api', name: 'renamed' })
  const replacement = await call('/api/accounts/discover', {
    lineId,
    token: 'fixture-fresh',
    replace: accountId,
  })
  await call('/api/accounts/create', { ...account, ticket: replacement.ticket, replace: accountId })
  expect((await member.state()).accounts).toMatchObject([{ id: accountId, name: 'second' }])
  expect((await member.state()).user.resourceUsage).toEqual({
    accounts: 1,
    profiles: 0,
    lines: 1,
    keys: 1,
    channels: 2,
  })
  await call('/api/keys/delete', { id: key.id })
  await call('/api/keys/create', { name: 'plan-key', scope: 'chatgpt', confirm: true })
  await call('/api/keys/create', { name: 'new-api-key' }, 409)
}, 20000)

it('线路默认上限为十条，提高后可继续添加，恢复默认不会删除超额线路', async () => {
  const { call, state, line } = await provision(app)
  const userId = (await state()).user.id
  async function check(index: number) {
    const { ticket } = await call('/api/lines/check', line)
    return { name: 'ISP-' + index, ticket, note: '' }
  }
  for (let index = 2; index <= 10; index++) await call('/api/lines/create', await check(index))
  const pending = await check(11)
  await call('/api/lines/create', pending, 409)
  await call(update, change(userId, 0, { lines: 11 }))
  await call('/api/lines/create', pending)
  expect(await call(reset, { userId, revision: 1, reason })).toMatchObject({
    limits: { lines: 10 },
    used: { lines: 11 },
  })
  expect((await state()).lines).toHaveLength(11)
  expect(await call(list, { filter: 'over' })).toMatchObject({ total: 1, items: [{ id: userId }] })
}, 20000)

it('两个并发请求争用最后一个名额，账号质检返回与密钥创建时都在写事务内重新检查配额', async () => {
  const member = await provision(app)
  const { call, lineId } = member
  const userId = (await member.state()).user.id
  await call(update, change(userId, 0, { accounts: 2, keys: 2 }))
  const keys = await Promise.all(
    ['key-one', 'key-two'].map((name) => requestStatus(member, '/api/keys/create', { name })),
  )
  expect(keys.sort()).toEqual([200, 409])
  const tickets = await Promise.all(
    ['one', 'two'].map((name) =>
      call('/api/accounts/discover', { lineId, token: 'fixture-' + name }),
    ),
  )
  const hold = app.hold('/v1/responses')
  const pending = tickets.map(({ ticket }, index) =>
    requestStatus(member, '/api/accounts/create', {
      ticket,
      model: 'test-model',
      name: 'new-' + index,
      confirm: true,
    }),
  )
  try {
    await vi.waitFor(() => expect(hold.waiting.size).toBe(2), { timeout: 5000 })
  } finally {
    hold.release()
  }
  expect((await Promise.all(pending)).sort()).toEqual([200, 409])
  expect((await member.state()).user.resourceUsage).toMatchObject({ accounts: 2, keys: 2 })
}, 20000)

it('套餐额度在开始前和保存时复检，收紧后阻止新授权并撤销未保存的临时授权，原账号仍可更新', async () => {
  const member = await register()
  const { call } = member
  const userId = (await member.state()).user.id
  const navigate = (url: string) =>
    fetch(new URL(url, app.base), { redirect: 'manual', headers: { cookie: member.cookie() } })
  async function start(profileId?: string) {
    const { launch } = await call('/api/chatgpt/start', { id: profileId })
    const response = await navigate('/api/chatgpt/authorize?ticket=' + launch)
    const callback = simulatedCallback(new URL(response.headers.get('location')!))
    expect(callback.hostname).toBe('127.0.0.1')
    const accepted = await fetch(callback, { redirect: 'manual' })
    const back = new URL(accepted.headers.get('location')!)
    expect(back.origin).toBe(app.base)
    return back.href
  }
  const finish = async (back: string) => (await navigate(back)).headers.get('location')
  expect(await finish(await start())).toBe('/chatgpt?notice=connected')
  const profiles = (await call('/api/chatgpt/status', {})).profiles
  const back = await start()
  await call(update, change(userId, 0, { profiles: 0 }))
  expect(await finish(back)).toBe('/chatgpt?notice=quota')
  expect(app.plan.revoke).toBe(1)
  await call('/api/chatgpt/start', {}, 409)
  expect((await call('/api/chatgpt/status', {})).profiles).toEqual(profiles)
  expect(await finish(await start(profiles[0].id))).toBe('/chatgpt?notice=connected')
  expect((await member.state()).user.resourceUsage.profiles).toBe(1)
}, 20000)

it('绑定 ISP 的主授权通过后降低上限，确认保存失败时释放临时凭据和待处理状态', async () => {
  const member = await provision(app)
  const { call, lineId } = member
  const userId = (await member.state()).user.id
  const connect = '/api/chatgpt/connect/'
  const lock = { lineId, exitIp: app.exit.ip, confirm: true }
  const { flow } = await call(connect + 'lock', lock)
  const { url } = await call(connect + 'generate', { flow, confirm: true })
  expect(new URL(url).hostname).toBe('127.0.0.1')
  const response = await fetch(url, { redirect: 'manual' })
  const callback = simulatedCallback(new URL(response.headers.get('location')!))
  expect(callback.hostname).toBe('127.0.0.1')
  await fetch(callback, { redirect: 'manual' })
  await vi.waitFor(
    async () => expect((await call(connect + 'progress', { flow })).phase).toBe('verified'),
    { timeout: 5000 },
  )
  await call(update, change(userId, 0, { profiles: 0 }))
  await call(connect + 'complete', { flow, confirm: true }, 409)
  await vi.waitFor(() => expect(app.plan.revoke).toBe(1), { timeout: 5000 })
  await call(connect + 'progress', { flow }, 410)
  await call(connect + 'lock', lock, 409)
  expect((await member.state()).user.resourceUsage.profiles).toBe(0)
}, 20000)
