import { test as base, expect, request, type APIRequestContext } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import type { Session } from '../../src/lib/workspace'

export async function post(client: APIRequestContext, path: string, data: object = {}) {
  const res = await client.post('/api/' + path, { headers: { 'X-RouterAPI': '1' }, data })
  expect(res.status(), path).toBe(200)
  return res.json()
}
export async function state(client: APIRequestContext) {
  const session: Session = await (await client.get('/api/session')).json()
  return session
}
let invitation = ''
export const test = base.extend<{ member: { email: string; password: string } }>({
  member: [
    async ({ page, baseURL }, use) => {
      if (!invitation) {
        const admin = await request.newContext({ baseURL })
        const first = (await state(admin)).first
        await post(admin, first ? 'register' : 'login', {
          email: 'admin@example.org',
          password: 'fixture-password',
        })
        invitation = (await state(admin)).workspace!.invite
        await admin.dispose()
      }
      const member = { email: randomUUID() + '@example.org', password: 'member-password' }
      await post(page.request, 'register', { ...member, invite: invitation })
      await use(member)
    },
    { auto: true },
  ],
})
export { expect }

export const proxyAddress = 'socks5h://test-user:test-proxy@127.0.0.1:4179'
export async function provision(client: APIRequestContext, name = '本机测试') {
  const probe = await post(client, 'lines/check', {
    host: '127.0.0.1',
    port: 4179,
    username: 'test-user',
    password: 'test-proxy',
  })
  const line = await post(client, 'lines/create', { ticket: probe.ticket, name, note: '' })
  const discovered = await post(client, 'accounts/discover', {
    lineId: line.id,
    token: 'fixture-' + randomUUID(),
  })
  const account = await post(client, 'accounts/create', {
    ticket: discovered.ticket,
    model: 'test-model',
    name,
    confirm: true,
  })
  const key = await post(client, 'keys/create', { name })
  return { account, line, key }
}
