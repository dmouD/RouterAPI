import type { BrowserContext, Page } from '@playwright/test'
import type { PlanState } from '../../src/lib/chatgpt'
import { simulatedCallback } from '../integration/plan-fixture'
import { expect, post, state, test, chooseOption } from './fixture'

test.use({ deviceScaleFactor: 2 })

async function addLine(page: Page, name = 'ISP-1 · Plus主力') {
  const { ticket } = await post(page.request, 'lines/check', {
    host: '127.0.0.1',
    port: 4179,
    username: 'test-user',
    password: 'test-proxy',
  })
  return post(page.request, 'lines/create', { ticket, name, note: '个人专用线路' })
}

// 在本机跳转前拦截，测试不向 OpenAI 或第三方发送请求。
async function simulate(context: BrowserContext, mode: string | string[] = 'success') {
  const attempts: ('new' | 'same' | 'other')[] = []
  let issued: string | null = null
  await context.route('https://**/*', (route) => route.abort())
  await context.route(/^http:\/\/127\.0\.0\.1:\d+\/auth\/start\?ticket=/, async (route) => {
    const response = await route.fetch({ maxRedirects: 0 })
    expect(response.status()).toBe(303)
    const url = new URL(response.headers().location)
    expect(url.origin + url.pathname).toBe('https://auth.openai.com/api/accounts/authorize')
    expect(url.searchParams.has('id_token_hint')).toBe(false)
    const client = url.searchParams.get('client_id')
    attempts.push(
      client === 'dynamic_agent_client' ? 'new' : issued && issued === client ? 'same' : 'other',
    )
    const outcome = Array.isArray(mode) ? mode.shift() : mode
    if (outcome === 'unavailable') {
      // 授权服务在自己的页面阻止继续，客户端没有任何回调可供读取。
      return route.fulfill({
        status: 200,
        contentType: 'text/plain; charset=utf-8',
        body: '所需权限不可用。',
      })
    }
    const callback = simulatedCallback(url, outcome)
    issued = callback.searchParams.get('client_id') ?? issued
    expect(callback.hostname).toBe('127.0.0.1')
    await route.fulfill({
      status: 303,
      headers: { Location: callback.href, 'Cache-Control': 'no-store' },
    })
  })
  return attempts
}

async function authorize(page: Page, button: string) {
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: button }).click()
  const popup = page.context().waitForEvent('page')
  await dialog.getByRole('link', { name: 'Continue with ChatGPT' }).click()
  const callback = await popup
  await expect(callback).toHaveURL(/\/api\/chatgpt\/received$/)
  await callback.close()
}

async function checkWidth(page: Page) {
  const { body, dialog } = await page.evaluate(() => {
    const dialog = document.querySelector('dialog')!
    return {
      body: document.documentElement.scrollWidth - innerWidth,
      dialog: dialog.scrollWidth - dialog.clientWidth,
    }
  })
  expect(body).toBeLessThanOrEqual(1)
  expect(dialog).toBeLessThanOrEqual(1)
}

