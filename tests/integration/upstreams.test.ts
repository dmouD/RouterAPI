import { expect, it } from 'vitest'
import { Store } from '../../server/store'
import { client, provision } from './client'
import { fixture } from './fixture'

const channel = { scope: 'api', upstreamId: 'new-api', name: '兼容网关' }
const account = { name: '兼容账号', confirm: true, model: 'new-model' }
const catalog = ['test-model', 'new-model']

it('指定上游经 SOCKS5H 完成授权、质检、刷新、重新授权及网关调用，重启后仍绑定原地址', async () => {
  const app = await fixture(0, { secondUpstream: true })
  try {
    const { call, lineId, state, key } = await provision(app)
    const { id: channelId } = await call('/api/channels/create', channel)
    const discover = { channelId, lineId, token: 'fixture-third-party' }
    const start = app.targets.length
    const { ticket, models } = await call('/api/accounts/discover', discover)
    expect(models).toEqual(catalog)
    const { id } = await call('/api/accounts/create', { ticket, ...account })
    const saved = await state()
    expect(saved.upstreams).toContainEqual({ id: 'new-api', name: 'New API', host: 'new-api.test' })
    expect(saved.accounts.find((a) => a.id === id)).toMatchObject({ models: catalog, channelId })
    expect(saved.history[0]).toMatchObject({
      task: '模型质检',
      channelId,
      channelName: channel.name,
    })
    expect(JSON.stringify(saved)).not.toMatch(/fixture-third-party|\/gateway\/v1/)
    await call('/api/accounts/check', { id, confirm: true })
    expect(app.targets.slice(start)).toEqual(Array(4).fill('new-api.test'))
    expect(app.secondaryCalls.map((entry) => entry.url)).toEqual([
      '/gateway/v1/models',
      '/gateway/v1/responses',
      '/gateway/v1/models',
      '/gateway/v1/responses',
    ])
    expect(await call('/api/accounts/catalog', {})).toEqual({ failed: 0 })
    expect(app.calls.at(-1)).toEqual({ url: '/v1/models', identity: 'fixture-main' })
    expect(app.secondaryCalls.at(-1)).toEqual({
      url: '/gateway/v1/models',
      identity: discover.token,
    })

    const updated = await call('/api/accounts/discover', {
      ...discover,
      token: 'fixture-replaced',
      replace: id,
    })
    const replace = {
      ...account,
      model: 'test-model',
      ticket: updated.ticket,
      channelId,
      replace: id,
    }
    expect(await call('/api/accounts/create', replace)).toEqual({ id })
    expect((await state()).history[0]).toMatchObject({ model: 'test-model', channelId, cost: null })
    const restricted = await call('/api/keys/create', { name: '受限密钥', channelIds: [channelId] })
    await app.restart()
    const gatewayModels = async (value: string) => {
      const res = await fetch(app.base + '/v1/models', {
        headers: { Authorization: 'Bearer ' + value },
      })
      expect(res.status).toBe(200)
      const data: { id: string }[] = (await res.json()).data
      return data.map((model) => model.id).sort()
    }
    expect(await gatewayModels(key.value)).toEqual(['other-model', 'test-model'])
    expect(await gatewayModels(restricted.value)).toEqual([...catalog].sort())
    const res = await fetch(app.base + '/v1/responses', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + restricted.value, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'test-model', input: 'hello' }),
    })
    expect(res.status).toBe(200)
    expect((await res.json()).status).toBe('completed')
    expect(app.secondaryCalls.at(-1)).toEqual({
      url: '/gateway/v1/responses',
      identity: 'fixture-replaced',
    })
    expect(app.calls.every((entry) => !entry.identity || entry.identity === 'fixture-main')).toBe(
      true,
    )
    expect((await state()).history[0]).toMatchObject({
      channelId,
      channelName: channel.name,
      cost: null,
    })
    expect(
      () =>
        new Store({
          ...app.config,
          upstreams: [{ id: 'new-api', name: 'New API', url: 'https://new-api.test/changed/v1' }],
        }),
    ).toThrow('上游地址已移除或更改')
    expect(() => new Store({ ...app.config, upstreams: [] })).toThrow('上游地址已移除或更改')
  } finally {
    await app.close()
  }
}, 20000)

