import type { Page } from '@playwright/test'
import { expect, provision, test, chooseOption } from './fixture'

// 由测试决定放行时机，避免依赖网络速度或固定的动画时长。
async function hold(page: Page, pattern: RegExp) {
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(pattern, async (route) => {
    await gate
    await route.continue()
  })
  return release
}

async function watchMotion(page: Page) {
  const events = await page.evaluateHandle(() => {
    const entries: string[] = []
    document.addEventListener('animationstart', (e) => {
      if (e.target instanceof HTMLElement)
        entries.push(e.target.classList[0] + ':' + e.animationName)
    })
    document.addEventListener('transitionrun', (e) => {
      if (e.target instanceof HTMLElement)
        entries.push(e.target.classList[0] + ':' + e.propertyName)
    })
    return entries
  })
  return () => events.jsonValue()
}

test('跨页时高亮平滑移动，慢用量请求只显示占位，刷新保留筛选和内容', async ({ page }, info) => {
  await provision(page.request)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/guide')
  const usage = page.getByRole('navigation').getByRole('link', { name: '使用记录' })
  await expect(usage).toBeVisible()
  const events = await watchMotion(page)
  const release = await hold(page, /\/api\/session\?view=usage$/)
  await usage.click()
  await expect(page.getByRole('status')).toHaveText('正在加载使用记录…')
  await expect(page.locator('.route-progress')).toBeAttached()
  await expect(page.getByText('暂无使用记录')).toHaveCount(0)
  await expect(page.locator('.usage-stat')).toHaveCount(0)
  await expect.poll(events).toContain('nav-highlight:transform')
  await expect.poll(events).toContain('loading-line:sweep')
  await expect
    .poll(async () => {
      const current = await usage.boundingBox()
      const highlight = await page.locator('.nav-highlight').boundingBox()
      return current && highlight && Math.abs(current.y - highlight.y)
    })
    .toBeLessThan(1)
  await page.screenshot({ path: info.outputPath('loading-usage.png') })
  release()
  await expect(page.locator('tbody tr')).toHaveCount(1)
  await expect(page.locator('.usage-loading, .route-progress')).toHaveCount(0)
  await expect.poll(events).toContain('usage:arrive')
  const runs = (await events()).filter((e) => e === 'page-title:arrive').length
  expect(runs).toBeGreaterThan(0)

  await chooseOption(page.getByLabel('粒度'), '按天')
  const resume = await hold(page, /\/api\/session\?view=usage$/)
  const request = page.waitForRequest(/\/api\/session\?view=usage$/)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await request
  await expect(page.locator('.usage-loading, .route-progress')).toHaveCount(0)
  await expect(page.locator('tbody tr')).toHaveCount(1)
  const response = page.waitForResponse(/\/api\/session\?view=usage$/)
  resume()
  await response
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('已刷新')
  await expect(page.getByLabel('粒度')).toHaveAttribute('data-value', '按天')
  expect((await events()).filter((e) => e === 'page-title:arrive')).toHaveLength(runs)
  expect((await events()).filter((e) => e === 'usage:arrive')).toHaveLength(1)
})

test('快速连续跳转取消旧请求，生成记录与个人连接分别等待对应接口', async ({ page }) => {
  await page.goto('/keys')
  const nav = page.getByRole('navigation')
  const finishTests = await hold(page, /\/api\/session\?view=tests$/)
  const request = page.waitForRequest(/\/api\/session\?view=tests$/)
  await nav.getByText('智商测试').click()
  const old = await request
  await expect(page.getByRole('status')).toHaveText('正在加载生成记录…')
  await expect(page.getByText(/近 24 小时还没有/)).toHaveCount(0)
  const finishPlans = await hold(page, /\/api\/chatgpt\/status$/)
  const canceled = page.waitForEvent('requestfailed', (req) => req === old)
  await nav.getByText('我的号池').click()
  await canceled
  finishTests()
  await expect(page.locator('.account-list').getByRole('status')).toHaveText('正在读取个人连接…')
  await expect(page.getByText('你的私人池，等待第一个账号')).toHaveCount(0)
  await page.getByLabel('搜索账号').fill('保留输入')
  finishPlans()
  await expect(page.getByText('你的私人池，等待第一个账号')).toBeVisible()
  await expect(page.getByLabel('搜索账号')).toHaveValue('保留输入')
  await page.goBack()
  await expect(page.getByText(/近 24 小时还没有/)).toBeVisible()
  await page.goForward()
  await expect(page.getByRole('heading', { name: '我的号池' })).toBeVisible()
})