test('号池内确认 ISP、独立浏览器主授权、核对管理权限并手动保存', async ({
  page,
  context,
  browser,
}, info) => {
  await context.grantPermissions(['clipboard-write', 'clipboard-read'])
  const line = await addLine(page)
  await page.goto('/accounts')
  const open = page.getByRole('button', { name: '添加账号', exact: true })
  const dialog = page.getByRole('dialog', { name: '连接 ChatGPT 账号' })
  await open.click()
  const checkbox = dialog.getByRole('checkbox')
  const next = dialog.getByRole('button', { name: /继续授权/ })
  await expect(dialog).toContainText('203.0.113.37 US')
  await expect(dialog).toContainText('已分配 0 个账号 · 可用 0 个')
  await expect(next).toBeDisabled()
  await checkbox.check()
  await expect(next).toBeEnabled()
  await expect(dialog.locator('[aria-current]')).toContainText('确认出口')
  await expect(dialog).toHaveCSS('width', '680px')
  await page.screenshot({
    path: info.outputPath('connection-exit.png'),
    mask: [page.locator('.profile small')],
  })
  await dialog.screenshot({ path: info.outputPath('exit-dialog.png') })
  await page.setViewportSize({ width: 785, height: 715 })
  await checkWidth(page)
  await page.screenshot({ path: info.outputPath('exit-reference.png') })
  await next.click()
  await expect(dialog.locator('[aria-current]')).toContainText('RouterCli 主授权')
  await expect(dialog.getByRole('heading', { name: /RouterCli 主授权/ })).toBeVisible()
  await expect(dialog).toContainText('在 OpenAI 核对应用名 RouterAPI')
  await expect(dialog).toContainText('已锁定')
  await expect(checkbox).not.toBeChecked()
  const generate = dialog.getByRole('button', { name: '生成 RouterCli 授权链接' })
  await expect(generate).toBeDisabled()
  await expect(dialog).toContainText('主授权进行中 · 连接窗口有效至')
  await dialog.evaluate((el) => {
    el.scrollTop = 60
  })
  await page.screenshot({ path: info.outputPath('primary-reference.png') })
  await page.setViewportSize({ width: 1440, height: 960 })
  await dialog.evaluate((el) => {
    el.scrollTop = 0
  })
  await dialog.screenshot({ path: info.outputPath('primary-dialog.png') })
  await dialog.getByRole('button', { name: '刷新进度' }).click()
  await checkbox.check()
  await generate.click()
  await dialog.getByRole('button', { name: '复制授权链接' }).click()
  await expect(dialog.getByText('已复制', { exact: true })).toBeVisible()
  const link = await page.evaluate(() => navigator.clipboard.readText())
  expect(/^http:\/\/127\.0\.0\.1:\d+\/auth\/start\?ticket=[0-9a-f]{32}$/.test(link)).toBe(true)
  const memory = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))
  expect(memory).not.toContain('ticket=')
  expect(memory).not.toMatch(/oaiapp_|fixture-access|fixture-renew|auth\/callback|code_verifier/)
  const separate = await browser.newContext()
  try {
    await simulate(separate)
    const other = await separate.newPage()
    await other.goto(link)
    await expect(other).toHaveURL(/\/api\/chatgpt\/received$/)
    await expect(other.locator('body')).toContainText('已收到回调，请返回 RouterAPI')
    await expect(other.locator('body')).toContainText('主授权需要单独核验')
    await expect(other.locator('body')).not.toContainText('person@example.org')
  } finally {
    await separate.close()
  }
  await expect(dialog.locator('[aria-current]')).toContainText('OS OAuth')
  await expect(dialog).toContainText('RouterCli 主授权已核验')
  await expect(dialog).toContainText('person@example.org')
  await expect(dialog).toContainText('待授权')
  await expect(dialog.getByRole('link', { name: '管理用量' })).toHaveAttribute(
    'href',
    'https://chatgpt.com/settings/usage',
  )
  expect((await post(page.request, 'chatgpt/status')).profiles).toEqual([])
  await dialog.screenshot({ path: info.outputPath('management-dialog.png') })
  await page.keyboard.press('Escape')
  await expect(dialog.getByRole('button', { name: '确认放弃' })).toBeVisible()
  await dialog.getByText('继续核对').click()
  await dialog.getByRole('button', { name: '仅保存主授权' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('.account-list')).toContainText('主授权已连接')
  await expect(page.locator('.account-list')).toContainText('OS OAuth 待授权')
  const outlet = '绑定 ISP · ISP-1 · Plus主力 · 203.0.113.37'
  await expect(page.locator('.account-list')).toContainText(outlet)
  expect((await post(page.request, 'chatgpt/status')).profiles[0].lineId).toBe(line.id)
  expect((await state(page.request)).workspace?.accounts).toEqual([])
  await page.reload()
  await page.getByRole('button', { name: '模型质检' }).click()
  const quality = page.getByRole('dialog', { name: 'ChatGPT 模型质检' })
  await expect(quality.getByRole('button', { name: '确认质检' })).toBeDisabled()
  await quality.getByRole('checkbox').check()
  await chooseOption(quality.getByLabel('质检模型'), 'second-model')
  await expect(quality.getByRole('checkbox')).not.toBeChecked()
  await quality.getByRole('checkbox').check()
  await quality.getByRole('button', { name: '确认质检' }).click()
  await expect(quality).toHaveCount(0)
  await expect(page.locator('.account-list')).toContainText('second-model · 质检通过')
  await expect(page.locator('.account-list')).toContainText('OS OAuth 待授权')
  await page.getByRole('button', { name: '重新授权' }).click()
  await expect(dialog).toContainText('重新授权')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await page.getByRole('button', { name: '打开对话' }).click()
  await expect(page).toHaveURL(/\/chatgpt$/)
  await page.getByRole('button', { name: '知道了' }).click()
  await expect(page.getByLabel('套餐模型', { exact: true })).toHaveAttribute(
    'data-value',
    'test-model',
  )
  await expect(page.getByText('套餐出口 · ' + outlet)).toBeVisible()
  await page.getByRole('button', { name: '重新授权' }).click()
  await expect(dialog).toContainText('ISP-1 · Plus主力')
})