it('授权票据隔离用户、账号和渠道，上游变化、渠道停用或凭据跨渠道时不发起请求', async () => {
  const app = await fixture(0, { secondUpstream: true, secondaryBasePath: '/tenant/api' })
  try {
    const { call, lineId, line, state, accountId } = await provision(app)
    const { id: channelId } = await call('/api/channels/create', {
      ...channel,
      models: ['test-model'],
    })
    const sibling = await call('/api/channels/create', { ...channel, name: '另一渠道' })
    const guest = client(app.base)
    await guest.call('/api/register', {
      email: 'guest@example.org',
      password: 'anonymous-test',
      invite: (await state()).invite,
    })
    const checked = await guest.call('/api/lines/check', line)
    const ownLine = await guest.call('/api/lines/create', {
      name: 'guest',
      ticket: checked.ticket,
      note: '',
    })
    const discover = { lineId, token: 'fixture-external', channelId }
    const before = app.targets.length
    await guest.call('/api/accounts/discover', { ...discover, lineId: ownLine.id }, 404)
    await call('/api/accounts/discover', { ...discover, channelId: 'default-chatgpt' }, 404)
    await call('/api/accounts/discover', { ...discover, url: app.config.upstream }, 400)
    await call('/api/accounts/discover', { ...discover, token: 'fixture-main' }, 409)
    await call('/api/accounts/discover', { ...discover, replace: accountId }, 409)
    await call('/api/channels/move', { id: channelId, accountId, confirm: true }, 409)
    expect(app.targets).toHaveLength(before)

    const { ticket } = await call('/api/accounts/discover', discover)
    const create = { ...account, ticket, channelId }
    await guest.call('/api/accounts/create', create, 409)
    await call('/api/accounts/create', { ...create, upstreamId: 'default' }, 400)
    await call('/api/accounts/create', { ...create, channelId: sibling.id }, 409)
    await call('/api/accounts/create', { ...create, replace: accountId }, 409)
    const configured = app.config.upstreams
    app.config.upstreams = [{ id: 'new-api', name: 'New API', url: app.config.upstream }]
    await call('/api/accounts/create', create, 409)
    app.config.upstreams = configured
    expect(app.targets).toHaveLength(before + 1)

    const { id } = await call('/api/accounts/create', create)
    expect(app.secondaryCalls.map((entry) => entry.url)).toEqual([
      '/tenant/api/models',
      '/tenant/api/responses',
    ])
    const stale = await call('/api/accounts/discover', { ...discover, replace: id })
    const fresh = await call('/api/accounts/discover', { ...discover, replace: id })
    await call('/api/accounts/create', { ...create, ticket: fresh.ticket, replace: id })
    const pending = await call('/api/accounts/discover', { ...discover, replace: id })
    const replacement = { ...create, ticket: pending.ticket }
    const checkpoint = app.targets.length
    await call('/api/accounts/create', { ...create, ticket: stale.ticket, replace: id }, 409)
    await call('/api/accounts/create', replacement, 409)
    await call('/api/channels/move', { id: sibling.id, accountId: id, confirm: true })
    await call('/api/accounts/create', { ...replacement, replace: id }, 409)
    await call('/api/channels/move', { id: channelId, accountId: id, confirm: true })
    await call('/api/channels/toggle', { id: channelId, enabled: false, confirm: true })
    await call('/api/accounts/create', { ...replacement, replace: id }, 409)
    await call('/api/accounts/discover', discover, 409)
    await call('/api/accounts/check', { id, confirm: true }, 409)
    expect(app.targets).toHaveLength(checkpoint)
    expect(await call('/api/accounts/catalog', {})).toEqual({ failed: 0 })
    expect(app.targets.slice(checkpoint)).toEqual(['upstream.test'])
  } finally {
    await app.close()
  }
}, 20000)
