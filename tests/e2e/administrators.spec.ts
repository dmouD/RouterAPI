import type { Locator } from '@playwright/test'
import { adminTest as test, chooseOption, expect, post, state } from './fixture'

const owner = { email: 'admin@example.org', password: 'fixture-password' }

async function confirm(dialog: Locator, action: string, reason: string) {
  await dialog.getByLabel('操作原因').fill(reason)
  await dialog.getByLabel('你的登录密码').fill(owner.password)
  await dialog.getByRole('button', { name: action }).click()
}

test('超级管理员授予、修改和撤销权限，旧会话即时失效，委派者仅能访问授权页面', async ({
  page,
  member,
  browser,
  baseURL,
}) => {
  test.setTimeout(60_000)
  const id = (await state(page.request)).workspace!.user.id
  const manager = await browser.newPage({ baseURL, locale: 'zh-CN' })
  try {
    await post(manager.request, 'login', owner)
    await manager.goto('/admin/administrators')
    const main = manager.locator('main')
    const table = main.getByRole('region', { name: '管理员列表' })
    const target = table.getByRole('row').filter({ hasText: id.slice(0, 8) })
    const dialog = manager.getByRole('dialog')
    await expect(manager).toHaveTitle('管理员管理 · RouterAPI')
    await expect(table.getByRole('row').filter({ hasText: '超级管理员' })).toContainText('受保护')
    await main.getByRole('link', { name: '选择用户授权' }).click()
    await expect(main.getByLabel('用户角色')).toHaveAttribute('data-value', 'user')
    await main.getByLabel('搜索用户').fill(member.email)
    await main.getByRole('button', { name: '搜索', exact: true }).click()
    await main
      .getByRole('row')
      .filter({ hasText: id.slice(0, 8) })
      .getByRole('link', { name: '查看详情' })
      .click()

    const manage = main.getByRole('button', { name: '管理权限', exact: true })
    await manage.click()
    const presets = dialog.getByLabel('权限预设')
    await expect(presets).toBeFocused()
    await expect(presets).toHaveText('只读管理员')
    await expect(dialog.getByLabel('授权有效期')).toHaveText('7 天')
    await manager.keyboard.press('Escape')
    await expect(manage).toBeFocused()
    await manage.click()
    await chooseOption(presets, '配置管理员')
    await expect(dialog.getByRole('checkbox', { name: '管理上游服务' })).toBeChecked()
    await expect(dialog.getByRole('checkbox', { name: '管理模型映射' })).toBeChecked()
    await expect(dialog).toContainText('上游或模型配置影响全站')
    await chooseOption(presets, '自定义')
    const notes = dialog.getByRole('checkbox', { name: '编辑用户备注' })
    const users = dialog.getByRole('checkbox', { name: '查看用户信息' })
    const cdk = dialog.getByRole('checkbox', { name: '签发 CDK' })
    const invitations = dialog.getByRole('checkbox', { name: '查看邀请与 CDK' })
    await notes.check()
    await expect(users).toBeChecked()
    await users.uncheck()
    await expect(notes).not.toBeChecked()
    await cdk.check()
    await expect(invitations).toBeChecked()
    await invitations.uncheck()
    await expect(cdk).not.toBeChecked()
    await dialog.getByLabel('操作原因').fill('按需分配配额管理权限')
    const grant = dialog.getByRole('button', { name: '确认授权' })
    await expect(grant).toBeDisabled()
    await chooseOption(presets, '额度管理员')
    await expect(dialog.getByRole('checkbox', { name: '管理资源配额' })).toBeChecked()
    const password = dialog.getByLabel('你的登录密码')
    await password.fill('incorrect')
    await grant.click()
    await expect(dialog.getByRole('alert')).toContainText('密码')
    await expect(password).toHaveValue('')
    await password.fill(owner.password)
    await grant.click()
    await expect(dialog).toHaveCount(0)
    await expect(manage).toBeFocused()
    expect((await state(page.request)).workspace).toBeNull()
    await post(page.request, 'login', member)
    const granted = (await state(page.request)).workspace!.user
    expect(granted.role).toBe('admin')
    expect(granted.permissions).toEqual(['users', 'usage', 'quotas'])
    expect(granted.expires).toBeGreaterThan(Date.now())

    await page.goto('/guide')
    await page.getByRole('link', { name: '管理后台' }).click()
    const nav = page.getByRole('navigation', { name: '管理后台' })
    await expect(nav.getByRole('link', { name: '用户管理' })).toBeVisible()
    await expect(nav.getByRole('link', { name: '管理员管理' })).toHaveCount(0)
    await expect(nav.getByRole('link', { name: '操作审计' })).toHaveCount(0)
    await expect(nav.getByRole('link', { name: '请求日志' })).toHaveCount(0)
    await page.getByRole('button', { name: '快速跳转' }).click()
    await page.getByRole('combobox', { name: '搜索页面' }).fill('管理员管理')
    await expect(page.getByText('没有找到匹配的页面')).toBeVisible()
    await page.keyboard.press('Escape')
    await page.goto('/admin/users/' + id)
    await expect(page.getByRole('heading', { name: '账号资源' })).toBeVisible()
    await expect(page.getByRole('button', { name: '管理权限' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: '添加备注' })).toHaveCount(0)
    await page.goto('/admin/administrators')
    await expect(page.getByRole('heading', { name: '权限不足' })).toBeVisible()

    await manager
      .getByRole('navigation', { name: '管理后台' })
      .getByRole('link', { name: '管理员管理' })
      .click()
    await expect(target).toContainText('额度管理员')
    await target.getByRole('button', { name: '编辑' }).click()
    await expect(dialog.getByLabel('授权有效期')).toHaveText('保留原期限')
    await chooseOption(presets, '审计管理员')
    await confirm(dialog, '保存修改', '调整为审计职责')
    await expect(target).toContainText('审计管理员')
    await expect(target.getByRole('button', { name: '编辑' })).toBeFocused()
    expect((await state(page.request)).workspace).toBeNull()
    await post(page.request, 'login', member)
    const edited = (await state(page.request)).workspace!.user
    expect(edited.expires).toBe(granted.expires)
    expect(edited.permissions).toEqual(['usage', 'requests', 'audit'])

    const revoke = target.getByRole('button', { name: '撤销' })
    await revoke.click()
    await expect(dialog).toContainText('立即失去')
    await dialog.getByRole('button', { name: '取消' }).click()
    await expect(revoke).toBeFocused()
    await revoke.click()
    await confirm(dialog, '确认撤销', '临时管理任务完成')
    await expect(dialog).toHaveCount(0)
    await expect(table).toBeVisible()
    await expect(target).toHaveCount(0)
    await expect(main.getByRole('link', { name: '选择用户授权' })).toBeFocused()
    expect((await state(page.request)).workspace).toBeNull()
    await post(page.request, 'login', member)
    const restored = (await state(page.request)).workspace!.user
    expect(restored).toMatchObject({ id, role: 'user', admin: false, permissions: [] })
    await page.goto('/guide')
    await expect(page.getByRole('heading', { name: '接入指南', level: 1 })).toBeVisible()
    await expect(page.getByRole('link', { name: '管理后台' })).toHaveCount(0)
  } finally {
    await manager.close()
  }
})