test('无出口引导、换线路清空确认、锁定后不跟随默认线路、关闭和刷新清理', async ({ page }) => {
  await page.goto('/accounts')
  const empty = page.getByRole('button', { name: '连接 ChatGPT 账号' })
  await empty.click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('尚无可用')
  await expect(dialog.getByRole('link', { name: '前往我的 ISP' })).toHaveAttribute('href', '/proxy')
  await page.keyboard.press('Escape')
  await expect(empty).toBeFocused()
  const first = await addLine(page, '第一条线路')
  await addLine(page, '第二条线路')
  await page.reload()
  await empty.click()
  const picker = dialog.getByLabel('选择本次绑定出口')
  const checkbox = dialog.getByRole('checkbox')
  await checkbox.check()
  await chooseOption(picker, { label: '第二条线路' })
  await expect(checkbox).not.toBeChecked()
  await checkbox.check()
  await dialog.getByRole('button', { name: /继续授权/ }).click()
  await expect(picker).toHaveCount(0)
  await expect(dialog).toContainText('已锁定')
  await post(page.request, 'lines/default', { id: first.id })
  await dialog.getByText('刷新进度').click()
  await expect(dialog).not.toContainText('第一条线路')
  await expect(dialog).toContainText('第二条线路')
  await checkbox.check()
  await dialog.getByRole('button', { name: '生成 RouterCli 授权链接' }).click()
  const link = dialog.getByRole('link', { name: 'Continue with ChatGPT' })
  await expect(link).toBeVisible()
  const launch = await link.getAttribute('href')
  const cancelled = page.waitForResponse('**/api/chatgpt/connect/cancel')
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  expect((await cancelled).status()).toBe(200)
  await expect(fetch(launch!, { redirect: 'manual' })).rejects.toThrow()
  await empty.click()
  await expect(checkbox).not.toBeChecked()
  await checkbox.check()
  await dialog.getByRole('button', { name: /继续授权/ }).click()
  await expect(dialog).toContainText('已锁定')
  await page.reload()
  await expect(dialog).toHaveCount(0)
  await empty.click()
  await expect(dialog.locator('[aria-current]')).toContainText('确认出口')
  await expect(checkbox).not.toBeChecked()
})

test('主授权被取消，仍可留在弹窗中重试，检查暗色和窄屏', async ({ page, context }, info) => {
  await addLine(page)
  await page.goto('/accounts')
  await page.getByRole('button', { name: '连接 ChatGPT 账号' }).click()
  const dialog = page.getByRole('dialog')
  for (const [width, height] of [
    [1024, 768],
    [390, 844],
    [320, 700],
  ]) {
    await page.setViewportSize({ width, height })
    await checkWidth(page)
    if (width === 390) await page.screenshot({ path: info.outputPath('connection-mobile.png') })
  }
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: /继续授权/ }).click()
  await expect(dialog).toContainText('已锁定')
  await checkWidth(page)
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: info.outputPath('connection-dark.png') })
  await simulate(context, 'denied')
  await dialog.getByRole('checkbox').check()
  await authorize(page, '生成 RouterCli 授权链接')
  await expect(dialog.getByRole('alert')).toContainText('取消主授权')
  await expect(dialog.getByRole('button', { name: '重新生成授权链接' })).toBeEnabled()
  expect((await post(page.request, 'chatgpt/status')).profiles).toEqual([])
  await checkWidth(page)
})

