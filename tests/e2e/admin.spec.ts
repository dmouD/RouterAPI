import type { Page } from '@playwright/test'
import { adminTest as test, chooseOption, expect, post, provision, state } from './fixture'

const admin = { email: 'admin@example.org', password: 'fixture-password' }

async function sample(page: Page, proxyPort: number) {
  const { key } = await provision(page.request, '仅限个人工作空间', proxyPort)
  const response = await page.request.post('/v1/responses', {
    headers: { Authorization: 'Bearer ' + key.value },
    data: { model: 'test-model', input: 'sample' },
  })
  expect(response.status()).toBe(200)
  return { id: (await state(page.request)).workspace!.user.id, keyPrefix: key.id.slice(0, 8) }
}

test('普通用户看不到后台入口和搜索结果，直接打开管理页面也不读取跨用户数据', async ({ page }) => {
  const queries: string[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/admin/')) queries.push(request.method())
  })
  await page.goto('/guide')
  await expect(page.getByRole('heading', { name: '接入指南', level: 1 })).toBeVisible()
  await expect(page.getByRole('link', { name: '管理后台' })).toHaveCount(0)
  await page.getByRole('button', { name: '快速跳转' }).click()
  await page.getByRole('combobox', { name: '搜索页面' }).fill('用户管理')
  await expect(page.getByText('没有找到匹配的页面')).toBeVisible()
  await page.keyboard.press('Escape')
  for (const path of [
    '/admin/administrators',
    '/admin/quotas',
    '/admin/users',
    '/admin/monitor',
    '/admin/cache',
    '/admin/alerts',
    '/admin/diagnostics',
    '/admin/upstreams',
    '/admin/models',
  ]) {
    await page.goto(path)
    await expect(page.getByRole('heading', { name: '权限不足' })).toBeVisible()
  }
  await page.getByRole('link', { name: '返回工作空间' }).click()
  await expect(page).toHaveURL(/\/$/)
  expect(queries).toEqual([])
})

