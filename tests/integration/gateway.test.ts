import { expect, it } from 'vitest'
import { gzipSync } from 'node:zlib'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixture } from './fixture'
import { client } from './client'

it('通过认证 SOCKS5H 和 TLS 质检、轮询、跟随前序响应、流式计量、账号隔离与撤销', async () => {
  const app = await fixture()
  try {
    const { call, state } = client(app.base)
    const owner = { email: 'owner@example.com', password: 'test-password' }
    await call('/api/register', owner)
    const line = {
      host: '127.0.0.1',
      port: app.proxyPort,
      username: 'test-user',
      password: 'test-proxy',
    }
    await call('/api/lines/check', { ...line, port: 1 }, 403)
    await call('/api/lines/check', { ...line, password: 'invalid' }, 502)
    const probe = await call('/api/lines/check', line)
    expect(probe.exitIp).toBe('203.0.113.37')
    const { id: lineId } = await call('/api/lines/create', {
      name: 'test',
      ticket: probe.ticket,
      note: '',
    })
    const add = async (name: string, status = 200) => {
      const { ticket } = await call('/api/accounts/discover', { token: 'fixture-' + name, lineId })
      return (
        await call(
          '/api/accounts/create',
          { confirm: true, ticket, name, model: 'test-model' },
          status,
        )
      ).id
    }
    await add('bad', 422)
    expect((await state()).accounts).toHaveLength(0)
    const first = await add('first')
    const second = await add('second')
    await call('/api/lines/delete', { id: lineId }, 409)
    const { id: gatewayId, value } = await call('/api/keys/create', { name: 'laptop' })
    const api = (input?: object, key = value) =>
      fetch(app.base + (input ? '/v1/responses' : '/v1/models'), {
        method: input ? 'POST' : 'GET',
        headers: {
          Authorization: 'Bearer ' + key,
          'Content-Type': 'application/json',
          'Content-Encoding': 'gzip',
        },
        body: input
          ? new Uint8Array(
              gzipSync(JSON.stringify({ model: 'test-model', input: 'private text', ...input })),
            )
          : undefined,
      })
    expect((await (await api()).json()).data).toHaveLength(2)
    expect((await api({}, 'demo-only-forged')).status).toBe(401)
    const initial = await (await api({})).json()
    expect(app.calls.at(-1)?.identity).toBe('fixture-first')
    const streamed = await (await api({ stream: true })).text()
    expect(streamed).toContain('response.completed')
    expect(app.calls.at(-1)?.identity).toBe('fixture-second')
    expect((await api({ previous_response_id: initial.id })).status).toBe(200)
    expect(app.calls.at(-1)?.identity).toBe('fixture-first')
    let w = await state()
    expect(w.history[1]).toMatchObject({
      stream: true,
      input: 12,
      output: 5,
      cached: 3,
      status: 200,
      cost: 0.000061,
    })
    const cut = await api({ stream: true, input: 'cut' })
    expect(await cut.text()).toContain('incomplete_stream')
    expect((await state()).history[0].status).toBe(502)
    const guest = client(app.base)
    await guest.call('/api/register', {
      email: 'guest@example.com',
      password: 'another-test',
      invite: w.invite,
    })
    await guest.call('/api/keys/reveal', { id: gatewayId }, 404)
    await guest.call('/api/accounts/delete', { id: first }, 404)
    const guestKey = await guest.call('/api/keys/create', { name: 'laptop' })
    expect((await api({}, guestKey.value)).status).toBe(503)
    expect((await guest.state()).history).toEqual([])
    await call('/api/accounts/pause', { id: first })
    expect((await api({ previous_response_id: initial.id })).status).toBe(409)
    await call('/api/accounts/resume', { id: first })
    app.failures.set('fixture-first', 401)
    await api({})
    await api({})
    w = await state()
    expect(w.accounts.find((a) => a.id === first)?.status).toBe('掉授权')
    expect(app.calls.at(-1)?.identity).toBe('fixture-second')
    expect(app.targets).toContain('exit.test')
    expect(app.targets).toContain('upstream.test')
    await app.restart()
    expect((await state()).keys).toHaveLength(1)
    expect((await api({})).status).toBe(200)
    expect(JSON.stringify(w)).not.toContain('fixture-first')
    const bytes = readFileSync(join(app.dir, 'workspace.db'))
    for (const secret of ['fixture-first', owner.password, line.password, value, 'private text'])
      expect(bytes.includes(secret)).toBe(false)
    await call('/api/accounts/pause', { id: second })
    expect((await api({})).status).toBe(503)
    await call('/api/keys/disable', { id: gatewayId })
    expect((await api()).status).toBe(401)
  } finally {
    await app.close()
  }
}, 30000)