test('过期时清理临时链接、显示原因并要求重新确认，支持长线路名和窄屏', async ({ page }) => {
  await addLine(page, 'ISP-' + 'a'.repeat(56))
  await page.clock.install()
  await page.setViewportSize({ width: 320, height: 700 })
  await page.goto('/accounts')
  await page.getByRole('button', { name: '添加账号', exact: true }).click()
  const dialog = page.getByRole('dialog')
  const checkbox = dialog.getByRole('checkbox')
  await checkWidth(page)
  await checkbox.check()
  await dialog.getByRole('button', { name: /继续授权/ }).click()
  await expect(dialog).toContainText('已锁定')
  await checkbox.check()
  await dialog.getByRole('button', { name: '生成 RouterCli 授权链接' }).click()
  await expect(dialog.getByRole('button', { name: '复制授权链接' })).toBeVisible()
  await checkWidth(page)
  await page.clock.fastForward(11 * 60 * 1000)
  await expect(dialog.getByRole('alert')).toContainText('已过期')
  await expect(dialog.locator('[aria-current]')).toContainText('确认出口')
  await expect(checkbox).not.toBeChecked()
  await expect(dialog.getByRole('button', { name: /继续授权/ })).toBeDisabled()
  await expect(dialog.getByRole('button', { name: '复制授权链接' })).toHaveCount(0)
})

test('只有身份时可以补授套餐权限，放弃后没有保存任何连接', async ({ page, context }) => {
  await addLine(page)
  await simulate(context, ['identity', 'success'])
  await page.goto('/accounts')
  await page.getByRole('button', { name: '添加账号', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: /继续授权/ }).click()
  await expect(dialog).toContainText('已锁定')
  await dialog.getByRole('checkbox').check()
  await authorize(page, '生成 RouterCli 授权链接')
  await expect(dialog.getByRole('alert')).toContainText('仅确认了身份')
  await expect(dialog.getByRole('button', { name: '仅保存主授权' })).toHaveCount(0)
  await authorize(page, '重新请求套餐权限')
  await expect(dialog.getByRole('button', { name: '仅保存主授权' })).toBeEnabled()
  await dialog.getByRole('button', { name: '放弃本次授权' }).click()
  const cancel = page.waitForResponse('**/api/chatgpt/connect/cancel')
  await dialog.getByRole('button', { name: '确认放弃' }).click()
  expect((await cancel).status()).toBe(200)
  await expect(dialog).toHaveCount(0)
  expect((await post(page.request, 'chatgpt/status')).profiles).toHaveLength(0)
  expect((await state(page.request)).workspace?.history).toHaveLength(0)
})

test('原窗口在后台时收到回调，授权码被拒绝后在原窗口换新链接并保存', async ({
  page,
  context,
}, info) => {
  await addLine(page)
  await simulate(context, ['expired', 'success'])
  await page.goto('/accounts')
  await page.getByRole('button', { name: '添加账号', exact: true }).click()
  const dialog = page.getByRole('dialog')
  const checkbox = dialog.getByRole('checkbox')
  await checkbox.check()
  await dialog.getByRole('button', { name: /继续授权/ }).click()
  await expect(dialog).toContainText('已锁定')
  await checkbox.check()
  // 模拟原页面切到后台，没有焦点或可见性事件触发轮询。
  await page.evaluate(() =>
    Object.defineProperty(document, 'hidden', { configurable: true, value: true }),
  )
  let polls = 0
  page.on('request', (request) => {
    if (request.url().endsWith('/api/chatgpt/connect/progress')) polls++
  })
  await authorize(page, '生成 RouterCli 授权链接')
  expect(polls).toBe(0)
  await dialog.getByRole('button', { name: '刷新进度' }).click()
  await expect(dialog.getByRole('alert')).toContainText('未接受本次授权码（invalid_grant）')
  await expect(dialog.locator('[aria-current]')).toContainText('RouterCli 主授权')
  await expect(dialog).toContainText('主授权未完成 · 连接窗口有效至')
  await expect(dialog.getByRole('link', { name: 'Continue with ChatGPT' })).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: '仅保存主授权' })).toHaveCount(0)
  expect((await post(page.request, 'chatgpt/status')).profiles).toEqual([])
  await page.setViewportSize({ width: 1440, height: 1200 })
  await dialog.screenshot({ path: info.outputPath('rejected-dialog.png') })
  await page.setViewportSize({ width: 320, height: 700 })
  await checkWidth(page)
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden')
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await authorize(page, '重新生成授权链接')
  await expect(dialog.getByRole('alert')).toHaveCount(0)
  await expect(dialog).toContainText('主授权已核验')
  await expect(dialog).toContainText('person@example.org')
  expect((await post(page.request, 'chatgpt/status')).profiles).toEqual([])
  await dialog.getByRole('button', { name: '仅保存主授权' }).click()
  await expect(dialog).toHaveCount(0)
  expect((await post(page.request, 'chatgpt/status')).profiles).toHaveLength(1)
})

