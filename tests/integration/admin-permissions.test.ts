import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { TOTP, URI } from 'otpauth'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { id } from '../../server/store'
import {
  adminPermissions,
  adminPresets,
  administratorSchema,
  administratorsSchema,
} from '../../src/lib/workspace'
import { client } from './client'
import { fixture } from './fixture'

const ownerLogin = { email: 'owner@example.org', password: id() }
const memberLogin = { email: 'delegate@example.org', password: id() }
const save = '/api/admin/save-administrator'
const remove = '/api/admin/revoke-administrator'
const detail = '/api/admin/administrator'
const list = '/api/admin/administrators'
let app: Awaited<ReturnType<typeof fixture>>
let db: DatabaseSync
let owner: ReturnType<typeof client>
let member: ReturnType<typeof client>
let userId: string
let ownerId: string

function proof(version = 0) {
  return { userId, version, reason: '协助处理用户反馈', password: ownerLogin.password }
}

function change(version = 0) {
  return { ...proof(version), permissions: adminPresets.运营管理员, expires: null }
}

beforeEach(async () => {
  app = await fixture()
  db = new DatabaseSync(join(app.dir, 'workspace.db'))
  owner = client(app.base)
  member = client(app.base)
  await owner.call('/api/register', ownerLogin)
  const { user, invite } = await owner.state()
  ownerId = user.id
  await member.call('/api/register', { ...memberLogin, invite })
  userId = (await member.state()).user.id
}, 30_000)

afterEach(async () => {
  vi.restoreAllMocks()
  db?.close()
  await app?.close()
})

