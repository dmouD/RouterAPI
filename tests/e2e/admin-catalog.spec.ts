import { randomUUID } from 'node:crypto'
import type { Locator, Page } from '@playwright/test'
import { chooseOption, expect, post, provision, state, test } from './fixture'

const admin = { email: 'admin@example.org', password: 'fixture-password' }
const upstream = { name: '集成环境', url: 'https://upstream.test/v1', protocol: 'chat_completions' }

const button = (parent: Page | Locator, name: string) =>
  parent.getByRole('button', { name, exact: true })
const row = (page: Page, name: string) =>
  page.getByRole('row').filter({ has: page.getByText(name, { exact: true }) })

test('配置管理员可从预设创建上游、用本人线路检测、为渠道固定协议并停用与恢复', async ({
  page,
  member,
}) => {
  test.setTimeout(60_000)
  const userId = (await state(page.request)).workspace!.user.id
  await post(page.request, 'login', admin)
  await post(page.request, 'admin/save-administrator', {
    userId,
    version: 0,
    expires: null,
    password: admin.password,
    reason: '维护上游配置',
    permissions: ['upstreams', 'models'],
  })
  await post(page.request, 'login', member)
  await provision(page.request)
  await page.goto('/channels')
  await page.locator('main').getByRole('link', { name: '上游管理' }).click()
  await expect(page).toHaveTitle('上游管理 · RouterAPI')
  const nav = page.getByRole('navigation', { name: '管理后台' })
  await expect(nav.getByRole('link', { name: '模型管理' })).toBeVisible()
  await expect(nav.getByRole('link', { name: '用户管理' })).toHaveCount(0)
  const dialog = page.getByRole('dialog')
  await expect(button(row(page, '默认上游'), '编辑')).toHaveCount(0)
  await expect(row(page, 'ChatGPT 官方套餐')).toContainText('固定端点')
  await button(page, '新增上游').click()
  const preset = dialog.getByLabel('供应商预设')
  await chooseOption(preset, 'New API')
  await expect(dialog.getByLabel('HTTPS 基址')).toHaveValue('')
  await chooseOption(preset, 'DeepSeek')
  await expect(dialog.getByLabel('HTTPS 基址')).toHaveValue('https://api.deepseek.com')
  await expect(dialog.getByLabel('上游协议')).toHaveAttribute('data-value', 'chat_completions')
  await dialog.getByLabel('上游名称').fill(upstream.name)
  await dialog.getByLabel('HTTPS 基址').fill(upstream.url + '/models')
  await button(dialog, '保存上游').click()
  await expect(dialog.getByRole('alert')).toContainText('去掉末尾的接口路径')
  await dialog.getByLabel('HTTPS 基址').fill(upstream.url)
  await button(dialog, '保存上游').click()
  const source = row(page, upstream.name)
  await expect(source).toContainText('已启用')
  await button(source, '检测').click()
  await expect(dialog).toContainText('不使用账号凭据')
  await button(dialog, '确认检测').click()
  await expect(dialog.getByRole('status')).toContainText('HTTP 401')
  await expect(dialog.getByRole('status')).toContainText('尚未验证账号和模型')
  await button(dialog, '关闭检测').click()
  await button(source, '删除上游 ' + upstream.name).click()
  await button(dialog, '取消').click()
  const id = (await state(page.request)).workspace!.upstreams.find(
    (item) => item.name === upstream.name,
  )!.id
  await page.locator('main').getByRole('link', { name: '渠道管理' }).click()
  await button(page, '新建渠道').click()
  await dialog.getByLabel('渠道名称').fill('自动选择协议')
  await chooseOption(dialog.getByLabel('上游服务'), id)
  await expect(dialog.getByLabel('上游协议')).toBeDisabled()
  await expect(dialog.getByLabel('上游协议')).toHaveAttribute('data-value', 'chat_completions')
  await button(dialog, '创建渠道').click()
  const channel = page.getByRole('article', { name: '自动选择协议' })
  await expect(channel).toContainText('Chat Completions')
  await page.goto('/admin/upstreams')
  await expect(button(source, '删除上游 ' + upstream.name)).toBeDisabled()
  await button(source, '编辑').click()
  await expect(dialog.getByLabel('HTTPS 基址')).toBeDisabled()
  await expect(dialog.getByLabel('上游协议')).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(button(source, '编辑')).toBeFocused()
  await button(source, '停用').click()
  await expect(dialog).toContainText('1 个渠道')
  await button(dialog, '取消').click()
  await button(source, '停用').click()
  await button(dialog, '确认停用').click()
  await expect(source).toContainText('已停用')
  await page.goto('/channels')
  await expect(channel).toContainText('上游已停用')
  await page.goto('/admin/upstreams')
  await button(source, '启用').click()
  await button(dialog, '确认启用').click()
  await expect(source).toContainText('已启用')
  await page.goto('/channels')
  await button(channel, '删除渠道').click()
  await dialog.getByRole('button', { name: /删除/ }).click()
  await expect(channel).toHaveCount(0)
  await page.goto('/admin/upstreams')
  await button(source, '删除上游 ' + upstream.name).click()
  await button(dialog, '确认删除').click()
  await expect(row(page, '默认上游')).toBeVisible()
  await expect(source).toHaveCount(0)
  await post(page.request, 'login', admin)
  await post(page.request, 'admin/revoke-administrator', {
    userId,
    version: 1,
    password: admin.password,
    reason: '测试结束',
  })
})

