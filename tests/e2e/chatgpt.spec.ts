import { spawn } from 'node:child_process'
import type { Page } from '@playwright/test'
import { test, expect, chooseOption, optionTexts } from './fixture'
import { simulatedCallback } from '../integration/plan-fixture'

// 只获取本机 303，不让浏览器或测试进程访问真实授权服务。
async function simulate(page: Page, modes: string[] = []) {
  await page.route('**/api/chatgpt/authorize?*', async (route) => {
    const reply = await route.fetch({ maxRedirects: 0 })
    expect(reply.status()).toBe(303)
    const url = new URL(reply.headers().location)
    expect(url.origin + url.pathname).toBe('https://auth.openai.com/api/accounts/authorize')
    expect(url.searchParams.has('code_verifier')).toBe(false)
    const callback = simulatedCallback(url, modes.shift())
    expect(callback.hostname).toBe('127.0.0.1')
    await route.fulfill({
      status: 303,
      headers: { Location: callback.href, 'Cache-Control': 'no-store' },
    })
  })
}
test('从我的号池连接套餐，确认用量，选择模型并发送，清空与限额处理', async ({ page }, info) => {
  await simulate(page)
  await page.goto('/accounts')
  await page.getByRole('link', { name: '本机对话' }).click()
  const start = page.getByRole('button', { name: 'Continue with ChatGPT' })
  await expect(start).toBeVisible()
  await page.locator('main').screenshot({ path: info.outputPath('intro.png') })
  await start.click()
  const modal = page.getByRole('dialog')
  await expect(modal).toContainText('已连接你的 ChatGPT 套餐')
  await modal.getByText('知道了').click()
  await expect(modal).toHaveCount(0)
  await expect(page).toHaveURL(/\/chatgpt$/)
  await expect(page.getByText('套餐出口 · 本机直连 OpenAI')).toBeVisible()
  const models = page.getByLabel('套餐模型', { exact: true })
  await expect(models).toHaveAttribute('data-value', 'test-model')
  await chooseOption(models, 'second-model')
  expect(await optionTexts(models)).toHaveLength(2)
  const draft = page.getByRole('textbox', { name: '发送给 ChatGPT 的消息' })
  const send = page.getByRole('button', { name: '发送', exact: true })
  await expect(send).toBeDisabled()
  await draft.fill('本机示例')
  await send.click()
  await expect(page.getByRole('log')).toContainText('你好，这是一条本机测试回答。')
  await page.screenshot({
    path: info.outputPath('chat.png'),
    mask: [page.locator('.profile small')],
  })
  await page.getByRole('button', { name: '清空对话' }).click()
  await expect(page.getByRole('log')).not.toContainText('本机示例')
  await draft.fill('fail')
  await draft.press('Enter')
  const alert = page.getByRole('alert')
  await expect(alert).toContainText('达到 ChatGPT 套餐或应用限额')
  await expect(alert.getByRole('link', { name: '管理用量' })).toHaveAttribute(
    'href',
    'https://chatgpt.com/settings/usage',
  )
  await expect(send).toBeDisabled()
  await alert.getByText('重新检查').click()
  await expect(send).toBeEnabled()
  let attempts = 0
  page.on('request', (r) => {
    if (r.url().endsWith('/api/chatgpt/chat')) attempts++
  })
  await draft.fill('stall')
  await send.click()
  await expect(page.getByRole('log')).toContainText('你好，')
  await page.getByRole('button', { name: '停止', exact: true }).click()
  await expect(page.getByText(/已停止回答/)).toBeVisible()
  await expect(draft).toHaveValue('stall')
  expect(attempts).toBe(1)
  await page.reload()
  await expect(models).toHaveAttribute('data-value', 'test-model')
  await expect(modal).toHaveCount(0)
  await expect(draft).toHaveValue('')
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toMatch(
    /fixture-|oaiapp_|id_token|nonce|本机示例|person@example/,
  )
  await page.getByRole('main').getByRole('link', { name: '使用记录' }).click()
  await expect(page.locator('table')).toContainText('ChatGPT 对话')
  await expect(page.locator('table')).toContainText('ChatGPT 套餐')

  // 成功请求的 12 个输入 Token 中有 2 个命中缓存，限额和中断记录没有输入用量。
  const rate = page.locator('.usage-stat').filter({ hasText: '缓存命中率' }).locator('strong')
  await expect(rate).toHaveText('16.7%')
  const column = await page
    .getByRole('columnheader', { name: '缓存命中率' })
    .evaluate((cell: HTMLTableCellElement) => cell.cellIndex)
  const detail = page.locator('tbody tr').getByRole('cell').nth(column)
  const filtered = page.locator('.usage-filter-cache strong')
  const status = page.getByLabel('状态', { exact: true })
  await chooseOption(status, '200')
  await expect(detail).toHaveText('16.7%')
  await expect(filtered).toHaveText('16.7%')
  await chooseOption(status, '429')
  await expect(detail).toHaveText('—')
  await expect(filtered).toHaveText('—')
  await expect(rate).toHaveText('16.7%')
})

