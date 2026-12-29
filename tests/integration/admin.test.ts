import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { digest, id } from '../../server/store'
import { adminAuditSchema, adminInvitationsSchema, adminNoteSchema } from '../../src/lib/workspace'
import { client } from './client'
import { fixture } from './fixture'

let app: Awaited<ReturnType<typeof fixture>>
let db: DatabaseSync
let admin: ReturnType<typeof client>
let guest: ReturnType<typeof client>
let actor: string
let target: string
const password = id()
const account = { email: 'operator@example.org', password }
const member = { email: 'member@example.org', password: id() }
const endpoint = '/api/admin/'

beforeEach(async () => {
  app = await fixture()
  db = new DatabaseSync(join(app.dir, 'workspace.db'))
  admin = client(app.base)
  guest = client(app.base)
  await admin.call('/api/register', account)
  const { user, invite } = await admin.state()
  actor = user.id
  await guest.call('/api/register', { ...member, invite })
  target = (await guest.state()).user.id
}, 30_000)

afterEach(async () => {
  db?.close()
  await app?.close()
})

it('所有管理入口复查服务端角色与来源，普通工作空间不接收管理员数据', async () => {
  const routes = [
    'overview',
    'traffic',
    'users',
    'user',
    'usage',
    'requests',
    'invitations',
    'audit',
    'note',
    'administrators',
    'administrator',
    'save-administrator',
    'revoke-administrator',
    'quotas',
    'quota',
    'update-quota',
    'reset-quota',
  ]
  for (const route of routes) {
    const forged = { admin: true, owner: actor, userId: target }
    await client(app.base).call(endpoint + route, forged, 401)
    await guest.call(endpoint + route, forged, 403)
    await admin.call(endpoint + route, forged, 400)
    await admin.call(endpoint + route, undefined, 405)
  }
  await admin.call(endpoint + 'missing', {}, 404)
  expect(await admin.call(endpoint + 'traffic', {})).toEqual({ inFlight: 0 })
  expect((await admin.call(endpoint + 'audit', {})).total).toBe(0)
  const request = (origin: string) =>
    fetch(app.base + endpoint + 'users', {
      method: 'POST',
      headers: {
        cookie: admin.cookie(),
        'X-RouterAPI': '1',
        'Content-Type': 'application/json',
        origin,
      },
      body: '{}',
    })
  const forbidden = await request('https://unrelated.example.org')
  expect(forbidden.status).toBe(403)
  await forbidden.text()
  const allowed = await request(app.base)
  expect(allowed.status).toBe(200)
  expect(allowed.headers.get('cache-control')).toBe('no-store')
  await allowed.text()
  db.prepare('UPDATE users SET admin=0 WHERE id=?').run(actor)
  await admin.call(endpoint + 'overview', {}, 403)
  await admin.call(endpoint + 'audit', {}, 403)
  for (const user of [admin, guest]) {
    const workspace = await user.state()
    expect(workspace).not.toHaveProperty('audit')
    expect(workspace).not.toHaveProperty('users')
    expect(workspace.user).not.toHaveProperty('lastLogin')
  }
})

it('邀请与一次性 CDK 分别分页，使用状态更新，审计仅包含成功操作和脱敏身份', async () => {
  const { invite } = await admin.state()
  const { value } = await admin.call('/api/cdk', {})
  const other = client(app.base)
  const before = await admin.call(endpoint + 'invitations', { view: 'unused' })
  expect(before).toEqual(adminInvitationsSchema.parse(before))
  expect(before).toMatchObject({
    counts: { invited: 1, used: 0, unused: 1 },
    items: [{ member: null, source: { id: actor, email: 'o***@example.org' } }],
  })
  await other.call('/api/register', { email: 'third@example.org', password: id(), cdk: value })
  const used = await admin.call(endpoint + 'invitations', { view: 'used' })
  expect(used).toMatchObject({
    counts: { invited: 1, used: 1, unused: 0 },
    items: [{ member: { id: (await other.state()).user.id, email: 't***@example.org' } }],
  })
  const invited = await admin.call(endpoint + 'invitations', {})
  expect(invited).toMatchObject({
    total: 1,
    items: [
      {
        source: { id: actor },
        member: { id: target, email: 'm***@example.org', activated: false },
      },
    ],
  })
  await admin.call(endpoint + 'invitations', { view: 'invalid' }, 400)
  await admin.call(endpoint + 'audit', { action: 'unknown' }, 400)
  await admin.call(endpoint + 'users', { query: member.email })
  await admin.call(endpoint + 'user', { userId: target })
  const audit = await admin.call(endpoint + 'audit', {})
  expect(audit).toEqual(adminAuditSchema.parse(audit))
  expect(audit.total).toBe(6)
  expect(audit.items[0]).toMatchObject({
    action: 'user',
    actor: { id: actor },
    target: { id: target },
  })
  expect(await admin.call(endpoint + 'audit', {})).toEqual(audit)
  const signed = await admin.call(endpoint + 'audit', { action: 'cdk' })
  expect(signed).toMatchObject({
    total: 1,
    items: [{ actor: { id: actor }, action: 'cdk', target: null }],
  })
  const body = JSON.stringify([before, used, invited, audit])
  for (const hidden of [
    invite,
    value,
    digest(value),
    member.email,
    account.email,
    password,
    admin.cookie(),
  ])
    expect(body.includes(hidden)).toBe(false)
  for (let n = 0; n < 21; n++) await admin.call('/api/cdk', {})
  const page = await admin.call(endpoint + 'invitations', { view: 'unused', page: 2 })
  expect(page).toMatchObject({ page: 2, total: 21, pageSize: 20 })
  expect(page.items).toHaveLength(1)
  const first = adminAuditSchema.parse(await admin.call(endpoint + 'audit', { action: 'cdk' }))
  const last = adminAuditSchema.parse(
    await admin.call(endpoint + 'audit', { action: 'cdk', page: 2 }),
  )
  expect(last.items).toHaveLength(2)
  expect(new Set([...first.items, ...last.items].map((x) => x.id)).size).toBe(22)
}, 20_000)

