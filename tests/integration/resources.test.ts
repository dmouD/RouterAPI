import { expect, it } from 'vitest'
import { fixture } from './fixture'
import { client, provision } from './client'
import { Store, random } from '../../server/store'

it('线路验证票据限定用户且只能使用一次，默认线路、绑定保护、认证失败及删除', async () => {
  const app = await fixture()
  try {
    const { call, state, line, lineId, accountId } = await provision(app)
    const guest = client(app.base)
    await guest.call('/api/register', {
      email: 'guest@example.org',
      password: 'anonymous-test',
      invite: (await state()).invite,
    })
    const probe = await call('/api/lines/check', line)
    const second = { ticket: probe.ticket, name: 'second', note: 'fixed' }
    await guest.call('/api/lines/create', second, 409)
    const saved = await call('/api/lines/create', second)
    await call('/api/lines/create', second, 409)
    await call('/api/lines/default', { id: saved.id })
    expect((await state()).lines[0].id).toBe(saved.id)
    expect((await state()).accounts[0].lineId).toBe(lineId)
    await call('/api/lines/delete', { id: saved.id })
    expect((await state()).lines[0].id).toBe(lineId)
    const allowed = app.config.trustedProxies
    app.config.trustedProxies = []
    await call('/api/lines/recheck', { id: lineId }, 403)
    expect((await state()).lines[0].healthy).toBe(false)
    app.config.trustedProxies = allowed
    await call('/api/lines/recheck', { id: lineId })
    expect((await state()).lines[0].healthy).toBe(true)
    await call('/api/accounts/discover', { lineId, token: 'invalid-sample' }, 401)
    await call('/api/accounts/delete', { id: accountId })
    await call('/api/lines/delete', { id: lineId })
    expect((await state()).lines).toHaveLength(0)
  } finally {
    await app.close()
  }
}, 15000)

it('重授权前验证目录、查重与付费确认，更新限额、标签和到期提醒', async () => {
  const app = await fixture()
  try {
    const { state, call, lineId, accountId } = await provision(app)
    const first = (await state()).accounts[0]
    expect(first.samples).toMatchObject([
      { model: 'test-model', requests: 60, requestsLeft: 38, tokens: 12000, tokensLeft: 9500 },
    ])
    const edit = { id: accountId, name: 'edited', plan: 'TEAM', expires: '2027-01-01' }
    await call('/api/accounts/edit', { ...edit, expires: '2027-02-30' }, 400)
    await call('/api/accounts/edit', edit)
    const { ticket } = await call('/api/accounts/discover', { lineId, token: 'fixture-new' })
    const before = app.calls.length
    const input = { name: 'edited', plan: 'TEAM', ticket, model: 'other-model', replace: accountId }
    await call('/api/accounts/create', input, 400)
    await call('/api/accounts/create', { ...input, model: 'missing', confirm: true }, 400)
    await call('/api/accounts/create', { ...input, replace: undefined, confirm: true }, 409)
    expect(app.calls.length).toBe(before)
    await call('/api/accounts/create', { ...input, confirm: true })
    expect((await state()).accounts).toMatchObject([
      { ...edit, samples: [{ model: 'other-model' }] },
    ])
    expect(app.calls.at(-1)?.identity).toBe('fixture-new')
    await call('/api/accounts/create', { ...input, confirm: true }, 409)
    await call('/api/accounts/pause', { id: accountId })
    const count = app.calls.length
    await call('/api/accounts/catalog', {})
    expect(app.calls.length).toBe(count)
    await call('/api/accounts/check', { id: accountId, confirm: true })
    expect((await state()).accounts[0].status).toBe('正常')
    expect(() => new Store({ ...app.config, upstream: 'https://other.test/v1' })).toThrow(
      '上游地址绑定',
    )
    expect(() => new Store({ ...app.config, masterKey: random() })).toThrow('原主密钥')
  } finally {
    await app.close()
  }
}, 15000)

it('邀请奖励与首次通过质检联动，更新日志只展示汇总和自己的选择', async () => {
  const app = await fixture()
  try {
    const owner = client(app.base)
    await owner.call('/api/register', { email: 'inviter@example.org', password: 'first-owner' })
    const guest = client(app.base)
    await guest.call('/api/register', {
      email: 'invited@example.org',
      password: 'invited-test',
      invite: (await owner.state()).invite,
    })
    const probe = await guest.call('/api/lines/check', {
      host: '127.0.0.1',
      port: app.proxyPort,
      username: 'test-user',
      password: 'test-proxy',
    })
    const { id: lineId } = await guest.call('/api/lines/create', {
      name: 'demo',
      ticket: probe.ticket,
      note: '',
    })
    for (const name of ['one', 'two']) {
      const { ticket } = await guest.call('/api/accounts/discover', {
        lineId,
        token: 'fixture-' + name,
      })
      await guest.call('/api/accounts/create', { name, ticket, model: 'test-model', confirm: true })
      expect((await owner.state()).user.limit).toBe(12)
    }
    const vote = { version: '0.2.0', reaction: '👍', selected: true }
    await owner.call('/api/releases/react', vote)
    await owner.call('/api/releases/react', vote)
    expect((await guest.state()).reactions).toEqual([{ ...vote, count: 1, selected: false }])
    await guest.call('/api/releases/react', vote)
    await guest.call('/api/tutorial/watch', {})
    await guest.call('/api/tutorial/watch', {})
    await app.restart()
    expect((await owner.state()).reactions).toEqual([{ ...vote, count: 2 }])
    expect((await owner.state()).views).toBe(1)
    expect((await owner.state()).accounts).toHaveLength(0)
  } finally {
    await app.close()
  }
}, 15000)
