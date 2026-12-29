import type { APIRequestContext } from '@playwright/test'
import { simulatedCallback } from '../integration/plan-fixture'
import { chooseOption, expect, optionTexts, post, provision, state, test } from './fixture'

async function addChannel(
  client: APIRequestContext,
  scope: 'api' | 'chatgpt',
  protocol?: 'responses' | 'chat_completions',
) {
  const name = scope === 'api' ? '研发应用' : '个人套餐'
  await post(client, 'channels/create', {
    name,
    scope,
    protocol,
    upstreamId: scope === 'api' ? 'default' : 'chatgpt',
    priority: 100,
    weight: 1,
    maxConcurrency: 0,
    order: 'inherit',
    policy: 'inherit',
    outletPolicy: 'inherit',
    models: ['test-model'],
  })
  const channel = (await state(client)).workspace?.channels.find((c) => c.name === name)
  if (!channel) throw Error('测试渠道创建后应可见')
  return channel
}

test('添加 API 账号按渠道预选上游，换渠道清空凭据，重新授权保留原渠道', async ({ page }) => {
  await provision(page.request)
  const channel = await addChannel(page.request, 'api')
  await page.goto('/accounts?channel=' + channel.id)
  const dialog = page.getByRole('dialog')
  const channelInput = dialog.getByLabel('所属渠道')
  const token = dialog.getByLabel('上游 API Key')
  await expect(channelInput).toHaveAttribute('data-value', channel.id)
  await expect(dialog).toContainText('upstream.test')
  await token.fill('fixture-cleared')
  await chooseOption(channelInput, 'default-api')
  await expect(token).toHaveValue('')
  await chooseOption(channelInput, channel.id)
  await dialog.getByLabel('账号名称').fill('研发账号')
  await token.fill('fixture-research')
  await dialog.getByRole('button', { name: '验证并读取模型' }).click()
  await expect(dialog.getByText('已读取 2 个模型')).toBeVisible()
  await expect(channelInput).toBeDisabled()
  await chooseOption(dialog.getByLabel('质检模型'), 'test-model')
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '质检并保存' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page).toHaveURL(/\/accounts$/)
  const row = page.locator('.acct').filter({ hasText: '研发账号' })
  await expect(row).toContainText(channel.name)
  await row.getByRole('button', { name: '重新授权' }).click()
  await expect(channelInput).toBeDisabled()
  await expect(channelInput).toHaveAttribute('data-value', channel.id)
  await page.keyboard.press('Escape')
  const account = (await state(page.request)).workspace?.accounts.find((a) => a.name === '研发账号')
  expect(account?.channelId).toBe(channel.id)
  if (!account) throw Error('新账号保存后应可见')
  await page.goto('/accounts?account=' + account.id)
  await expect(dialog).toContainText(channel.name)
  await dialog.getByRole('button', { name: '主备设置' }).click()
  await expect(page.getByRole('dialog', { name: '线路管理' })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(page).toHaveURL(/\/accounts$/)
})

test('Chat Completions 上游按密钥和模型提示转换限制，客户端沿用 Responses', async ({ page }) => {
  const { account } = await provision(page.request)
  const channel = await addChannel(page.request, 'api', 'chat_completions')
  const dialog = page.getByRole('dialog')
  await page.goto('/accounts?channel=' + channel.id)
  await expect(dialog.getByLabel('所属渠道')).toContainText('Chat Completions')
  await expect(dialog).toContainText('普通函数调用')
  await dialog.getByLabel('账号名称').fill('文本账号')
  await dialog.getByLabel('上游 API Key').fill('fixture-text')
  await dialog.getByRole('button', { name: '验证并读取模型' }).click()
  await expect(dialog).toContainText('支持 Chat Completions 的模型')
  await chooseOption(dialog.getByLabel('质检模型'), 'test-model')
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '质检并保存' }).click()
  await expect(dialog).toHaveCount(0)
  await page
    .locator('.acct')
    .filter({ hasText: '文本账号' })
    .getByRole('button', { name: '详情与限额' })
    .click()
  await expect(dialog).toContainText('上游协议 · Chat Completions')
  await page.goto('/keys?channel=' + channel.id)
  await expect(dialog).toContainText('建议选择原生 Responses 渠道')
  const chat = await post(page.request, 'keys/create', {
    name: '文本工具',
    channelIds: [channel.id],
  })
  const mixed = await post(page.request, 'keys/create', {
    name: '混合工具',
    channelIds: ['default-api', channel.id],
  })
  await page.goto('/guide?keyId=' + chat.id)
  const examples = page.locator('.guide-main')
  await expect(examples).toContainText('客户端仍调用 /v1/responses')
  await expect(examples).toContainText('previous_response_id')
  await expect(examples).toContainText('多模态')
  await expect(examples).toContainText('wire_api = "responses"')
  await expect(page.locator('.guide-protocols')).not.toContainText('/v1/responses/compact')
  await chooseOption(page.getByLabel('示例密钥'), mixed.id)
  await chooseOption(page.getByLabel('模型目录'), account.id)
  await expect(examples).toContainText('上游协议 · Responses、Chat Completions')
  await chooseOption(page.getByLabel('Codex 可见模型'), 'other-model')
  await expect(examples).not.toContainText('Chat Completions')
  await expect(page.locator('.guide-protocols')).toContainText('/v1/responses/compact')
  await page.getByRole('button', { name: '导入 Cockpit Tools' }).click()
  await chooseOption(dialog.getByLabel('使用我的 API 密钥'), chat.id)
  await expect(dialog).toContainText('Chat Completions')
  await expect(dialog.locator('pre')).not.toContainText('other-model')
  await page.setViewportSize({ width: 320, height: 844 })
  expect(await dialog.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(
    1,
  )
})

