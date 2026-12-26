import type { Page } from '@playwright/test'
import {
  expect,
  post,
  provision,
  proxyAddress,
  state,
  test,
  chooseOption,
  optionTexts,
} from './fixture'

async function openLineDrawer(page: Page, name: string) {
  await page.locator('button.proxy-line').filter({ hasText: name }).click()
  const dialog = page.getByRole('dialog', { name })
  await expect(dialog).toBeVisible()
  return dialog
}

async function closeDrawer(page: Page) {
  await page.keyboard.press('Escape')
  await expect(page.locator('dialog[open]')).toHaveCount(0)
}

test('线路监控支持独立设置间隔、手动检测、刷新状态和主备占用保护', async ({ page }) => {
  const { line, account } = await provision(page.request, '主线路')
  const { hostname, port, username, password } = new URL(proxyAddress)
  const checked = await post(page.request, 'lines/check', {
    host: hostname,
    port: Number(port),
    username,
    password,
  })
  const backup = await post(page.request, 'lines/create', {
    ticket: checked.ticket,
    name: '备用线路',
    note: '',
  })
  await page.goto('/proxy')

  const mainDialog = await openLineDrawer(page, '主线路')
  await expect(mainDialog.getByRole('button', { name: '删除线路 主线路' })).toBeDisabled()
  await expect(mainDialog.getByLabel('模型请求统计').locator('dd')).toHaveText([
    '1',
    '100%',
    '0%',
    /^\d+ ms$/,
  ])
  await closeDrawer(page)

  const spareDialog = await openLineDrawer(page, '备用线路')
  const metrics = spareDialog.getByLabel('模型请求统计').locator('dd')
  await expect(metrics).toHaveText(['0', '—', '—', '—'])
  const interval = spareDialog.getByRole('combobox', { name: '定时检测' })
  await expect(interval).toHaveAttribute('data-value', '5')
  expect(await optionTexts(interval)).toEqual([
    '关闭',
    '每 1 分钟',
    '每 5 分钟',
    '每 15 分钟',
    '每 30 分钟',
    '每 60 分钟',
  ])
  await chooseOption(interval, '0')
  await expect(spareDialog).toContainText('定时检测已关闭')
  await closeDrawer(page)

  await page.reload()
  const spareAfterReload = await openLineDrawer(page, '备用线路')
  await expect(spareAfterReload.getByRole('combobox', { name: '定时检测' })).toHaveAttribute(
    'data-value',
    '0',
  )
  await closeDrawer(page)

  const mainAgain = await openLineDrawer(page, '主线路')
  await expect(mainAgain.getByLabel('定时检测')).toHaveAttribute('data-value', '5')
  await closeDrawer(page)

  const spareLive = await openLineDrawer(page, '备用线路')
  await spareLive.getByRole('button', { name: '重新检测' }).click()
  await expect(page.getByText('已更新出口检测结果')).toBeVisible()
  await expect(spareLive.getByLabel('模型请求统计').locator('dd')).toHaveText(['0', '—', '—', '—'])
  await chooseOption(spareLive.getByRole('combobox', { name: '定时检测' }), '15')
  await expect(spareLive).toContainText('预计下次')
  const saved = (await state(page.request)).workspace!.lines.find((l) => l.id === backup.id)!
  expect(saved.nextCheckAt).toBe(saved.checkedAt + 15 * 60000)

  const remove = spareLive.getByRole('button', { name: '删除线路 备用线路' })
  await remove.click()
  await spareLive.getByRole('button', { name: '取消' }).click()
  await expect(remove).toBeEnabled()
  await closeDrawer(page)

  await post(page.request, 'accounts/route', {
    id: account.id,
    lineId: line.id,
    backupLineId: backup.id,
    backupExitIp: checked.exitIp,
    policy: 'auto',
    confirm: true,
  })
  await page.getByRole('button', { name: '刷新状态' }).click()
  const mainBound = await openLineDrawer(page, '主线路')
  await expect(mainBound).toContainText('主用 1 · 备用 0')
  await closeDrawer(page)
  const spareBound = await openLineDrawer(page, '备用线路')
  await expect(spareBound).toContainText('主用 0 · 备用 1')
  await expect(spareBound.getByRole('button', { name: '删除线路 备用线路' })).toBeDisabled()
  await closeDrawer(page)

  await page.getByRole('button', { name: '添加线路' }).click()
  await expect(page.getByLabel('ISP 名称')).toBeFocused()
})

test('失败线路区分上次可用 IP 和历史出口，深浅主题及窄屏可读', async ({ page }) => {
  const snapshot = await state(page.request)
  const name = 'ISP-'.repeat(16)
  snapshot.workspace!.lines = [
    {
      id: 'line',
      name,
      host: 'proxy.example.com',
      port: 1080,
      note: '备用',
      healthy: false,
      exitIp: '2001:db8:8a2e:370:7334:ccac:fa18:4445',
      previousIp: '203.0.113.123',
      changedAt: Date.now() - 1200000,
      checkedAt: Date.now(),
      nextCheckAt: Date.now() + 300000,
      latency: 32,
      failures: 2,
      metrics: { requests: 4, successes: 3, failures: 1, averageMs: 842 },
    },
  ]
  await page.route('**/api/session?*', (route) => route.fulfill({ json: snapshot }))
  await page.goto('/proxy')
  const row = await openLineDrawer(page, name.slice(0, 12))
  await expect(row).toContainText('线路不可用')
  await expect(row).toContainText('上次可用 IP')
  await expect(row).toContainText(/出口 IP 上次变更于 .+，原 IP 203\.0\.113\.123/)
  await expect(row.getByLabel('出口检测').locator('dd')).toHaveText([/^2001:db8:/, '32 ms', '2 次'])
  await expect(row.getByLabel('模型请求统计').locator('dd')).toHaveText([
    '4',
    '75%',
    '25%',
    '842 ms',
  ])
  for (const [width, height] of [
    [1440, 960],
    [1024, 768],
    [390, 844],
    [320, 720],
  ]) {
    if (width === 390) {
      await closeDrawer(page)
      await page.setViewportSize({ width, height })
      await page.getByRole('button', { name: '切换为暗色模式' }).click()
      await openLineDrawer(page, name.slice(0, 12))
    } else {
      await page.setViewportSize({ width, height })
    }
    await expect(row.getByRole('button', { name: '重新检测' })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )
  }
})
