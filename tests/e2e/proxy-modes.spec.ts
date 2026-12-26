import { expect, provision, test } from './fixture'

test('添加 ISP 三模式 Tab 切换、键盘导航、快速解析自动切 Tab 与窄屏适配', async ({ page }) => {
  await provision(page.request, '主线路')
  await page.goto('/proxy')
  await page.getByRole('button', { name: '添加线路' }).click()
  const dialog = page.getByRole('dialog')

  const directTab = dialog.getByRole('tab', { name: /直连 \/ SOCKS5/ })
  const localTab = dialog.getByRole('tab', { name: /本地核心/ })
  const externalTab = dialog.getByRole('tab', { name: /外置核心/ })

  await expect(directTab).toHaveAttribute('aria-selected', 'true')
  await expect(dialog.locator('#proxy-mode-panel')).toBeVisible()
  await expect(dialog.getByText('认证用户名（可选）')).toBeVisible()

  // 键盘方向键切换 Tab
  await directTab.focus()
  await page.keyboard.press('ArrowRight')
  await expect(localTab).toHaveAttribute('aria-selected', 'true')
  await expect(dialog.getByLabel('接入协议')).toBeVisible()
  await expect(dialog.getByText('ROUTER_PROXY_CORE_BIN')).toBeVisible()
  await expect(dialog.getByRole('button', { name: '检测连接与出口' })).toBeDisabled()

  await page.keyboard.press('ArrowRight')
  await expect(externalTab).toHaveAttribute('aria-selected', 'true')
  await expect(dialog.getByText('ROUTER_PROXY_EXTERNAL_URL')).toBeVisible()

  await page.keyboard.press('Home')
  await expect(directTab).toHaveAttribute('aria-selected', 'true')

  // 快速解析 hy2:// 自动切换到本地核心 Tab
  const quick = dialog.locator('#quick')
  await quick.fill('hy2://demo-secret@node.example.com:443?sni=node.example.com#Hy2-Demo')
  await dialog.getByRole('button', { name: '解析填入' }).click()
  await expect(localTab).toHaveAttribute('aria-selected', 'true')
  await expect(dialog.getByLabel('接入协议')).toHaveAttribute('data-value', 'hysteria2')
  await expect(quick).toHaveValue('')

  // 跨断点检查（含 320px 移动端与暗色主题）无整页横向滚动
  for (const width of [1440, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    )
    expect(overflow, `width=${width}`).toBe(false)
  }

  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await page.getByRole('button', { name: '切换为暗色模式' }).click()
  const darkOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1,
  )
  expect(darkOverflow).toBe(false)
})
