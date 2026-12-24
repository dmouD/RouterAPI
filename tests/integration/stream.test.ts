import { it, expect } from 'vitest'
import { fixture } from './fixture'
import { provision } from './client'
import { zstdCompressSync } from 'node:zlib'

it('完成事件后立即收尾，流中断或客户端断开不会在另一账号重放', async () => {
  const app = await fixture()
  try {
    const { call, state, key, lineId } = await provision(app)
    const { ticket } = await call('/api/accounts/discover', { token: 'fixture-backup', lineId })
    await call('/api/accounts/create', {
      ticket,
      name: 'backup',
      model: 'test-model',
      confirm: true,
    })
    const send = (input: string, signal = AbortSignal.timeout(3000)) =>
      fetch(app.base + '/v1/responses', {
        method: 'POST',
        signal,
        headers: {
          'Content-Type': 'application/json',
          'Content-Encoding': 'zstd',
          Authorization: 'Bearer ' + key.value,
        },
        body: new Uint8Array(
          zstdCompressSync(JSON.stringify({ model: 'test-model', input, stream: true })),
        ),
      })
    const before = app.calls.length
    const success = await send('keep-open')
    expect(await success.text()).toContain('response.completed')
    expect((await state()).history[0].status).toBe(200)
    const cut = await send('cut')
    expect(await cut.text()).toContain('incomplete_stream')
    expect((await state()).history[0].status).toBe(502)
    const incomplete = await send('incomplete')
    expect(await incomplete.text()).toContain('response.incomplete')
    expect((await state()).history[0]).toMatchObject({ status: 502, input: 12, output: 5 })
    const malformed = await send('invalid')
    expect(malformed.status).toBe(502)
    expect(await malformed.text()).not.toContain('incorrect')
    const controller = new AbortController()
    const pending = await send('stall', controller.signal)
    const reader = pending.body!.getReader()
    await reader.read()
    controller.abort()
    await expect.poll(async () => (await state()).history[0].status, { timeout: 2500 }).toBe(499)
    expect(app.calls.length - before).toBe(5)
  } finally {
    await app.close()
  }
}, 15000)

it('代理后的 TLS 链不受信任时不披露上游密钥，不会重试或明文直连', async () => {
  const app = await fixture()
  try {
    const { key, state } = await provision(app)
    const before = app.calls.length
    app.config.ca = ''
    const result = await fetch(app.base + '/v1/responses', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key.value, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'test-model', input: 'Hello' }),
    })
    expect(result.status).toBe(502)
    expect(await result.text()).not.toContain('fixture-main')
    expect(app.calls.length).toBe(before)
    expect((await state()).history[0].status).toBe(502)
  } finally {
    await app.close()
  }
}, 10000)