test('指南切换只更新示例，关闭弹窗恢复原按钮焦点，失败时移除占位', async ({ page }) => {
  await page.goto('/guide')
  const tab = page.getByRole('tab', { name: 'HTTP Responses API' })
  await expect(tab).toBeVisible()
  const events = await watchMotion(page)
  await tab.click()
  await expect.poll(events).toContain('guide-detail:arrive')
  await expect(tab).toBeFocused()
  const terminal = page.getByRole('button', { name: 'Bash / macOS' })
  await terminal.click()
  await expect(terminal).toBeFocused()
  await expect(page.locator('pre')).toContainText('curl "')
  const menuButton = page.getByRole('button', { name: '用户菜单' })
  await menuButton.click()
  await page.getByRole('menuitem', { name: '系统公告' }).click()
  await expect.poll(events).toContain('modal:open-panel')
  await page.keyboard.press('Escape')
  await expect(menuButton).toBeFocused()
  await page.route(/\/api\/chatgpt\/status$/, (route) =>
    route.fulfill({ status: 503, json: { error: { message: '连接暂不可用' } } }),
  )
  await page.getByRole('link', { name: 'ChatGPT 套餐号池' }).click()
  await expect(page.getByRole('alert')).toContainText('连接暂不可用')
  await expect(page.locator('.content-loading')).toHaveCount(0)
})

test('深色窄屏减少动态效果时仍能读取进度和操作抽屉', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 320, height: 700 })
  const start = await hold(page, /\/api\/session\?view=summary$/)
  await page.goto('/guide')
  await expect(page.getByRole('status')).toContainText('正在连接工作空间…')
  const animationCount = () => page.evaluate(() => document.getAnimations().length)
  expect(await animationCount()).toBe(0)
  start()
  await page.getByRole('button', { name: '切换为暗色模式' }).click()
  await page.getByRole('button', { name: '展开导航' }).click()
  const drawer = page.getByRole('dialog', { name: '导航菜单' })
  await expect(drawer).toBeVisible()
  expect(await animationCount()).toBe(0)
  const finish = await hold(page, /\/api\/session\?view=usage$/)
  await drawer.getByRole('link', { name: '使用记录' }).click()
  await expect(page.getByRole('status')).toHaveText('正在加载使用记录…')
  expect(await animationCount()).toBe(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  await page.screenshot({ path: info.outputPath('loading-320-dark.png') })
  finish()
  await expect(page.getByText('暂无使用记录')).toBeVisible()
  expect(await animationCount()).toBe(0)
})

test('连接状态读取失败时不误报空号池，重试只读状态并保留输入', async ({ page }) => {
  const endpoint = /\/api\/chatgpt\/status$/
  const requests: string[] = []
  page.on('request', (request) => {
    if (request.method() === 'POST') requests.push(new URL(request.url()).pathname)
  })
  await page.route(endpoint, (route) =>
    route.fulfill({ status: 503, json: { error: { message: '暂时无法获取状态' } } }),
  )
  await page.goto('/accounts')
  const list = page.locator('.account-list')
  const empty = list.getByText('你的私人池，等待第一个账号')
  await expect(list.getByRole('alert')).toContainText('暂时无法获取状态')
  await expect(empty).toHaveCount(0)
  await page.getByLabel('搜索账号').fill('保留内容')
  await page.unroute(endpoint)
  const release = await hold(page, endpoint)
  await page.getByRole('button', { name: '重新读取' }).click()
  await expect(list.getByRole('status')).toHaveText('正在读取个人连接…')
  await expect(empty).toHaveCount(0)
  release()
  await expect(empty).toBeVisible()
  await expect(list.getByRole('alert')).toHaveCount(0)
  await expect(page.getByLabel('搜索账号')).toHaveValue('保留内容')
  expect(requests).toEqual(['/api/chatgpt/status', '/api/chatgpt/status'])
})
