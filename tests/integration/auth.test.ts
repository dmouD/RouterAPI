import { expect, it, vi } from 'vitest'
import { URI, TOTP } from 'otpauth'
import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixture } from './fixture'
import { client } from './client'

it('管理员初始化、CDK 单次使用、失效邀请、用户隔离和会话注销', async () => {
  const app = await fixture()
  try {
    const admin = client(app.base)
    const owner = { email: 'Admin@example.org', password: 'fixture-admin' }
    expect(await admin.call('/api/session')).toMatchObject({ first: true, workspace: null })
    const response = await fetch(app.base + '/api/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-RouterAPI': '1' },
      body: JSON.stringify({ ...owner, remember: true }),
    })
    expect(response.status).toBe(200)
    const header = response.headers.get('set-cookie')!
    for (const part of ['HttpOnly', 'SameSite=Lax', 'Max-Age=2592000'])
      expect(header.includes(part)).toBe(true)
    await admin.call('/api/login', owner)
    const user = await admin.state()
    expect(user.user).toMatchObject({ admin: true, email: 'admin@example.org', limit: 10 })
    const guest = client(app.base)
    const other = { email: 'member@example.org', password: 'fixture-guest' }
    await guest.call('/api/register', other, 400)
    await guest.call('/api/cdk', {}, 401)
    const { value } = await admin.call('/api/cdk', {})
    await guest.call('/api/register', { ...other, cdk: value })
    await guest.call('/api/cdk', {}, 403)
    await guest.call('/api/logout', {})
    expect((await guest.call('/api/session')).workspace).toBeNull()
    await guest.call('/api/register', { ...other, email: 'third@example.org', cdk: value }, 400)
    await admin.call('/api/invite/reset', {})
    await guest.call(
      '/api/register',
      { ...other, email: 'third@example.org', invite: user.invite },
      400,
    )
    await guest.call('/api/register', {
      ...other,
      email: 'third@example.org',
      invite: (await admin.state()).invite,
    })
    expect((await admin.state()).guests).toMatchObject([
      { email: 't***@example.org', active: false },
    ])
    const cookie = guest.cookie()
    await guest.call('/api/logout', {})
    const expired = await fetch(app.base + '/api/session', { headers: { cookie } })
    expect((await expired.json()).workspace).toBeNull()
    await guest.call('/api/login', { ...other, password: 'wrong' }, 401)
    await guest.call('/api/login', other)
    await guest.call('/api/password', { password: other.password, next: 'fixture-next' })
    expect((await guest.call('/api/session')).workspace).toBeNull()
    await guest.call('/api/login', other, 401)
    await guest.call('/api/login', { ...other, password: 'fixture-next' })
    expect((await guest.state()).user.admin).toBe(false)
    for (const file of ['master.key', 'workspace.db']) {
      const stat = lstatSync(join(app.dir, file))
      expect(stat.isFile()).toBe(true)
      expect(stat.size).toBeGreaterThan(0)
      // Windows 的 mode 位无法反映 ACL，仅在 POSIX 系统校验组和其他用户的权限。
      if (process.platform !== 'win32') expect(stat.mode & 0o077).toBe(0)
    }
    const bytes = readFileSync(join(app.dir, 'workspace.db-wal'))
    for (const secret of [owner.password, other.password, value, cookie.split('=')[1]])
      expect(bytes.includes(secret)).toBe(false)
  } finally {
    await app.close()
  }
}, 20000)

it('两步验证限制为当前会话确认，动态码不能重用，其他设备会退出', async () => {
  const app = await fixture()
  try {
    const a = client(app.base),
      b = client(app.base)
    const identity = { email: 'test@example.org', password: 'fixture-pw' }
    await a.call('/api/register', identity)
    await b.call('/api/login', identity)
    const setup = await a.call('/api/totp/start', { password: identity.password })
    const generator = URI.parse(setup.uri)
    expect(generator).toBeInstanceOf(TOTP)
    if (!(generator instanceof TOTP)) throw Error('无效的验证器类型')
    const code = generator.generate()
    await b.call('/api/totp/confirm', { code }, 400)
    await a.call('/api/totp/confirm', { code })
    expect((await a.state()).user.totp).toBe(true)
    expect((await b.call('/api/session')).workspace).toBeNull()
    expect(JSON.stringify(await a.state()).includes(setup.secret)).toBe(false)
    await app.restart()
    await b.call('/api/login', identity, 401)
    await b.call('/api/login', { ...identity, otp: code }, 401)
    const fresh = generator.generate({ timestamp: Date.now() + 30000 })
    await b.call('/api/login', { ...identity, otp: fresh })
    expect((await b.state()).user.totp).toBe(true)
    await b.call('/api/totp/disable', { password: identity.password, otp: fresh }, 401)
    expect((await b.state()).user.totp).toBe(true)
    const future = Date.now() + 90000
    const clock = vi.spyOn(Date, 'now').mockReturnValue(future)
    try {
      await b.call('/api/totp/disable', {
        password: identity.password,
        otp: generator.generate({ timestamp: future }),
      })
      expect((await b.state()).user.totp).toBe(false)
      expect((await a.call('/api/session')).workspace).toBeNull()
    } finally {
      clock.mockRestore()
    }
  } finally {
    await app.close()
  }
}, 15000)

it('拒绝无来源校验、跨站写入和未登录操作，敏感响应禁止缓存', async () => {
  const app = await fixture()
  try {
    const res = await fetch(app.base + '/api/session')
    expect(res.headers.get('cache-control')).toBe('no-store')
    for (const headers of [
      new Headers(),
      new Headers({ 'X-RouterAPI': '1', Origin: 'https://evil.example' }),
    ]) {
      headers.set('Content-Type', 'application/json')
      const attempt = await fetch(app.base + '/api/register', {
        method: 'POST',
        headers,
        body: '{}',
      })
      expect(attempt.status).toBe(403)
    }
    await client(app.base).call('/api/keys/create', { name: 'invalid' }, 401)
    expect(app.calls).toHaveLength(0)
  } finally {
    await app.close()
  }
})