it('委派与撤销使所有旧登录失效，保留个人资源和审计，重启后按新权限鉴权', async () => {
  const device = client(app.base)
  await device.call('/api/login', { ...memberLogin, remember: true })
  const key = await member.call('/api/keys/create', { name: '个人密钥' })
  const first = administratorsSchema.parse(await owner.call(list, {}))
  expect(first).toMatchObject({ total: 1, items: [{ id: ownerId, role: 'owner', version: 0 }] })
  expect((await owner.state()).user).toMatchObject({ role: 'owner', permissions: adminPermissions })
  expect(await owner.call(detail, { userId })).toMatchObject({
    role: 'user',
    permissions: [],
    version: 0,
  })
  await owner.call(save, { ...change(), password: id() }, 401)
  expect((await member.state()).user.role).toBe('user')
  const delegated = administratorSchema.parse(await owner.call(save, change()))
  expect(delegated).toMatchObject({
    role: 'admin',
    version: 1,
    permissions: adminPresets.运营管理员,
    grantedBy: 'o***@example.org',
  })
  for (const session of [member, device]) {
    expect(await session.state()).toBeNull()
    await session.call('/api/admin/users', {}, 401)
  }
  await member.call('/api/login', memberLogin)
  await device.call('/api/login', memberLogin)
  await app.restart()
  const workspace = await member.state()
  expect(workspace.user).toMatchObject({
    admin: true,
    role: 'admin',
    permissions: adminPresets.运营管理员,
  })
  expect(workspace.keys.map((item) => item.id)).toEqual([key.id])
  expect(await member.call('/api/admin/users', { role: 'admin' })).toMatchObject({ total: 2 })
  await member.call('/api/admin/users', { activity: 'today' }, 403)
  const record = await member.call('/api/admin/user', { userId: ownerId })
  for (const field of ['lastCall', 'todayRequests', 'todayTokens', 'cacheInput', 'cached'])
    expect(record).not.toHaveProperty(field)
  expect(record).toHaveProperty('note', null)
  await member.call('/api/admin/note', { userId, previous: null, content: '私有备注' })
  await member.call('/api/admin/invitations', {})
  await member.call('/api/cdk', {})
  for (const path of [
    'overview',
    'traffic',
    'usage',
    'requests',
    'quotas',
    'quota',
    'update-quota',
    'reset-quota',
    'upstreams',
    'save-upstream',
    'delete-upstream',
    'check-upstream',
    'models',
    'save-model',
    'delete-model',
    'audit',
    'administrators',
    'administrator',
    'save-administrator',
    'revoke-administrator',
  ]) {
    await member.call('/api/admin/' + path, {}, 403)
  }
  await member.call('/api/smtp/test', {}, 403)
  await owner.call(save, change(), 409)
  await owner.call(save, { ...change(1), permissions: ['users'] })
  for (const session of [member, device]) expect(await session.state()).toBeNull()
  await member.call('/api/login', memberLogin)
  await member.call('/api/cdk', {}, 403)
  await member.call('/api/admin/note', { userId }, 403)
  const narrowed = await member.call('/api/admin/user', { userId })
  for (const field of ['note', 'inviterId', 'invited', 'activated', 'todayTokens'])
    expect(narrowed).not.toHaveProperty(field)
  await owner.call(remove, proof(1), 409)
  const revoked = await owner.call(remove, proof(2))
  expect(revoked).toMatchObject({ role: 'user', version: 3, permissions: [], expires: null })
  expect(await member.state()).toBeNull()
  await app.restart()
  await member.call('/api/login', memberLogin)
  await member.call('/api/admin/users', {}, 403)
  const after = await member.state()
  expect(after.user).toMatchObject({ admin: false, role: 'user' })
  expect(after.keys[0].id).toBe(key.id)
  expect((await owner.call(list, {})).total).toBe(1)
  await owner.call(save, change(), 409)
  for (const action of ['grant-admin', 'edit-admin', 'revoke-admin']) {
    const audit = await owner.call('/api/admin/audit', { action })
    expect(audit).toMatchObject({
      total: 1,
      items: [
        {
          actor: { id: ownerId },
          target: { id: userId },
          details: expect.stringContaining(proof().reason),
        },
      ],
    })
    for (const hidden of [
      ownerLogin.password,
      memberLogin.password,
      ownerLogin.email,
      memberLogin.email,
      key.value,
      member.cookie(),
    ]) {
      expect(JSON.stringify(audit).includes(hidden)).toBe(false)
    }
  }
  const stored = JSON.stringify(db.prepare('SELECT * FROM admin_audit').all())
  expect(stored.includes(proof().reason)).toBe(false)
  expect(stored.includes(ownerLogin.password)).toBe(false)
}, 40_000)

it('临时委派按服务端时间到期，记住登录不会延长权限，过期记录可以重新授权', async () => {
  const now = Date.now()
  const time = vi.spyOn(Date, 'now').mockReturnValue(now)
  const expires = now + 60_000
  await owner.call(save, { ...change(), permissions: ['overview'], expires })
  await member.call('/api/login', { ...memberLogin, remember: true })
  expect((await member.state()).user).toMatchObject({
    admin: true,
    role: 'admin',
    permissions: ['overview'],
    expires,
  })
  await member.call('/api/admin/traffic', {})
  await member.call('/api/admin/users', {}, 403)
  await app.restart()
  time.mockReturnValue(expires - 1)
  expect((await member.call('/api/admin/overview', {})).topUsers).toEqual([])
  time.mockReturnValue(expires)
  await member.call('/api/admin/overview', {}, 401)
  expect(await member.state()).toBeNull()
  await member.call('/api/login', memberLogin)
  expect((await member.state()).user).toMatchObject({
    role: 'user',
    admin: false,
    permissions: [],
    expires: null,
  })
  await member.call('/api/admin/overview', {}, 403)
  expect(await owner.call(detail, { userId })).toMatchObject({ role: 'user', expires, version: 1 })
  expect((await owner.call('/api/admin/users', { role: 'admin' })).total).toBe(1)
  expect((await owner.call('/api/admin/users', { role: 'user' })).items[0].id).toBe(userId)
  await owner.call(save, change(1))
  expect(await member.state()).toBeNull()
  await member.call('/api/login', memberLogin)
  expect((await member.state()).user).toMatchObject({ role: 'admin', expires: null })
}, 30_000)