test('授权过期和修改冲突有明确反馈，管理员列表和授权表单适配明暗主题与窄屏', async ({ page }) => {
  test.setTimeout(45_000)
  const id = (await state(page.request)).workspace!.user.id
  await post(page.request, 'login', owner)
  await page.goto('/admin/users/' + id)
  await page.getByRole('button', { name: '管理权限', exact: true }).click()
  const dialog = page.getByRole('dialog')
  const duration = dialog.getByLabel('授权有效期')
  await chooseOption(duration, '指定日期和时间')
  await dialog.getByLabel('到期时间（本地时间）').fill('2020-01-01T00:00')
  await confirm(dialog, '确认授权', '测试时间校验')
  await expect(dialog.getByRole('alert')).toContainText('请选择将来的日期')
  await chooseOption(duration, '永久有效')
  // 模拟同一超级管理员在另一个页面授予临时权限。
  await post(page.request, 'admin/save-administrator', {
    userId: id,
    version: 0,
    permissions: ['overview'],
    expires: Date.now() + 3500,
    reason: '临时查看概览',
    password: owner.password,
  })
  await confirm(dialog, '确认授权', '仅提交过期表单')
  await expect(dialog.getByRole('alert')).toContainText('权限已变更')
  await expect(dialog.getByLabel('你的登录密码')).toHaveValue('')
  await dialog.getByRole('button', { name: '重新读取' }).click()
  await expect(dialog.getByLabel('操作原因')).toHaveValue('')
  await page.keyboard.press('Escape')
  await page.goto('/admin/administrators')
  const table = page.getByRole('region', { name: '管理员列表' })
  const row = table.getByRole('row').filter({ hasText: id.slice(0, 8) })
  await expect(row).toContainText('已到期', { timeout: 10_000 })
  await expect(row.getByRole('button', { name: '撤销' })).toHaveCount(0)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  for (const [width, height] of [
    [1440, 960],
    [1024, 768],
    [390, 844],
    [320, 700],
  ]) {
    await page.setViewportSize({ width, height })
    if (width === 390) await page.getByRole('button', { name: /切换为.*色模式/ }).click()
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
    ).toBeLessThanOrEqual(0)
    const grant = row.getByRole('button', { name: '重新授权' })
    await grant.click()
    await chooseOption(duration, '指定日期和时间')
    await expect(dialog.getByLabel('到期时间（本地时间）')).toBeVisible()
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.keyboard.press('Escape')
    await expect(grant).toBeFocused()
  }
  expect(errors).toEqual([])
})