it('管理员备注按作者和用户隔离，加密保存，检测并发改写，清除和重启后保持一致', async () => {
  const save = { userId: target, previous: null, content: '仅本人可见 ' + id() }
  const detail = () => admin.call(endpoint + 'user', { userId: target })
  expect((await detail()).note).toBeNull()
  const { note } = adminNoteSchema.parse(await admin.call(endpoint + 'note', save))
  expect(note?.content).toBe(save.content)
  expect((await detail()).note).toEqual(note)
  await admin.call(endpoint + 'note', save, 409)
  await admin.call(endpoint + 'note', { ...save, userId: id() }, 404)
  for (const bad of [
    { content: ' ' },
    { content: 'x'.repeat(301) },
    { remove: true },
    { actor: target },
  ])
    await admin.call(endpoint + 'note', { ...save, ...bad }, 400)
  const stored = db.prepare('SELECT * FROM admin_notes').all()
  expect(stored).toHaveLength(1)
  for (const view of [
    stored,
    await guest.state(),
    await admin.state(),
    await admin.call(endpoint + 'users', {}),
    await admin.call(endpoint + 'audit', {}),
  ])
    expect(JSON.stringify(view).includes(save.content)).toBe(false)
  await admin.call(endpoint + 'save-administrator', {
    userId: target,
    version: 0,
    permissions: ['users', 'notes'],
    expires: null,
    password,
    reason: '用户备注协作',
  })
  await guest.call('/api/login', member)
  expect((await guest.call(endpoint + 'user', { userId: target })).note).toBeNull()
  await guest.call(endpoint + 'note', { ...save, content: '另一位管理员的备注' })
  await app.restart()
  expect((await detail()).note).toEqual(note)
  const edit = { ...save, previous: note!.updated, content: '已更新' }
  const next = adminNoteSchema.parse(await admin.call(endpoint + 'note', edit))
  expect(next.note?.content).toBe(edit.content)
  await admin.call(
    endpoint + 'note',
    { userId: target, previous: note!.updated, remove: true },
    409,
  )
  await admin.call(endpoint + 'note', {
    userId: target,
    previous: next.note!.updated,
    remove: true,
  })
  expect((await detail()).note).toBeNull()
  expect((await guest.call(endpoint + 'user', { userId: target })).note.content).toBe(
    '另一位管理员的备注',
  )
  expect(await admin.call(endpoint + 'audit', { action: 'remove-note' })).toMatchObject({
    total: 1,
    items: [{ actor: { id: actor }, target: { id: target } }],
  })
})

it('旧实例原地升级不推算历史登录时间，重新登录后持久化，审计和邀请在重启后仍可查询', async () => {
  db.exec('DROP TABLE admin_notes; DROP TABLE admin_audit; ALTER TABLE users DROP COLUMN lastLogin')
  await app.restart()
  const detail = () => admin.call(endpoint + 'user', { userId: target })
  expect(await detail()).toMatchObject({ lastLogin: null, lastCall: null, inviterId: actor })
  await guest.call('/api/login', { ...member, password: id() }, 401)
  expect((await detail()).lastLogin).toBeNull()
  await guest.call('/api/login', member)
  const signedIn = await detail()
  expect(signedIn.lastLogin).toBeGreaterThan(0)
  expect(signedIn.lastCall).toBeNull()
  await app.restart()
  expect((await detail()).lastLogin).toBe(signedIn.lastLogin)
  expect(await admin.call(endpoint + 'audit', { action: 'user' })).toMatchObject({ total: 4 })
  expect(await admin.call(endpoint + 'invitations', {})).toMatchObject({ total: 1 })
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
}, 20_000)
