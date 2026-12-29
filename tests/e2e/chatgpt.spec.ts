import { spawn } from 'node:child_process'
import type { Page } from '@playwright/test'
import { test, expect, chooseOption, optionTexts, post, provision, state } from './fixture'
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
test('CC Switch 指南按所选套餐密钥、模型和账号生成无密钥配置，不主动请求模型', async ({
  page,
  context,
  baseURL,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await simulate(page)
  await page.goto('/chatgpt')
  await page.getByRole('button', { name: 'Continue with ChatGPT' }).click()
  await page.getByRole('dialog').getByText('知道了').click()
  const { profiles } = await post(page.request, 'chatgpt/status')
  const id = profiles[0].id
  for (const model of ['test-model', 'second-model']) {
    await post(page.request, 'chatgpt/check', { id, model, confirm: true })
  }
  await post(page.request, 'chatgpt/pool', { id, join: true, confirm: true })
  const plan = await post(page.request, 'keys/create', {
    name: '桌面套餐',
    scope: 'chatgpt',
    confirm: true,
  })
  const ordinary = await post(page.request, 'keys/create', { name: '普通客户端' })
  const calls: string[] = []
  page.on('request', (req) => {
    const path = new URL(req.url()).pathname
    if (['/api/keys/reveal', '/api/chatgpt/check', '/v1/models', '/v1/responses'].includes(path))
      calls.push(path)
  })
  await page.goto('/guide?scope=chatgpt&keyId=' + plan.id)
  const cc = page.getByRole('button', { name: 'CC Switch', exact: true })
  await cc.click()
  expect(new URL(page.url()).searchParams.get('keyId')).toBe(plan.id)
  const guide = page.locator('.switch-guide')
  const template = guide.locator('pre')
  const copy = guide.getByRole('button', { name: '复制 CC Switch 套餐配置' })
  const read = () =>
    page.evaluate(async () => (await navigator.clipboard.readText()).replaceAll('\r\n', '\n'))
  await expect(guide).toContainText('桌面套餐')
  await expect(guide).not.toContainText('普通客户端')
  await expect(template).toContainText('base_url = "' + baseURL + '/v1"')
  await expect(template).not.toContainText('X-RouterAPI-Profile')
  await guide.getByRole('button', { name: '复制供应商地址' }).click()
  await expect.poll(read).toBe(baseURL + '/v1')
  for (const model of ['test-model', 'second-model']) {
    await chooseOption(page.getByRole('combobox', { name: '套餐模型' }), model)
    await expect(template).toContainText('model = "' + model + '"')
    await guide.getByRole('button', { name: '复制套餐模型' }).click()
    await expect.poll(read).toBe(model)
  }
  await chooseOption(page.getByLabel('选择账号'), id)
  await expect(template).toContainText('X-RouterAPI-Profile')
  await expect(template).toContainText(id)
  await copy.click()
  await expect.poll(read).toBe(await template.innerText())
  expect((await read()).includes(plan.value)).toBe(false)
  expect(page.url().includes(id)).toBe(false)
  for (const [width, height] of [
    [1440, 960],
    [1024, 768],
    [390, 844],
    [320, 700],
  ]) {
    await page.setViewportSize({ width, height })
    if (width === 390) await page.getByRole('button', { name: '切换为暗色模式' }).click()
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
    ).toBeLessThanOrEqual(0)
  }
  await page.getByRole('link', { name: '选择密钥、账号和模型' }).click()
  await expect(page.getByLabel('选择账号')).toBeInViewport()
  await chooseOption(page.getByLabel('选择账号'), { index: 0 })
  await expect(template).not.toContainText('X-RouterAPI-Profile')
  await page.goto('/guide?scope=chatgpt&client=cc-switch&keyId=' + ordinary.id)
  await expect(copy).toBeDisabled()
  await expect(guide).not.toContainText('普通客户端')
  await chooseOption(page.getByLabel('示例密钥'), plan.id)
  await expect(copy).toBeEnabled()
  await post(page.request, 'keys/disable', { id: plan.id })
  await page.reload()
  await expect(copy).toBeDisabled()
  await expect(page.getByRole('combobox', { name: '套餐模型' })).toBeDisabled()
  await expect(page.getByRole('combobox', { name: '套餐模型' })).toHaveAttribute('data-value', '')
  await expect(template).not.toContainText('second-model')
  expect(calls).toEqual([])
})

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