test('拒绝后刷新或关闭再添加，能继续同一个注册、复制脱敏诊断并完成授权', async ({
  page,
  context,
}, info) => {
  await context.grantPermissions(['clipboard-write', 'clipboard-read'])
  await addLine(page)
  const attempts = await simulate(context, ['expired', 'expired', 'success'])
  await page.goto('/accounts')
  const dialog = page.getByRole('dialog')
  const checkbox = dialog.getByRole('checkbox')
  const resume = dialog.getByRole('button', { name: '继续上次授权' })
  const another = dialog.getByRole('button', { name: '为其他账号或工作区生成链接' })
  async function reopen() {
    await page.getByRole('button', { name: '添加账号', exact: true }).click()
    await expect(checkbox).not.toBeChecked()
    await checkbox.check()
    await dialog.getByRole('button', { name: /继续授权/ }).click()
    await expect(dialog).toContainText('已锁定')
    await expect(checkbox).not.toBeChecked()
  }
  await reopen()
  await expect(resume).toHaveCount(0)
  await checkbox.check()
  await authorize(page, '生成 RouterCli 授权链接')
  await expect(dialog.getByRole('alert')).toContainText('invalid_grant')
  await dialog.getByText('查看诊断信息', { exact: true }).click()
  await expect(dialog.locator('details code')).toContainText('首次注册')
  await page.reload()
  await reopen()
  await expect(dialog).toContainText('上次注册尚未完成')
  await expect(resume).toBeDisabled()
  await expect(another).toBeDisabled()
  await checkbox.check()
  await page.setViewportSize({ width: 1440, height: 1200 })
  await dialog.screenshot({ path: info.outputPath('resume-dialog.png') })
  await authorize(page, '继续上次授权')
  await expect(dialog.getByRole('alert')).toContainText('已沿用上次注册')
  expect(attempts).toEqual(['new', 'same'])
  await dialog.getByText('查看诊断信息', { exact: true }).click()
  await expect(dialog.locator('details code')).toContainText('继续上次注册')
  await expect(dialog.getByRole('link', { name: '联系 OpenAI 支持' })).toHaveAttribute(
    'href',
    'https://help.openai.com/',
  )
  await dialog.getByRole('button', { name: '复制诊断信息' }).click()
  await expect(dialog.getByText('已复制', { exact: true })).toBeVisible()
  const diagnostic = await page.evaluate(() => navigator.clipboard.readText())
  expect(diagnostic).toContain('HTTP 400 · invalid_grant')
  expect(diagnostic).toContain('请求编号 req_0123456789abcdef0123456789abcdef')
  expect(diagnostic).not.toMatch(
    /@|oaiapp_|fixture-|private-upstream|127\.0\.0\.1|203\.0\.113|ticket=|code_verifier|state=|nonce=|callback|https?:\/\//,
  )
  const memory = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))
  expect(memory).not.toMatch(/invalid_grant|req_012345|oaiapp_|ticket=|fixture-|code_verifier/)
  await page.setViewportSize({ width: 320, height: 700 })
  await checkWidth(page)
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await reopen()
  await checkWidth(page)
  await checkbox.check()
  await authorize(page, '继续上次授权')
  await expect(dialog).toContainText('主授权已核验')
  expect(attempts).toEqual(['new', 'same', 'same'])
  expect((await post(page.request, 'chatgpt/status')).profiles).toEqual([])
  await dialog.getByRole('button', { name: '仅保存主授权' }).click()
  await expect(dialog).toHaveCount(0)
  expect((await post(page.request, 'chatgpt/status')).profiles).toHaveLength(1)
  await reopen()
  await expect(resume).toHaveCount(0)
  await expect(another).toHaveCount(0)
})

test('需要换账号时明确选择新注册，不能自动复用前一次的账号', async ({ page, context }) => {
  await addLine(page)
  const attempts = await simulate(context, ['expired', 'success'])
  await page.goto('/accounts')
  await page.getByRole('button', { name: '添加账号', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: /继续授权/ }).click()
  await expect(dialog).toContainText('已锁定')
  await dialog.getByRole('checkbox').check()
  await authorize(page, '生成 RouterCli 授权链接')
  await expect(dialog.getByRole('alert')).toContainText('invalid_grant')
  await authorize(page, '为其他账号或工作区生成链接')
  await expect(dialog).toContainText('主授权已核验')
  expect(attempts).toEqual(['new', 'new'])
  expect((await post(page.request, 'chatgpt/status')).profiles).toEqual([])
})