test('从上游进入模型管理，按本人账号目录创建别名、修改目标和删除配置，接入指南同步生效', async ({
  page,
}) => {
  test.setTimeout(60_000)
  await post(page.request, 'login', admin)
  const id = (await post(page.request, 'admin/save-upstream', { ...upstream, name: '模型演示' })).id
  const origin = await provision(page.request, '模型演示线路')
  const { line } = origin
  const channel = await post(page.request, 'channels/create', {
    scope: 'api',
    name: '模型演示',
    upstreamId: id,
  })
  const discovered = await post(page.request, 'accounts/discover', {
    channelId: channel.id,
    lineId: line.id,
    token: 'fixture-' + randomUUID(),
  })
  const account = await post(page.request, 'accounts/create', {
    ticket: discovered.ticket,
    name: '演示账号',
    model: 'test-model',
    confirm: true,
  })
  const key = await post(page.request, 'keys/create', {
    name: '演示密钥',
    channelIds: [channel.id],
  })
  await page.goto('/admin/upstreams')
  await page.getByRole('link', { name: '管理 模型演示 的模型' }).click()
  await expect(page).toHaveURL('/admin/models?upstream=' + id)
  await expect(page.getByLabel('筛选上游')).toHaveAttribute('data-value', id)
  const dialog = page.getByRole('dialog')
  await button(page, '新增模型').click()
  await chooseOption(dialog.getByLabel('从我的账号目录填入'), 'test-model')
  await dialog.getByLabel('对外模型 ID').fill('other-model')
  await button(dialog, '保存模型').click()
  await expect(dialog.getByRole('alert')).toContainText('原始模型同名')
  await dialog.getByLabel('对外模型 ID').fill('studio-chat')
  await button(dialog, '保存模型').click()
  const alias = row(page, 'studio-chat')
  await expect(alias).toContainText('模型别名')
  await expect(page.getByLabel('筛选上游')).toHaveAttribute('data-value', id)
  await page.goto('/guide?keyId=' + key.id)
  await chooseOption(page.getByRole('combobox', { name: /Codex 可见模型/ }), 'studio-chat')
  await expect(page.locator('pre').first()).toContainText('model = "studio-chat"')
  await page.goBack()
  await button(alias, '编辑').click()
  await chooseOption(dialog.getByLabel('从我的账号目录填入'), 'other-model')
  await button(dialog, '保存模型').click()
  const confirm = page.getByRole('dialog', { name: '更改模型映射' })
  await expect(confirm).toContainText('test-model 改为 other-model')
  await button(confirm, '确认更改').click()
  await expect(alias).toContainText('other-model')
  const original = row(page, 'other-model').filter({ hasText: '本人目录' })
  await button(original, '停用').click()
  await button(dialog, '确认停用').click()
  await expect(alias).toContainText('原名已停用')
  await button(page, '删除模型配置 other-model').click()
  await button(dialog, '确认删除').click()
  await expect(alias).toContainText('已启用')
  await page.getByRole('searchbox', { name: '搜索模型 ID 或上游' }).fill('studio-chat')
  await button(alias, '删除模型配置 studio-chat').click()
  await button(dialog, '确认删除').click()
  await expect(page.getByText('没有匹配的模型')).toBeVisible()
  await page.reload()
  await expect(row(page, 'test-model')).toContainText('本人目录')
  await expect(alias).toHaveCount(0)
  for (const item of [key, origin.key]) await post(page.request, 'keys/delete', { id: item.id })
  for (const item of [account, origin.account])
    await post(page.request, 'accounts/delete', { id: item.id })
  await post(page.request, 'lines/delete', { id: line.id })
  await post(page.request, 'channels/delete', { id: channel.id, confirm: true })
  await post(page.request, 'admin/delete-upstream', { id, version: 1, confirm: true })
})

test('上游与模型页面支持暗色窄屏、Esc 和焦点恢复，对并发编辑提示版本变化', async ({ page }) => {
  test.setTimeout(60_000)
  await post(page.request, 'login', admin)
  const name = '长名称' + 'a'.repeat(54)
  const { id } = await post(page.request, 'admin/save-upstream', { ...upstream, name })
  const rule = await post(page.request, 'admin/save-model', {
    upstreamId: id,
    name: 'z'.repeat(200),
    target: 't'.repeat(200),
    enabled: true,
    confirm: true,
  })
  const issues: string[] = []
  page.on('pageerror', (e) => issues.push(e.name))
  const dialog = page.getByRole('dialog')
  for (const [path, action] of [
    ['upstreams', '新增上游'],
    ['models', '新增模型'],
  ]) {
    await page.goto('/admin/' + path)
    const add = button(page, action)
    await expect(row(page, name)).toBeVisible()
    for (const [width, height] of [
      [1440, 960],
      [1024, 768],
      [390, 844],
      [320, 700],
    ]) {
      await page.setViewportSize({ width, height })
      if (width === 390) await page.getByRole('button', { name: /切换为.*色模式/ }).click()
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
      expect(
        await page.locator('.admin-table-wrap').evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true)
      await add.click()
      await expect(dialog).toBeVisible()
      expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      await page.keyboard.press('Escape')
      await expect(add).toBeFocused()
    }
  }
  await page.goto('/admin/upstreams')
  await button(row(page, name), '编辑').click()
  await post(page.request, 'admin/save-upstream', {
    ...upstream,
    id,
    name: '另一页面已改名',
    version: 1,
    enabled: true,
    confirm: true,
  })
  await dialog.getByLabel('上游名称').fill('过期的修改')
  await button(dialog, '保存上游').click()
  await expect(dialog.getByRole('alert')).toContainText('配置已变更')
  await page.keyboard.press('Escape')
  await button(page, '刷新').click()
  await expect(row(page, '另一页面已改名')).toBeVisible()
  expect(issues).toEqual([])
  await post(page.request, 'admin/delete-model', { id: rule.id, version: 1, confirm: true })
  await post(page.request, 'admin/delete-upstream', { id, version: 2, confirm: true })
})