test('管理员从工作空间查看用户、备注、请求及密钥统计，签发 CDK 后查看审计', async ({
  page,
  member,
  app,
}) => {
  test.setTimeout(60_000)
  const { id, keyPrefix } = await sample(page, app.proxyPort)
  await post(page.request, 'login', admin)
  await page.goto('/guide')
  await page.getByRole('link', { name: '管理后台' }).click()
  const nav = page.getByRole('navigation', { name: '管理后台' })
  const main = page.locator('main')
  await expect(main.getByRole('heading', { name: '数据概览' })).toBeVisible()
  await expect(main.getByLabel('全站统计')).toContainText('今日活跃')
  const trend = main.getByRole('slider', { name: '查看每小时用量' })
  await trend.press('ArrowLeft')
  await expect(trend).toHaveValue('22')
  const counter = await page.waitForResponse('**/api/admin/traffic')
  expect(await counter.json()).toEqual({ inFlight: 0 })
  await nav.getByRole('link', { name: '用户管理' }).click()
  await chooseOption(page.getByLabel('用户角色'), 'user')
  await page.getByLabel('搜索用户').fill(member.email)
  await main.getByRole('button', { name: '搜索', exact: true }).click()
  await expect(main.getByRole('link', { name: '查看详情' })).toHaveCount(1)
  expect(page.url()).not.toContain(member.email)
  await expect(main).not.toContainText(member.email)
  await main.getByRole('link', { name: '查看详情' }).click()
  await expect(page).toHaveURL('/admin/users/' + id)
  await expect(page).toHaveTitle('用户详情 · RouterAPI')
  await expect(nav.getByRole('link', { name: '用户管理' })).toHaveAttribute('aria-current', 'page')
  await expect(main.getByRole('heading', { name: '账号资源' })).toBeVisible()
  await expect(main).not.toContainText('仅限个人工作空间')
  const dialog = page.getByRole('dialog')
  await main.getByRole('button', { name: '添加备注' }).click()
  await dialog.getByLabel('备注内容').fill('已回访 · <b>仅显示文本</b>')
  await dialog.getByRole('button', { name: '保存备注' }).click()
  await expect(main.getByText('已回访 · <b>仅显示文本</b>')).toBeVisible()
  await page.reload()
  await expect(main.getByText('已回访 · <b>仅显示文本</b>')).toBeVisible()
  const remove = main.getByRole('button', { name: '清除备注' })
  await remove.click()
  await dialog.getByRole('button', { name: '取消' }).click()
  await expect(remove).toBeFocused()
  await remove.click()
  await dialog.getByRole('button', { name: '确认清除' }).click()
  await expect(main.getByRole('button', { name: '添加备注' })).toBeVisible()
  await main.getByRole('link', { name: '查看用量' }).click()
  await expect(page).toHaveURL(new RegExp('/admin/usage\\?.*userId=' + id))
  await main.getByRole('button', { name: '密钥', exact: true }).click()
  await expect(main.getByRole('region', { name: '密钥用量前 10 名' })).toContainText(keyPrefix)
  await main.getByRole('link', { name: '请求日志', exact: true }).click()
  await expect(main.getByRole('region', { name: '请求明细表' })).toContainText('test-model')
  await main.getByLabel('模型', { exact: true }).fill('absent')
  await main.getByRole('button', { name: '查询' }).click()
  await expect(main.getByText('没有符合条件的请求')).toBeVisible()
  await main.getByRole('button', { name: '重置' }).click()
  await expect(main.getByRole('region', { name: '请求明细表' })).toBeVisible()
  await main.getByRole('link', { name: '返回用户详情' }).click()
  await expect(page).toHaveURL('/admin/users/' + id)
  await nav.getByRole('link', { name: '邀请与 CDK' }).click()
  await expect(main.getByRole('region', { name: '邀请注册' })).toContainText(id.slice(0, 8))
  const generate = main.getByRole('button', { name: '生成一次性 CDK' })
  await generate.click()
  await expect(dialog.getByRole('button', { name: '复制激活码' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(generate).toBeFocused()
  await expect(main.getByRole('region', { name: '待使用 CDK' })).toBeVisible()
  await expect(main.locator('.secret-text')).toHaveCount(0)
  await nav.getByRole('link', { name: '操作审计' }).click()
  await chooseOption(main.getByLabel('操作类型'), 'note')
  await expect(main.getByRole('region', { name: '审计记录' })).toContainText(id.slice(0, 8))
  await expect(main).not.toContainText('已回访')
  await page.getByRole('link', { name: '返回工作空间' }).click()
  await expect(page).toHaveURL(/\/$/)
  await page.goBack()
  await expect(page).toHaveTitle('操作审计 · RouterAPI')
})

test('后台支持深链接登录、请求失败重试、明暗主题、窄屏导航和全部页面断点', async ({
  page,
  app,
}) => {
  test.setTimeout(90_000)
  const { id } = await sample(page, app.proxyPort)
  await post(page.request, 'logout')
  const deepLink = '/admin/usage?userId=' + id + '&range=7d&scope=api'
  await page.goto(deepLink)
  await page.getByLabel('邮箱地址').fill(admin.email)
  await page.getByLabel('登录密码', { exact: true }).fill(admin.password)
  await page.getByRole('button', { name: '进入工作空间' }).click()
  await expect(page).toHaveURL(deepLink)
  await expect(page.getByLabel('时间范围')).toHaveAttribute('data-value', '7d')
  await page.getByRole('link', { name: '返回用户详情' }).click()
  await expect(page).toHaveURL('/admin/users/' + id)
  await expect(page.getByRole('heading', { name: '账号资源' })).toBeVisible()
  await page.route('**/api/admin/user', (route) => route.fulfill({ json: {} }), { times: 1 })
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('无效数据')
  await page.getByRole('button', { name: '重新读取' }).click()
  await expect(page.getByRole('heading', { name: '账号资源' })).toBeVisible()

  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  const pages = [
    ['/admin', '数据概览', '在途请求'],
    ['/admin/users', '用户管理', '查看详情'],
    ['/admin/users/' + id, '用户详情', '账号资源'],
    ['/admin/administrators', '管理员管理', '受保护'],
    ['/admin/quotas', '资源配额', '调整配额'],
    ['/admin/usage', '全站用量', 'Token 用量排行'],
    ['/admin/requests', '请求日志', '请求明细'],
    ['/admin/invitations', '邀请与 CDK', '激活状态'],
    ['/admin/audit', '操作审计', '关联用户'],
  ]
  for (const [path, title, loaded] of pages) {
    await page.goto(path)
    await expect(page.getByRole('heading', { name: title, level: 1 })).toBeVisible()
    await expect(page.locator('main')).toContainText(loaded)
    await expect(page).toHaveTitle(title + ' · RouterAPI')
    for (const [width, height] of [
      [1440, 960],
      [1024, 768],
      [390, 844],
      [320, 700],
    ]) {
      await page.setViewportSize({ width, height })
      if (width === 390) await page.getByRole('button', { name: /切换为.*色模式/ }).click()
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
      expect.soft(overflow, path + ' ' + width).toBeLessThanOrEqual(0)
      if (width <= 390 && (path === '/admin/invitations' || path === '/admin/audit')) {
        const table = page.locator('.admin-record-table')
        expect(await table.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
        expect(
          await table
            .locator('small')
            .first()
            .evaluate(
              (el) =>
                el.getBoundingClientRect().height <=
                Math.ceil(parseFloat(getComputedStyle(el).lineHeight)),
            ),
        ).toBe(true)
      }
    }
  }
  await page.getByRole('button', { name: '展开导航' }).click()
  await page
    .getByRole('dialog', { name: '导航菜单' })
    .getByRole('link', { name: '用户管理' })
    .click()
  await expect(page).toHaveURL('/admin/users')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(errors).toEqual([])
})
