import { defaultResourceOverrides } from '../../src/lib/resource-quotas'
import { chooseOption, expect, post, provision, state, test } from './fixture'

const admin = { email: 'admin@example.org', password: 'fixture-password' }

test('只授予资源配额时可直接进入配额页，不能查看用户详情或编辑本人及超级管理员的配额', async ({
  page,
  member,
  request,
}) => {
  const userId = (await state(page.request)).workspace!.user.id
  await post(request, 'login', admin)
  const ownerId = (await state(request)).workspace!.user.id
  await post(request, 'admin/save-administrator', {
    userId,
    version: 0,
    password: admin.password,
    reason: '仅管理普通用户的资源上限',
    expires: Date.now() + 3_600_000,
    permissions: ['quotas'],
  })
  await post(page.request, 'login', member)
  await page.goto('/guide')
  await page.getByRole('link', { name: '管理后台' }).click()
  await expect(page).toHaveURL('/admin/quotas')
  const main = page.locator('main')
  const dialog = page.getByRole('dialog')
  for (const id of [userId, ownerId]) {
    const search = main.getByLabel('搜索用户配额')
    await search.fill(id)
    await search.press('Enter')
    await main.getByRole('button', { name: '查看配额' }).click()
    await expect(dialog).toContainText('仅超级管理员可以调整')
    await expect(dialog.getByRole('button', { name: '核对变更' })).toHaveCount(0)
    await expect(dialog.getByRole('textbox')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(main.locator('a[href^="/admin/users"]')).toHaveCount(0)
  }
  await page.goto('/admin/users/' + userId)
  await expect(main.getByRole('heading', { name: '权限不足' })).toBeVisible()
})

test('管理员按邮箱查配额，核对并下调五类资源，用户仍可管理超额资源，从详情可恢复默认', async ({
  browser,
  baseURL,
  member,
  page,
}) => {
  test.setTimeout(90_000)
  await provision(page.request, '保留资源')
  const userId = (await state(page.request)).workspace!.user.id
  await page.goto('/admin/quotas')
  await expect(page.getByRole('heading', { name: '权限不足' })).toBeVisible()
  const owner = await browser.newPage({ baseURL })
  const errors: string[] = []
  for (const current of [owner, page]) {
    current.on('pageerror', (e) => errors.push(e.message))
    current.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text())
    })
  }
  try {
    await post(owner.request, 'login', admin)
    await owner.goto('/admin/quotas')
    await expect(owner).toHaveTitle('资源配额 · RouterAPI')
    const main = owner.locator('main')
    const search = main.getByLabel('搜索用户配额')
    await search.fill(member.email)
    await search.press('Enter')
    const action = main.getByRole('button', { name: '调整配额' })
    await expect(action).toHaveCount(1)
    expect(owner.url()).not.toContain(member.email)
    await expect(main).not.toContainText(member.email)
    const dialog = owner.getByRole('dialog', { name: '用户资源配额' })
    const account = dialog.getByLabel('API Key 账号配额')
    for (const [width, height] of [
      [1440, 960],
      [1024, 768],
      [390, 844],
      [320, 700],
    ]) {
      await owner.setViewportSize({ width, height })
      if (width === 390) await owner.getByRole('button', { name: /切换为.*色模式/ }).click()
      await action.click()
      await expect(account).toBeFocused()
      expect(
        await owner.evaluate(() => document.documentElement.scrollWidth - innerWidth),
      ).toBeLessThanOrEqual(0)
      expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
      await owner.keyboard.press('Escape')
      await expect(action).toBeFocused()
    }
    await action.click()
    const review = dialog.getByRole('button', { name: '核对变更' })
    await expect(review).toBeDisabled()
    await dialog.getByLabel('渠道配额').fill('1')
    await expect(dialog.getByRole('alert')).toContainText('2 至 64')
    await expect(review).toBeDisabled()
    await dialog.getByLabel('渠道配额').fill('2')
    await account.fill('0')
    await dialog.getByRole('checkbox').uncheck()
    await dialog.getByLabel('ChatGPT 账号配额').fill('0')
    await dialog.getByLabel('ISP 线路配额').fill('0')
    await dialog.getByLabel('工作空间密钥配额').fill('1')
    await review.click()
    const reason = dialog.getByLabel('调整原因')
    await expect(reason).toBeFocused()
    await expect(dialog).toContainText('已保存的资源会保留')
    await expect(dialog.getByRole('button', { name: '确认保存' })).toBeDisabled()
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await dialog.getByRole('button', { name: '返回修改' }).click()
    await expect(account).toHaveValue('0')
    await review.click()
    await reason.fill('调整工作空间名额')
    await dialog.getByRole('button', { name: '确认保存' }).click()
    await expect(dialog).not.toBeVisible()
    await expect(action).toBeFocused()
    const summary = main.getByRole('group', { name: '配额状态' })
    await expect(summary.getByRole('button', { name: /匹配用户/ })).toContainText('1')
    await summary.getByRole('button', { name: /超出上限/ }).click()
    await expect(main.getByRole('region', { name: '用户资源配额' })).toContainText('超出 1')
    await summary.getByRole('button', { name: /即将用满/ }).click()
    await expect(main.getByText('未找到符合条件的用户')).toBeVisible()
    await summary.getByRole('button', { name: /自定义配额/ }).click()
    await expect(action).toHaveCount(1)
    await page.goto('/')
    const counts = page.getByRole('region', { name: '我的资源配额' })
    await expect(counts).toContainText('超出 1')
    await expect(counts).toContainText('未叠加邀请奖励')
    await page.goto('/invite')
    await expect(page.locator('main')).toContainText('邀请奖励暂不计入')
    await page.goto('/accounts?channel=default-api')
    await expect(page.getByRole('button', { name: '添加 API Key' })).toBeDisabled()
    await expect(page.getByRole('button', { name: '添加账号', exact: true })).toBeDisabled()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await page.goto('/accounts')
    await page.getByRole('button', { name: '重新授权', exact: true }).click()
    await expect(page.getByRole('dialog', { name: '重新授权' })).toBeVisible()
    await page.keyboard.press('Escape')
    await page.goto('/chatgpt')
    await expect(page.getByRole('button', { name: '连接 ChatGPT 账号' })).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Continue with ChatGPT' })).toBeDisabled()
    await page.goto('/proxy')
    await expect(page.getByRole('button', { name: '添加线路' })).toBeDisabled()
    await expect(page.locator('main')).toContainText('已配置 1 / 0 条')
    await page.goto('/channels')
    await expect(page.getByRole('button', { name: '新建渠道' })).toBeDisabled()
    await expect(page.getByRole('button', { name: '编辑', exact: true }).first()).toBeEnabled()
    await page.goto('/keys?scope=chatgpt')
    await expect(page.getByRole('button', { name: '创建密钥' })).toBeDisabled()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByRole('button', { name: '编辑密钥权限 保留资源' })).toBeEnabled()
    await main.locator('a[href="/admin/users/' + userId + '"]').click()
    await main.getByRole('button', { name: '资源配额', exact: true }).click()
    await dialog.getByRole('button', { name: '恢复默认' }).click()
    await expect(dialog).toContainText('恢复全部默认配额')
    await reason.fill('恢复原有资源配额')
    await dialog.getByRole('button', { name: '确认恢复默认' }).click()
    await expect(dialog).not.toBeVisible()
    await page.reload()
    await expect(page.getByRole('dialog', { name: '创建 API 密钥' })).toBeVisible()
    const user = (await state(page.request)).workspace!.user
    expect(user.quotas).toMatchObject({
      accounts: 10,
      stackRewards: true,
      lines: 10,
      keys: null,
      channels: 64,
      profiles: null,
    })
    expect(user.resourceUsage).toMatchObject({ accounts: 1, keys: 1, lines: 1, channels: 2 })
    await owner.goto('/admin/audit')
    const operation = main.getByLabel('操作类型')
    for (const [filter, reason] of [
      ['update-quota', '调整工作空间名额'],
      ['reset-quota', '恢复原有资源配额'],
    ]) {
      await chooseOption(operation, filter)
      const entry = main
        .locator('tbody tr')
        .filter({ hasText: userId.slice(0, 8) })
        .first()
      await entry.locator('summary').click()
      await expect(entry.locator('details p')).toContainText(reason)
      await expect(entry.locator('details p')).toContainText('ChatGPT 账号')
      await expect(entry.locator('details p')).toContainText('不限')
    }
    expect(errors).toEqual([])
  } finally {
    await owner.close()
  }
})