test('按渠道签发密钥，权限同步到指南、导入和智商测试，修改需要确认', async ({ page }) => {
  const { key } = await provision(page.request)
  const channel = await addChannel(page.request, 'api')
  const defaults = (await state(page.request)).workspace?.channels.find(
    (c) => c.id === 'default-api',
  )
  if (!defaults) throw Error('缺少默认 API 渠道')
  await page.goto('/keys?channel=' + channel.id)
  const dialog = page.getByRole('dialog')
  const create = dialog.getByRole('button', { name: '创建密钥' })
  const custom = dialog.getByRole('button', { name: channel.name, exact: true })
  const primary = dialog.getByRole('button', { name: defaults.name, exact: true })
  await dialog.getByLabel('密钥名称').fill('限制调用')
  await expect(custom).toHaveAttribute('aria-pressed', 'true')
  await expect(primary).toHaveAttribute('aria-pressed', 'false')
  await custom.click()
  await expect(create).toBeDisabled()
  await expect(dialog.getByRole('alert')).toContainText('至少选择一个')
  await primary.click()
  await custom.click()
  await dialog.locator('summary').click()
  await dialog.getByLabel('模型白名单').fill('bad*')
  await expect(create).toBeDisabled()
  await dialog.getByLabel('模型白名单').fill('')
  await dialog.getByRole('button', { name: 'other-model' }).click()
  await dialog.getByLabel('最大并发数').fill('2')
  await create.click()
  await dialog.getByRole('link', { name: '打开接入指南' }).click()
  const limited = (await state(page.request)).workspace?.keys.find((k) => k.name === '限制调用')
  if (!limited) throw Error('限制调用密钥应已创建')
  expect(limited.channelIds.sort()).toEqual([defaults.id, channel.id].sort())
  expect(limited.models).toEqual(['other-model'])
  expect(limited.maxConcurrency).toBe(2)
  await expect(page.getByLabel('示例密钥')).toHaveAttribute('data-value', limited.id)
  expect(await optionTexts(page.getByLabel('Codex 可见模型'))).toEqual(['other-model'])
  await page.getByRole('button', { name: '导入 Cockpit Tools' }).click()
  await expect(dialog.locator('pre')).toContainText('YOUR_API_KEY')
  await expect(dialog.locator('pre')).not.toContainText('test-model')
  await chooseOption(dialog.getByLabel('使用我的 API 密钥'), key.id)
  await expect(dialog.locator('pre')).toContainText('test-model')
  await page.keyboard.press('Escape')
  await expect(page.getByLabel('示例密钥')).toHaveAttribute('data-value', key.id)
  await page.goto('/iq-test')
  await chooseOption(page.getByLabel('使用我的 API 密钥'), limited.id)
  expect(await optionTexts(page.getByLabel('测试模型'))).toEqual(['请选择模型', 'other-model'])
  await page.goto('/keys')
  const edit = page.getByRole('button', { name: '编辑密钥权限 限制调用' })
  await edit.click()
  await expect(dialog.getByLabel('最大并发数')).toHaveValue('2')
  await expect(dialog.getByLabel('模型白名单')).toHaveValue('other-model')
  await custom.click()
  await dialog.getByLabel('模型白名单').fill('test-model')
  const save = dialog.getByRole('button', { name: '保存权限' })
  await expect(save).toBeDisabled()
  await dialog.getByRole('checkbox').check()
  await dialog.getByLabel('最大并发数').fill('3')
  await expect(save).toBeDisabled()
  for (const [width, height] of [
    [1440, 960],
    [1024, 768],
    [390, 844],
    [320, 844],
  ]) {
    await page.setViewportSize({ width, height })
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
    ).toBeLessThanOrEqual(1)
    expect(
      await dialog.evaluate((node) => node.scrollWidth - node.clientWidth),
    ).toBeLessThanOrEqual(1)
  }
  await dialog.getByRole('checkbox').check()
  await save.click()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('.keyrow').filter({ hasText: '限制调用' })).toContainText('并发上限 3')
  expect(
    (await state(page.request)).workspace?.keys.find((k) => k.id === limited.id),
  ).toMatchObject({
    channelIds: [defaults.id],
    models: ['test-model'],
    maxConcurrency: 3,
  })
})