test('智商测试切换套餐号池只展示可用模型，确认后手动生成且保留普通密钥任务', async ({
  page,
}, info) => {
  const { key } = await provision(page.request)
  await simulate(page)
  await page.goto('/chatgpt')
  await page.getByRole('button', { name: 'Continue with ChatGPT' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByText('知道了').click()
  await expect(dialog).toHaveCount(0)
  const { profiles } = await post(page.request, 'chatgpt/status')
  const id = profiles[0].id
  const model = 'test-model'
  await post(page.request, 'chatgpt/check', { id, model, confirm: true })
  await post(page.request, 'chatgpt/pool', { id, join: true, confirm: true })
  const plan = await post(page.request, 'keys/create', {
    name: '个人测试',
    scope: 'chatgpt',
    confirm: true,
  })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  const calls: unknown[] = []
  page.on('request', (req) => {
    if (req.url().endsWith('/api/tests/run')) calls.push(req.postDataJSON())
  })
  await page.goto('/iq-test')
  const keys = page.getByLabel('使用我的 API 密钥')
  const models = page.getByLabel('测试模型')
  const run = page.getByRole('button', { name: '立即生成' })
  const start = page.getByRole('button', { name: '开启每小时测试' })
  await expect(models).toBeDisabled()
  expect(await optionTexts(keys)).toEqual(
    expect.arrayContaining(['套餐 API · 个人测试', 'API Key · 本机测试']),
  )
  await chooseOption(keys, key.id)
  expect(await optionTexts(models)).toContain('other-model')
  await chooseOption(models, model)
  await page.getByRole('checkbox').check()
  await start.click()
  await expect(page.getByText(/下次运行/)).toBeVisible()
  await chooseOption(keys, plan.id)
  await expect(page.getByText(/仍使用原普通密钥/)).toBeVisible()
  await expect(models).toBeEnabled()
  await expect(models).toHaveAttribute('data-value', '')
  await expect(run).toBeDisabled()
  expect(await optionTexts(models)).toEqual(['请选择模型', model])
  await chooseOption(models, model)
  await page.getByRole('button', { name: '糖果测试' }).click()
  await page.getByRole('button', { name: '剩余糖果' }).click()
  await chooseOption(page.getByLabel('推理强度'), 'high')
  await run.click()
  await expect(dialog).toContainText('套餐密钥「个人测试」')
  await expect(dialog).toContainText('剩余糖果')
  await expect(dialog).toContainText('消耗 ChatGPT 套餐额度')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  expect(calls).toEqual([])
  await run.click()
  await dialog.getByRole('button', { name: '确认调用' }).click()
  await expect(dialog.locator('figure')).toContainText('你好，这是一条本机测试回答。')
  await expect(dialog.locator('figcaption')).toContainText('套餐 API')
  expect(calls).toEqual([
    { keyId: plan.id, task: '糖果测试', model, strength: 'high', variant: true, confirm: true },
  ])
  await page.keyboard.press('Escape')
  await expect(page.locator('.record')).toContainText('套餐 API · test-model · 高')
  expect((await state(page.request)).workspace?.schedule?.keyId).toBe(key.id)
  await page.getByRole('button', { name: '关闭每小时测试' }).click()
  await dialog.getByRole('button', { name: '确认关闭' }).click()
  await expect(start).toBeDisabled()
  await expect(page.getByRole('checkbox')).toHaveCount(0)
  await page.locator('.benchmark').screenshot({ path: info.outputPath('benchmark-plan.png') })
  await page.getByRole('button', { name: '切换为暗色模式' }).click()
  for (const [width, height] of [
    [1440, 960],
    [1024, 768],
    [390, 844],
    [320, 844],
  ]) {
    await page.setViewportSize({ width, height })
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
    ).toBeLessThanOrEqual(0)
    if (width === 390)
      await page.locator('.benchmark').screenshot({ path: info.outputPath('benchmark-mobile.png') })
  }
  await page.setViewportSize({ width: 1440, height: 960 })
  await chooseOption(keys, key.id)
  await expect(models).toHaveAttribute('data-value', '')
  await expect(page.getByRole('checkbox')).not.toBeChecked()
  await page.getByRole('link', { name: 'API 调用' }).click()
  await chooseOption(page.getByLabel('请求类别'), 'ChatGPT 糖果测试')
  await expect(page.locator('tbody tr')).toHaveCount(1)
  await expect(page.locator('tbody tr')).toContainText('ChatGPT 套餐')
  expect(errors).toEqual([])
})

test('智商测试仅有套餐密钥时显示入池、远程权限和读取失败提示，不能开启定时任务', async ({
  page,
}) => {
  const { id } = await post(page.request, 'keys/create', {
    name: '套餐专用',
    scope: 'chatgpt',
    confirm: true,
  })
  await page.goto('/iq-test')
  const keys = page.getByLabel('使用我的 API 密钥')
  const run = page.getByRole('button', { name: '立即生成' })
  await expect(page.getByText('每小时测试请使用普通密钥。')).toBeVisible()
  await expect(page.getByRole('checkbox')).toHaveCount(0)
  await chooseOption(keys, id)
  await expect(page.getByText(/暂无可用套餐模型/)).toBeVisible()
  await expect(page.getByRole('button', { name: '开启每小时测试' })).toBeDisabled()
  await expect(run).toBeDisabled()
  const status = '**/api/chatgpt/status'
  await page.route(status, (route) =>
    route.fulfill({ json: { local: false, profiles: [], welcome: false } }),
  )
  await page.reload()
  await chooseOption(keys, id)
  await expect(page.getByText(/未开启远程套餐/)).toBeVisible()
  await expect(run).toBeDisabled()
  await page.route(
    status,
    (route) => route.fulfill({ status: 503, json: { error: { message: '暂时无法读取套餐' } } }),
    { times: 1 },
  )
  await page.reload()
  await chooseOption(keys, id)
  await expect(page.getByRole('alert')).toContainText('暂时无法读取套餐')
  await page.unroute(status)
  await page.getByRole('button', { name: '重新读取' }).click()
  await expect(page.getByText(/暂无可用套餐模型/)).toBeVisible()
  expect((await state(page.request)).workspace?.history).toEqual([])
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