test('配额编辑遇到并发修改时不覆盖，最后一个密钥名额仍可查看签发回执', async ({
  browser,
  baseURL,
  page,
}) => {
  test.setTimeout(45_000)
  const userId = (await state(page.request)).workspace!.user.id
  const owner = await browser.newPage({ baseURL })
  try {
    await post(owner.request, 'login', admin)
    await owner.goto('/admin/users/' + userId)
    await owner.getByRole('button', { name: '资源配额', exact: true }).click()
    const dialog = owner.getByRole('dialog')
    const keys = dialog.getByLabel('工作空间密钥配额')
    await keys.fill('3')
    await post(owner.request, 'admin/update-quota', {
      userId,
      revision: 0,
      reason: '另一个窗口调整',
      overrides: { ...defaultResourceOverrides, keys: 1 },
    })
    await dialog.getByRole('button', { name: '核对变更' }).click()
    await dialog.getByLabel('调整原因').fill('本窗口调整')
    await dialog.getByRole('button', { name: '确认保存' }).click()
    await expect(dialog.getByRole('alert')).toContainText('配额已变更')
    await dialog.getByRole('button', { name: '重新读取' }).click()
    await expect(keys).toHaveValue('1')
    // 测试服务仅在本机运行，仅模拟远程部署的状态展示。
    await page.route('**/api/chatgpt/status', (route) =>
      route.fulfill({
        json: { local: true, remote: true, profiles: [], welcome: false },
      }),
    )
    await page.goto('/keys?scope=chatgpt')
    const memberDialog = page.getByRole('dialog')
    await memberDialog.getByLabel('密钥名称').fill('唯一名额')
    await memberDialog.getByRole('checkbox').check()
    await memberDialog.getByRole('button', { name: '创建密钥' }).click()
    await expect(memberDialog.getByRole('button', { name: '复制密钥' })).toBeVisible()
    await expect(page.locator('main')).toContainText('工作空间密钥已达到 1 把上限')
    await expect(memberDialog).toContainText('仅限本人调用当前部署的 ChatGPT 套餐号池')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('button', { name: '创建密钥' })).toBeDisabled()
  } finally {
    await owner.close()
  }
})