test('套餐密钥只预选套餐渠道，错误链接不回退普通默认渠道，切换类型清空授权', async ({ page }) => {
  const plan = await addChannel(page.request, 'chatgpt')
  const ordinary = await addChannel(page.request, 'api')
  await page.goto('/keys?channel=' + plan.id)
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('密钥名称').fill('不应误签发')
  await expect(dialog.getByRole('button', { name: '创建密钥' })).toBeDisabled()
  await expect(dialog.getByRole('alert')).toContainText('至少选择一个')
  await page.keyboard.press('Escape')
  await expect(page).toHaveURL(/\/keys$/)
  await page.goto('/keys?scope=chatgpt&channel=' + plan.id)
  const group = dialog.getByRole('group', { name: '允许的渠道' })
  await expect(group.getByRole('button', { name: plan.name, exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(group).not.toContainText(ordinary.name)
  await dialog.locator('summary').click()
  await dialog.getByLabel('模型白名单').fill('test-model')
  await dialog.getByRole('checkbox').check()
  await chooseOption(dialog.getByLabel('号池类型'), 'api')
  await expect(group).not.toContainText(plan.name)
  await expect(group).toContainText(ordinary.name)
  await expect(dialog.getByLabel('模型白名单')).toHaveValue('')
  await chooseOption(dialog.getByLabel('号池类型'), 'chatgpt')
  await expect(dialog.getByRole('checkbox')).not.toBeChecked()
  await expect(group.getByRole('button', { name: plan.name, exact: true })).toHaveAttribute(
    'aria-pressed',
    'false',
  )
  await page.keyboard.press('Escape')
  expect((await state(page.request)).workspace?.keys).toHaveLength(0)
})

test('套餐账号直接加入所选渠道，默认渠道密钥不可见，恢复保留原渠道', async ({ page }) => {
  const channel = await addChannel(page.request, 'chatgpt')
  // 授权跳转只使用本机模拟回调，不访问外部服务。
  await page.route('**/api/chatgpt/authorize?*', async (route) => {
    const response = await route.fetch({ maxRedirects: 0 })
    expect(response.status()).toBe(303)
    const callback = simulatedCallback(new URL(response.headers().location))
    expect(callback.hostname).toBe('127.0.0.1')
    await route.fulfill({
      status: 303,
      headers: { Location: callback.href, 'Cache-Control': 'no-store' },
    })
  })
  await page.goto('/chatgpt')
  await page.getByRole('button', { name: 'Continue with ChatGPT' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByText('知道了').click()
  await expect(dialog).toHaveCount(0)
  const { profiles } = await post(page.request, 'chatgpt/status')
  const id = profiles[0].id
  const model = 'test-model'
  await post(page.request, 'chatgpt/check', { id, model, confirm: true })
  await page.goto('/accounts?planChannel=' + channel.id)
  await page.getByRole('button', { name: '加入套餐号池' }).click()
  const target = dialog.getByLabel('套餐渠道')
  await expect(target).toHaveAttribute('data-value', channel.id)
  await chooseOption(target, 'default-chatgpt')
  await chooseOption(target, channel.id)
  await expect(dialog).toContainText(model)
  await dialog.getByRole('button', { name: '确认加入' }).click()
  await expect(page.locator('.plan-account')).toContainText('已加入套餐号池')
  await expect(page).toHaveURL(/\/accounts$/)
  await expect(page.getByRole('link', { name: '创建套餐密钥' })).toHaveAttribute(
    'href',
    '/keys?scope=chatgpt&channel=' + channel.id,
  )
  const pool = (await state(page.request)).workspace?.channels
  expect(pool?.find((c) => c.id === channel.id)?.accountIds).toEqual([id])
  expect(pool?.find((c) => c.id === 'default-chatgpt')?.accountIds).toEqual([])
  const ordinary = await post(page.request, 'keys/create', {
    scope: 'chatgpt',
    name: '默认套餐',
    confirm: true,
  })
  const chosen = await post(page.request, 'keys/create', {
    scope: 'chatgpt',
    name: '指定套餐',
    channelIds: [channel.id],
    confirm: true,
  })
  await page.goto('/guide?scope=chatgpt&keyId=' + ordinary.id)
  await expect(page.getByLabel('套餐模型')).toBeDisabled()
  await chooseOption(page.getByLabel('示例密钥'), chosen.id)
  await expect(page.getByLabel('套餐模型')).toHaveAttribute('data-value', model)
  const limited = await page.request.post('/v1/responses', {
    headers: { Authorization: 'Bearer ' + chosen.value },
    data: { model, input: 'limited' },
  })
  expect(limited.status()).toBe(429)
  await page.goto('/accounts?planChannel=default-chatgpt')
  await page.getByRole('button', { name: '恢复调度' }).click()
  await expect(target).toBeDisabled()
  await expect(target).toHaveAttribute('data-value', channel.id)
  await dialog.getByRole('button', { name: '确认恢复' }).click()
  await expect(dialog).toHaveCount(0)
  await page.goto('/accounts?profile=' + id)
  await expect(dialog).toContainText(channel.name)
  await expect(dialog).toContainText('已加入套餐号池')
})