test('授权页因套餐权限停留时可停止等待，手动进入独立的 API Key 表单不会触发上游请求', async ({
  page,
  context,
}, info) => {
  await addLine(page, '默认线路')
  const selected = await addLine(page, '第二条线路')
  const attempts = await simulate(context, ['unavailable', 'expired', 'unavailable'])
  const requests: string[] = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (
      url.pathname.startsWith('/api/accounts/') ||
      url.pathname === '/api/chatgpt/connect/complete' ||
      url.pathname === '/api/chatgpt/check'
    )
      requests.push(url.pathname)
  })
  await page.goto('/accounts')
  const dialog = page.getByRole('dialog')
  async function blocked(afterRejection = false) {
    await page.getByRole('button', { name: '添加账号', exact: true }).click()
    await chooseOption(dialog.getByLabel('选择本次绑定出口'), { label: '第二条线路' })
    await dialog.getByRole('checkbox').check()
    await dialog.getByRole('button', { name: /继续授权/ }).click()
    await expect(dialog).toContainText('已锁定')
    await dialog.getByRole('checkbox').check()
    if (afterRejection) {
      await authorize(page, '生成 RouterCli 授权链接')
      await expect(dialog.getByRole('alert')).toContainText('invalid_grant')
    }
    await dialog
      .getByRole('button', {
        name: afterRejection ? '重新生成授权链接' : '生成 RouterCli 授权链接',
      })
      .click()
    const popup = context.waitForEvent('page')
    await dialog.getByRole('link', { name: 'Continue with ChatGPT' }).click()
    const external = await popup
    await expect(external.locator('body')).toContainText('所需权限不可用')
    await external.close()
    await dialog.getByRole('button', { name: '刷新进度' }).click()
    await expect(dialog).toContainText('等待 OpenAI 返回授权结果')
    await expect(dialog.getByRole('alert')).toHaveCount(0)
    if (afterRejection) {
      await dialog.getByText('查看上次兑换的诊断信息', { exact: true }).click()
      await expect(dialog.locator('details code')).toContainText('首次注册')
    } else {
      await expect(dialog.getByText('查看上次兑换的诊断信息', { exact: true })).toHaveCount(0)
    }
    await dialog.getByText('遇到「所需权限不可用」怎么办？', { exact: true }).click()
    await expect(dialog).toContainText('重新生成链接无法改变授权资格')
    await expect(dialog).toContainText('API 用量单独计费')
    await expect(dialog.getByRole('button', { name: '仅保存主授权' })).toHaveCount(0)
    await expect(dialog.getByRole('link', { name: '查看官方接入条件' })).toHaveAttribute(
      'href',
      'https://developers.openai.com/siwc/quickstart',
    )
  }
  await blocked()
  await page.setViewportSize({ width: 1440, height: 1400 })
  await dialog.screenshot({ path: info.outputPath('permission-dialog.png') })
  const cancel = page.waitForResponse('**/api/chatgpt/connect/cancel')
  await dialog.getByRole('button', { name: '结束本次连接' }).click()
  expect((await cancel).status()).toBe(200)
  await expect(dialog).toHaveCount(0)
  await page.setViewportSize({ width: 320, height: 700 })
  await blocked(true)
  await checkWidth(page)
  const stop = page.waitForResponse('**/api/chatgpt/connect/cancel')
  await dialog.getByRole('button', { name: '前往添加 API Key' }).click()
  expect((await stop).status()).toBe(200)
  await expect(dialog).toHaveAccessibleName('添加账号')
  await expect(dialog.getByRole('combobox', { name: '绑定 ISP', exact: true })).toHaveAttribute(
    'data-value',
    selected.id,
  )
  await expect(dialog.getByPlaceholder('由上游平台签发的 API Key')).toHaveValue('')
  await expect(dialog.getByRole('button', { name: '验证并读取模型' })).toBeDisabled()
  await dialog.getByRole('button', { name: '取消' }).click()
  expect(requests).toEqual([])
  expect(attempts).toEqual(['new', 'new', 'same'])
  expect((await post(page.request, 'chatgpt/status')).profiles).toEqual([])
  expect((await state(page.request)).workspace?.history).toHaveLength(0)
})

