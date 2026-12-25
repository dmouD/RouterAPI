import { expect, post, provision, proxyAddress, state, test } from './fixture'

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
  const main = page.getByRole('article', { name: '主线路' })
  const spare = page.getByRole('article', { name: '备用线路' })
  await expect(main.getByRole('button', { name: '删除线路 主线路' })).toBeDisabled()
  await expect(main.getByLabel('模型请求统计').locator('dd')).toHaveText([
    '1',
    '100%',
    '0%',
    /^\d+ ms$/,
  ])
  const metrics = spare.getByLabel('模型请求统计').locator('dd')
  await expect(metrics).toHaveText(['0', '—', '—', '—'])
  const interval = spare.getByRole('combobox', { name: '定时检测' })
  await expect(interval).toHaveValue('5')
  await expect(interval.locator('option')).toHaveText([
    '关闭',
    '每 1 分钟',
    '每 5 分钟',
    '每 15 分钟',
    '每 30 分钟',
    '每 60 分钟',
  ])
  await interval.selectOption('0')
  await expect(spare).toContainText('定时检测已关闭')
  await page.reload()
  await expect(interval).toHaveValue('0')
  await expect(main.getByLabel('定时检测')).toHaveValue('5')
  await spare.getByRole('button', { name: '重新检测' }).click()
  await expect(page.getByText('已更新出口检测结果')).toBeVisible()
  await expect(metrics).toHaveText(['0', '—', '—', '—'])
  await interval.selectOption('15')
  await expect(spare).toContainText('预计下次')
  const saved = (await state(page.request)).workspace!.lines.find((l) => l.id === backup.id)!
  expect(saved.nextCheckAt).toBe(saved.checkedAt + 15 * 60000)
  const remove = spare.getByRole('button', { name: '删除线路 备用线路' })
  await remove.click()
  await page.getByRole('dialog').getByRole('button', { name: '取消' }).click()
  await expect(remove).toBeEnabled()
  await post(page.request, 'accounts/route', {
    id: account.id,
    lineId: line.id,
    backupLineId: backup.id,
    backupExitIp: checked.exitIp,
    policy: 'auto',
    confirm: true,
  })
  await page.getByRole('button', { name: '刷新状态' }).click()
  await expect(main).toContainText('主用 1 · 备用 0')
  await expect(spare).toContainText('主用 0 · 备用 1')
  await expect(remove).toBeDisabled()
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
  const row = page.getByRole('article', { name })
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
    await page.setViewportSize({ width, height })
    if (width === 390) await page.getByRole('button', { name: '切换为暗色模式' }).click()
    await expect(row.getByRole('button', { name: '重新检测' })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )
  }
})