it('仅超级管理员能委派，校验目标、额外字段、权限依赖、时间和并发版本', async () => {
  for (const patch of [
    { owner: ownerId },
    { actor: ownerId },
    { role: 'owner' },
    { userId: 'invalid' },
    { version: -1 },
    { permissions: [] },
    { permissions: ['users', 'users'] },
    { permissions: ['owner'] },
    { permissions: ['smtp'] },
    { permissions: ['notes'] },
    { permissions: ['cdk'] },
    { reason: ' ' },
    { reason: 'x'.repeat(201) },
    { expires: 1.25 },
    { expires: 0 },
    { expires: Date.now() - 1 },
    { expires: 253402300800000 },
  ])
    await owner.call(save, { ...change(), ...patch }, 400)
  await owner.call(save, { ...change(), userId: ownerId }, 403)
  await owner.call(remove, { ...proof(), userId: ownerId }, 403)
  await owner.call(save, { ...change(), userId: id() }, 404)
  await owner.call(remove, proof(), 409)
  await owner.call(remove, { ...proof(), permissions: [] }, 400)
  const writes = await Promise.all(
    [0, 1].map(() =>
      fetch(app.base + save, {
        method: 'POST',
        headers: { cookie: owner.cookie(), 'Content-Type': 'application/json', 'X-RouterAPI': '1' },
        body: JSON.stringify({ ...change(), permissions: adminPermissions }),
      }),
    ),
  )
  expect(writes.map((res) => res.status).sort()).toEqual([200, 409])
  for (const response of writes) await response.text()
  await member.call('/api/login', memberLogin)
  expect((await member.state()).user.role).toBe('admin')
  await member.call('/api/smtp/test', {}, 403)
  for (const path of [save, remove, list, detail]) await member.call(path, {}, 403)
  expect(await owner.call('/api/admin/audit', { action: 'grant-admin' })).toMatchObject({
    total: 1,
  })
}, 30_000)

it('超级管理员开通两步验证后，授权和撤销均需新的验证码', async () => {
  const setup = await owner.call('/api/totp/start', { password: ownerLogin.password })
  const generator = URI.parse(setup.uri)
  if (!(generator instanceof TOTP)) throw Error('无效的验证器类型')
  const now = Date.now()
  const time = vi.spyOn(Date, 'now').mockReturnValue(now)
  const code = generator.generate({ timestamp: now })
  await owner.call('/api/totp/confirm', { code })
  await owner.call(save, change(), 401)
  await owner.call(save, { ...change(), otp: code }, 401)
  time.mockReturnValue(now + 60000)
  const fresh = generator.generate({ timestamp: Date.now() })
  await owner.call(save, { ...change(), otp: fresh })
  await owner.call(remove, { ...proof(1), otp: fresh }, 401)
  expect((await owner.call(detail, { userId })).role).toBe('admin')
  time.mockReturnValue(now + 120000)
  await owner.call(remove, { ...proof(1), otp: generator.generate({ timestamp: Date.now() }) })
  expect((await owner.call(detail, { userId })).role).toBe('user')
}, 30_000)

it('第一阶段实例升级只认原始管理员，保留既有会话和无变更摘要的历史审计', async () => {
  await owner.call('/api/admin/users', {})
  db.exec(`DELETE FROM meta WHERE name='instance-owner';
    DROP TABLE admin_grants; DROP TABLE resource_quotas;
    ALTER TABLE admin_audit DROP COLUMN details;`)
  await app.restart()
  expect((await owner.state()).user.role).toBe('owner')
  expect((await member.state()).user.role).toBe('user')
  expect((await owner.call('/api/admin/audit', {})).items[0].details).toBeNull()
  await owner.call(save, change())
  await app.restart()
  await member.call('/api/login', memberLogin)
  expect((await member.state()).user.role).toBe('admin')
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
}, 30_000)