test('号池自动显示新的剩余比例和点数，保留筛选且不触发手动额度查询', async ({ page }) => {
  await page.clock.install()
  const checkedAt = Date.now()
  const primary = { kind: 'primary' as const, minutes: 300, remaining: 73, resetsAt: null }
  const bucket = { id: 'codex', windows: [primary], balance: '12.50', unlimited: false }
  const management = {
    snapshot: { plan: 'plus', buckets: [bucket], resetCredits: null },
    checkedAt,
    nextAt: checkedAt + 300000,
    error: '',
  }
  const json: PlanState = {
    local: true,
    welcome: false,
    profiles: [
      {
        id: 'a'.repeat(32),
        email: 'quota@example.org',
        label: '测试套餐',
        active: true,
        status: 'ready',
        management,
      },
    ],
  }
  let refreshes = 0
  page.on('request', (request) => {
    if (request.url().endsWith('/api/chatgpt/management/refresh')) refreshes++
  })
  await page.route('**/api/chatgpt/status', (route) => route.fulfill({ json }))
  await page.route('**/api/chatgpt/management/snapshots', (route) =>
    route.fulfill({ json: { profiles: [{ id: json.profiles[0].id, management }] } }),
  )
  await page.goto('/accounts')
  const summary = page.locator('.account-list .quota-summary')
  await expect(summary).toContainText('73%')
  await expect(summary).toContainText('可用点数 12.50')
  const search = page.getByLabel('搜索账号')
  await search.fill('quota')
  primary.remaining = 51
  bucket.balance = '0'
  management.checkedAt += 5000
  await page.clock.fastForward(6000)
  await expect(summary).toContainText('51%')
  await expect(summary).toContainText('可用点数 0')
  await expect(search).toHaveValue('quota')
  expect(refreshes).toBe(0)
})