test('拒绝、仅身份、补授权与切换，退出后重新登录并移除，窄屏深色模式', async ({ page }, info) => {
  await simulate(page, ['denied', 'identity'])
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/settings')
  await page.getByRole('button', { name: '套餐与调度', exact: true }).click()
  await page.getByRole('link', { name: '管理 ChatGPT 连接' }).click()
  const start = page.getByRole('button', { name: 'Continue with ChatGPT' })
  await expect(start).toBeVisible()
  await page.screenshot({ path: info.outputPath('mobile.png'), fullPage: true })
  await start.click()
  await expect(page.getByRole('alert')).toContainText('已取消本次授权')
  await start.click()
  await expect(page.getByText('仅身份', { exact: true })).toBeVisible()
  await expect(page.getByRole('textbox')).toHaveCount(0)
  await start.click()
  const modal = page.getByRole('dialog')
  await modal.getByText('知道了').click()
  const manage = page.getByRole('button', { name: '管理账号' })
  await expect(page.getByRole('button', { name: '发送', exact: true })).toBeInViewport({ ratio: 1 })
  await manage.click()
  await page.getByRole('button', { name: '连接其他账号' }).click()
  await manage.click()
  const selector = page.getByLabel('选择连接')
  expect(await optionTexts(selector)).toHaveLength(2)
  await chooseOption(selector, { index: 0 })
  await expect(page.getByLabel('套餐模型', { exact: true })).toHaveAttribute(
    'data-value',
    'test-model',
  )
  await page.getByRole('button', { name: '切换为暗色模式' }).click()
  await page.setViewportSize({ width: 320, height: 700 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  await expect(page.getByRole('button', { name: '连接其他账号' })).toBeEnabled()
  await page.getByRole('button', { name: '收起管理' }).click()
  await expect(page.getByRole('button', { name: '发送', exact: true })).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: info.outputPath('chat-mobile.png'), fullPage: true })
  await manage.click()
  await page.getByRole('button', { name: '退出 ChatGPT' }).click()
  await modal.getByText('取消').click()
  await page.getByRole('button', { name: '退出 ChatGPT' }).click()
  await modal.getByRole('button', { name: '退出 ChatGPT' }).click()
  await expect(page.getByText('已退出', { exact: true })).toBeVisible()
  await start.click()
  await expect(page.getByText('套餐已连接', { exact: true })).toBeVisible()
  await expect(modal).toHaveCount(0)
  await manage.click()
  await page.getByRole('button', { name: '移除连接' }).click()
  await modal.getByRole('button', { name: '移除连接' }).click()
  expect(await optionTexts(selector)).toHaveLength(1)
})

test('终端和网页使用同一授权，断开后禁止请求', async ({ page, baseURL }) => {
  await simulate(page)
  await page.goto('/chatgpt')
  await page.getByRole('button', { name: 'Continue with ChatGPT' }).click()
  await page.getByRole('dialog').getByText('知道了').click()
  const cli = spawn(process.execPath, [
    '--experimental-strip-types',
    'scripts/chatgpt.ts',
    '--port',
    new URL(baseURL!).port,
  ])
  let transcript = ''
  cli.stdout.setEncoding('utf8').on('data', (part) => {
    transcript += part
  })
  let error = ''
  cli.stderr.setEncoding('utf8').on('data', (part) => {
    error += part
  })
  const code = () => transcript.match(/配对码 (\d{8})/)?.[1]
  try {
    await expect.poll(() => !!code()).toBe(true)
    await page.getByRole('button', { name: '本机终端' }).click()
    const modal = page.getByRole('dialog')
    await modal.getByLabel('终端配对码').fill(code()!)
    await modal.getByRole('button', { name: '允许终端连接' }).click()
    await expect.poll(() => transcript.includes('[示例模型]')).toBe(true)
    cli.stdin.write('/models\n/model 2\n本机 CLI 的测试消息\n')
    await expect.poll(() => transcript.includes('本机测试回答。')).toBe(true)
    expect(transcript.includes('[第二个模型]')).toBe(true)
    expect(transcript).not.toMatch(/oaiapp_|fixture-access-|fixture-renew-|person@example/)
    await page.getByRole('button', { name: '断开本机终端' }).click()
    await expect(page.getByRole('button', { name: '本机终端' })).toBeVisible()
    cli.stdin.write('不要发送\n')
    await expect.poll(() => cli.exitCode).toBe(1)
    expect(error).toContain('终端连接已失效')
    await page.goto('/usage')
    await expect(page.locator('tbody tr')).toHaveCount(1)
    await expect(page.locator('table')).toContainText('ChatGPT 套餐 · 终端')
    await expect(page.locator('table')).toContainText('second-model')
  } finally {
    if (cli.exitCode === null) cli.kill('SIGTERM')
  }
})
