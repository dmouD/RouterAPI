import {
  test as base,
  expect,
  request,
  type APIRequestContext,
  type Locator,
  type Page,
} from '@playwright/test'
import { randomUUID } from 'node:crypto'
import type { fixture } from '../integration/fixture'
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

type Member = { email: string; password: string }
type Instance = { admin: APIRequestContext; invitation: string }

async function withAdmin(baseURL: string | undefined, use: (value: Instance) => Promise<void>) {
  const admin = await request.newContext({ baseURL })
  try {
    const first = (await state(admin)).first
    await post(admin, first ? 'register' : 'login', {
      email: 'admin@example.org',
      password: 'fixture-password',
    })
    await use({ admin, invitation: (await state(admin)).workspace!.invite })
  } finally {
    await admin.dispose()
  }
}

async function registerMember(
  { page, instance }: { page: Page; instance: Instance },
  use: (value: Member) => Promise<void>,
) {
  const member = { email: randomUUID() + '@example.org', password: 'member-password' }
  await post(page.request, 'register', { ...member, invite: instance.invitation })
  await use(member)
}

// 管理员只负责在本机测试实例准备成员与委派。每个工作进程独立登录，避免每条用例反复切换浏览器身份。
export const test = base.extend<{ member: Member }, { instance: Instance }>({
  instance: [
    async ({}, use, workerInfo) => withAdmin(workerInfo.project.use.baseURL, use),
    { scope: 'worker' },
  ],
  member: [registerMember, { auto: true }],
})

// 后台密集导航与授权用例各用独立实例，避免页面请求和顶栏轮询耗尽其他用例的管理限额。
export const adminTest = base.extend<{
  app: Awaited<ReturnType<typeof fixture>>
  instance: Instance
  member: Member
}>({
  app: async ({}, use) => {
    const { fixture } = await import('../integration/fixture')
    const app = await fixture(0, { serveUI: true })
    try {
      await use(app)
    } finally {
      await app.close()
    }
  },
  baseURL: async ({ app }, use) => use(app.base),
  instance: async ({ app }, use) => withAdmin(app.base, use),
  member: [registerMember, { auto: true }],
})
export { expect }

export async function chooseOption(
  control: Locator,
  target: string | { label?: string; index?: number },
) {
  const page = control.page()
  await control.click()
  const menus = page.locator('.dropdown:has([role="listbox"]):visible')
  const menu = menus.last()
  await expect(menu).toBeVisible()
  let option: Locator
  if (typeof target === 'string') {
    option = menu.locator(`[role="option"][data-value=${JSON.stringify(target)}]`)
    if (!(await option.count())) {
      option = menu.getByRole('option', { name: target, exact: true })
    }
  } else if (target.label !== undefined) {
    option = menu.getByRole('option', { name: target.label, exact: true })
    if (!(await option.count())) option = menu.getByRole('option', { name: target.label })
  } else {
    option = menu.getByRole('option').nth(target.index ?? 0)
  }
  await expect(option.first()).toBeVisible()
  await option.first().click()
  await expect(menus).toHaveCount(0)
}

export async function optionTexts(control: Locator) {
  const page = control.page()
  await control.click()
  const menus = page.locator('.dropdown:has([role="listbox"]):visible')
  const menu = menus.last()
  await expect(menu).toBeVisible()
  const labels = await menu.getByRole('option').allInnerTexts()
  await page.keyboard.press('Escape')
  await expect(menus).toHaveCount(0)
  return labels.map((text) => text.trim())
}

export const proxyAddress = 'socks5h://test-user:test-proxy@127.0.0.1:4179'
export async function provision(client: APIRequestContext, name = '本机测试', proxyPort = 4179) {
  const probe = await post(client, 'lines/check', {
    host: '127.0.0.1',
    port: proxyPort,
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