test('完整双授权、管理额度、质检入池、套餐密钥、接入指南和额度限制恢复', async ({
  page,
  context,
}, info) => {
  test.setTimeout(60000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await addLine(page)
  await simulate(context)
  await context.route('**/api/chatgpt/management/open?*', async (route) => {
    const res = await route.fetch({ maxRedirects: 0 })
    expect(res.status()).toBe(303)
    expect(new URL(res.headers().location).origin).toBe('https://auth.openai.com')
    await route.fulfill({ status: 200, contentType: 'text/plain', body: 'done' })
  })
  await page.goto('/accounts')
  const dialog = page.getByRole('dialog')
  const accounts = page.locator('.account-list')
  const button = (name: string) => dialog.getByRole('button', { name, exact: true })
  await page.getByRole('button', { name: '添加账号', exact: true }).click()
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: /继续授权/ }).click()
  await expect(dialog).toContainText('已锁定')
  await dialog.getByRole('checkbox').check()
  await authorize(page, '生成 RouterCli 授权链接')
  await button('保存主授权并继续 OS OAuth').click()
  await expect(dialog).toContainText('主授权已保存')
  await button('开始 OS OAuth 授权').click()
  const popup = context.waitForEvent('page')
  await dialog.getByRole('link', { name: '打开 Codex 授权页' }).click()
  const opened = await popup
  await expect(opened.locator('body')).toContainText('done')
  await opened.close()
  await expect(dialog).toContainText('两次授权的邮箱一致')
  expect((await post(page.request, 'chatgpt/status')).profiles[0].management).toBeUndefined()
  await expect(dialog).toContainText('73%')
  await expect(dialog).toContainText('每周')
  await expect(button('保存管理授权')).toBeDisabled()
  await dialog.getByRole('checkbox').check()
  await checkWidth(page)
  await dialog.screenshot({ path: info.outputPath('management-confirm.png') })
  await button('保存管理授权').click()
  await expect(dialog).toHaveCount(0)
  const memory = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))
  expect(memory).not.toMatch(
    /private-|authUrl|loginId|access_token|person@example.org|test-model|fixture-/,
  )
  await expect(accounts).toContainText('OS OAuth 已连接')
  await expect(accounts).toContainText('Codex 剩余')
  await expect(accounts.getByRole('button', { name: '加入套餐号池' })).toBeDisabled()
  await page.reload()
  await accounts.getByRole('button', { name: '管理额度' }).click()
  await expect(dialog).toContainText('11%')
  const refreshed = page.waitForResponse('**/api/chatgpt/management/refresh')
  await button('刷新额度').click()
  expect((await refreshed).status()).toBe(200)
  for (const width of [1024, 390, 320]) {
    await page.setViewportSize({ width, height: width === 1024 ? 768 : 844 })
    await checkWidth(page)
    if (width === 390) await dialog.screenshot({ path: info.outputPath('quota-mobile.png') })
  }
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.getByRole('button', { name: '切换为暗色模式' }).click()
  await accounts.getByRole('button', { name: '管理额度' }).click()
  await dialog.locator('summary').click()
  await expect(dialog.getByText('0%', { exact: true })).toBeVisible()
  await dialog.screenshot({ path: info.outputPath('management-dark.png') })
  await button('重新进行管理授权').click()
  await expect(dialog.getByRole('link', { name: '打开 Codex 授权页' })).toBeVisible()
  const cancel = page.waitForResponse('**/api/chatgpt/management/cancel')
  await page.keyboard.press('Escape')
  expect((await cancel).status()).toBe(200)
  await expect(accounts).toContainText('OS OAuth 已连接')
  await page.getByRole('button', { name: '切换为亮色模式' }).click()
  await accounts.getByRole('button', { name: '模型质检' }).click()
  await dialog.getByRole('checkbox').check()
  await button('确认质检').click()
  await accounts.getByRole('button', { name: '加入套餐号池' }).click()
  await expect(dialog).toContainText('test-model')
  await button('确认加入').click()
  await expect(accounts).toContainText('已加入套餐号池')
  await expect(page.locator('.plan-pool-strip')).toContainText('待创建密钥')
  await page.screenshot({
    path: info.outputPath('plan-pool.png'),
    mask: [page.locator('.profile small')],
  })
  await page.getByRole('link', { name: '创建套餐密钥' }).click()
  await expect(dialog.getByLabel('号池类型')).toHaveAttribute('data-value', 'chatgpt')
  await dialog.getByLabel('密钥名称').fill('我的工具')
  await expect(button('创建密钥')).toBeDisabled()
  await dialog.getByRole('checkbox').check()
  await button('创建密钥').click()
  const value = await dialog.locator('.secret-text').innerText()
  await dialog.getByRole('link', { name: '打开接入指南' }).click()
  await expect(page).toHaveURL(/guide\?scope=chatgpt$/)
  await expect(page.getByLabel('套餐模型')).toHaveAttribute('data-value', 'test-model')
  await chooseOption(page.getByLabel('选择账号'), { index: 1 })
  await page.getByRole('button', { name: 'Python' }).click()
  const code = page.locator('.code-block').last()
  await expect(code).toContainText('X-RouterAPI-Profile')
  await code.getByRole('button').click()
  const copied = await page.evaluate(() => navigator.clipboard.readText())
  expect(copied.replaceAll('\r\n', '\n')).toBe(await code.locator('pre').innerText())
  expect(copied.includes(value)).toBe(false)
  await page.screenshot({
    path: info.outputPath('plan-guide.png'),
    mask: [page.locator('.profile small')],
  })
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
    ).toBeLessThanOrEqual(1)
  }
  await page.setViewportSize({ width: 1440, height: 960 })
  const api = (input: string) =>
    page.request.post('/v1/responses', {
      headers: { Authorization: 'Bearer ' + value },
      data: { model: 'test-model', input },
    })
  const ok = await api('hello')
  expect(ok.status()).toBe(200)
  expect((await ok.json()).output[0].content[0].text).toContain('本机测试')
  await page.goto('/')
  await expect(page.locator('.ready')).toContainText('套餐号池接入指引')
  await expect(page.locator('.ready')).toContainText('4 / 4')
  await page.goto('/guide')
  await expect(page.getByRole('link', { name: '前往创建 API 密钥' })).toHaveCount(2)
  await page.goto('/usage')
  await expect(page.getByText('ChatGPT API', { exact: true }).first()).toBeAttached()
  expect((await api('limited')).status()).toBe(429)
  await page.goto('/accounts')
  await expect(page.locator('.plan-pool-strip')).toContainText('分配已暂停')
  await accounts.getByRole('button', { name: '恢复调度' }).click()
  await button('确认恢复').click()
  await expect(dialog).toHaveCount(0)
  expect((await api('hello again')).status()).toBe(200)
  await accounts.getByRole('button', { name: '管理额度' }).click()
  await button('断开管理授权').click()
  await button('确认断开').click()
  await expect(accounts).toContainText('OS OAuth 待授权')
  await expect(accounts).toContainText('已加入套餐号池')
  await accounts.getByRole('button', { name: '移出套餐号池' }).click()
  await button('确认移出').click()
  await expect(accounts).toContainText('未加入套餐号池')
  expect((await api('hello')).status()).toBe(503)
  expect(errors).toEqual([])
})
