import { expect } from 'vitest'
import type { Session } from '../../src/lib/workspace'
import type { fixture } from './fixture'

export function client(base: string) {
  let cookie = ''
  async function call(path: string, body?: unknown, status = 200) {
    const res = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: { Cookie: cookie, 'X-RouterApi': '1', 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    const set = res.headers.get('set-cookie')
    if (set) cookie = set.split(';')[0]
    const result = await res.json()
    expect(res.status, path + ' ' + result.error?.message).toBe(status)
    return result
  }
  return {
    call,
    cookie: () => cookie,
    state: async () => ((await call('/api/session')) as Session).workspace!,
  }
}

export async function provision(app: Awaited<ReturnType<typeof fixture>>, name = 'main') {
  const member = client(app.base)
  const { call } = member
  await call('/api/register', { email: 'member@example.com', password: 'test-member' })
  const line = {
    host: '127.0.0.1',
    port: app.proxyPort,
    username: 'test-user',
    password: 'test-proxy',
  }
  const checked = await call('/api/lines/check', line)
  const { id: lineId } = await call('/api/lines/create', {
    name: 'first',
    ticket: checked.ticket,
    note: '',
  })
  const { ticket } = await call('/api/accounts/discover', { token: 'fixture-' + name, lineId })
  const { id: accountId } = await call('/api/accounts/create', {
    ticket,
    model: 'test-model',
    name,
    confirm: true,
  })
  const key = await call('/api/keys/create', { name: 'test' })
  return { ...member, line, lineId, accountId, key }
}
