import type { Page } from '@playwright/test'
import { simulatedCallback } from '../integration/plan-fixture'
import { expect, post, provision, state, test, chooseOption, optionTexts } from './fixture'

async function spare(page: Page) {
  const probe = await post(page.request, 'lines/check', {
    host: '127.0.0.1',
    port: 4179,
    username: 'test-second',
    password: 'test-proxy',
  })
  const { id } = await post(page.request, 'lines/create', {
    ticket: probe.ticket,
    name: '辅助出口',
    note: '',
  })
  return String(id)
}

test('API 账号确认备用、策略切换、模拟主线路故障和恢复、更换主线并移除备用', async ({ page }) => {
  const { line } = await provision(page.request, '常用出口')
  const backupId = await spare(page)
  await page.goto('/accounts')
  const row = page.locator('.account-list .resource-row')
  const open = row.getByRole('button', { name: '线路管理' })
  const dialog = page.getByRole('dialog', { name: '线路管理' })
  const primary = dialog.getByLabel('主线路', { exact: true })
  const backup = dialog.getByLabel('备用线路', { exact: true })
  const policy = dialog.getByLabel('切换策略', { exact: true })
  const consent = dialog.getByRole('checkbox')
  const save = dialog.getByRole('button', { name: '保存线路' })
  await open.click()
  await expect(primary).toHaveAttribute('data-value', line.id)
  expect(await optionTexts(backup)).toHaveLength(2)
  await expect(policy).toBeDisabled()
  await chooseOption(backup, backupId)
  await expect(save).toBeDisabled()
  await consent.check()
  await chooseOption(policy, 'auto')
  await expect(consent).not.toBeChecked()
  await expect(save).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(open).toBeFocused()
  expect((await state(page.request)).workspace?.accounts[0].backupLineId).toBeUndefined()
  await open.click()
  await chooseOption(backup, backupId)
  await chooseOption(policy, 'auto')
  await consent.check()
  await save.click()
  await expect(dialog).toHaveCount(0)
  await expect(row).toContainText('自动切换')
  await expect(row).toContainText('当前出口 · 主线路 · 常用出口')
  await page.route('**/api/session?*', async (route) => {
    const response = await route.fetch()
    const json = await response.json()
    for (const l of json.workspace.lines) if (l.id === line.id) l.healthy = false
    await route.fulfill({ response, json })
  })
  await page.reload()
  await expect(row).toContainText('当前出口 · 备用线路 · 辅助出口')
  await expect(row).toContainText('主线路不可用')
  await page.unroute('**/api/session?*')
  await page.reload()
  await expect(row).toContainText('当前出口 · 主线路 · 常用出口')
  await open.click()
  await expect(policy).toHaveAttribute('data-value', 'auto')
  await chooseOption(policy, 'backup')
  await consent.check()
  await save.click()
  await expect(row).toContainText('当前出口 · 备用线路 · 辅助出口')
  await open.click()
  await chooseOption(primary, backupId)
  await expect(backup).toHaveAttribute('data-value', '')
  await expect(policy).toHaveAttribute('data-value', 'primary')
  await expect(dialog).toContainText('将移除该账号的备用线路')
  await consent.check()
  await save.click()
  await expect(dialog).toHaveCount(0)
  const account = (await state(page.request)).workspace!.accounts[0]
  expect(account.lineId).toBe(backupId)
  expect(account.backupLineId).toBeUndefined()
})

test('套餐主线只能通过重新授权更换，确认仅备用后本机对话显示生效出口', async ({ page }) => {
  const { line } = await provision(page.request, '常用出口')
  const backupId = await spare(page)
  const path = 'chatgpt/connect/'
  const { flow } = await post(page.request, path + 'lock', {
    lineId: line.id,
    exitIp: '203.0.113.37',
    confirm: true,
  })
  const { url } = await post(page.request, path + 'generate', { flow, confirm: true })
  // 仅请求本机启动地址与回调，授权页面由测试供应商模拟。
  expect(/^http:\/\/127\.0\.0\.1:\d+\/auth\/start\?/.test(url)).toBe(true)
  const launch = await page.request.get(url, { maxRedirects: 0 })
  expect(launch.status()).toBe(303)
  const callback = simulatedCallback(new URL(launch.headers().location))
  expect(callback.hostname).toBe('127.0.0.1')
  const received = await page.request.get(callback.href, { maxRedirects: 0 })
  expect(received.status()).toBe(303)
  await expect
    .poll(async () => (await post(page.request, path + 'progress', { flow })).phase)
    .toBe('verified')
  await post(page.request, path + 'complete', { flow, confirm: true })
  await page.goto('/accounts')
  await page.getByRole('button', { name: '切换为暗色模式' }).click()
  await page.setViewportSize({ width: 320, height: 700 })
  const row = page.locator('.plan-account')
  const open = row.getByRole('button', { name: '线路管理' })
  const dialog = page.getByRole('dialog', { name: '线路管理' })
  await open.click()
  await expect(dialog.getByLabel('主线路', { exact: true })).toBeDisabled()
  await chooseOption(dialog.getByLabel('备用线路', { exact: true }), backupId)
  await chooseOption(dialog.getByLabel('切换策略', { exact: true }), 'backup')
  await expect(dialog).toContainText('保存后预计出口 · 备用线路 · 辅助出口')
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '保存线路' }).click()
  await expect(row).toContainText('当前出口 · 备用线路 · 辅助出口')
  await open.click()
  await dialog.getByRole('button', { name: '重新授权' }).click()
  await expect(page.getByRole('dialog', { name: '连接 ChatGPT 账号' })).toContainText(
    '备用线路也会解除绑定',
  )
  await page.keyboard.press('Escape')
  await row.getByRole('button', { name: '打开对话' }).click()
  await page.getByRole('button', { name: '知道了' }).click()
  await expect(page.getByText('套餐出口 · 备用线路 · 辅助出口 · 203.0.113.37')).toBeVisible()
  await expect(page.getByLabel('套餐模型', { exact: true })).toHaveAttribute(
    'data-value',
    'test-model',
  )
})
