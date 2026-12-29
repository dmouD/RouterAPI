import { chooseOption, expect, provision, state, test } from './fixture'

test('API 渠道可编辑、调入和移出账号，停用和删除前均可取消', async ({ page }) => {
  const { account } = await provision(page.request, '主力账号')
  await page.goto('/channels')
  await expect(page.getByRole('heading', { level: 1, name: '渠道管理' })).toBeVisible()
  await expect(page.getByRole('link', { name: '渠道管理' })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('button', { name: '删除渠道' })).toHaveCount(0)

  const start = page.getByRole('button', { name: '新建渠道' })
  const dialog = page.getByRole('dialog')
  await start.click()
  await expect(dialog.getByLabel('渠道名称')).toBeFocused()
  await expect(dialog.getByLabel('上游协议')).toHaveAttribute('data-value', 'responses')
  await expect(dialog.getByLabel('账号调度')).toHaveAttribute('data-value', 'round_robin')
  await chooseOption(dialog.getByLabel('渠道类型'), 'chatgpt')
  await expect(dialog.getByLabel('上游协议')).toHaveAttribute('data-value', 'chatgpt')
  await expect(dialog.getByLabel('上游协议')).toBeDisabled()
  await expect(dialog.getByLabel('账号调度')).toHaveAttribute('data-value', 'inherit')
  await chooseOption(dialog.getByLabel('渠道类型'), 'api')
  await expect(dialog.getByLabel('上游协议')).toHaveAttribute('data-value', 'responses')
  await expect(dialog.getByLabel('账号调度')).toHaveAttribute('data-value', 'round_robin')
  await dialog.getByLabel('渠道名称').fill('开发环境')
  await dialog.getByLabel('优先级').fill('150')
  await dialog.getByLabel('权重').fill('3')
  await dialog.getByLabel('最大并发数').fill('4')
  await chooseOption(dialog.getByLabel('账号调度'), 'least_concurrent')
  await chooseOption(dialog.getByLabel('异常策略'), 'account_pause')
  await chooseOption(dialog.getByLabel('网关 ISP 出口'), 'backup')
  await dialog.getByLabel('允许的模型').fill('bad*')
  await dialog.getByRole('button', { name: '创建渠道' }).click()
  await expect(dialog.getByRole('alert')).toContainText('模型 ID')
  await dialog.getByLabel('允许的模型').fill('other-model')
  await dialog.getByRole('button', { name: 'test-model', exact: true }).click()
  await dialog.getByRole('button', { name: '创建渠道' }).click()
  const card = page.getByRole('article', { name: '开发环境' })
  await expect(card).toContainText('优先级 150 · 权重 3')
  const channel = (await state(page.request)).workspace?.channels.find(
    (item) => item.name === '开发环境',
  )
  if (!channel) throw Error('新渠道应已保存')
  expect(channel).toMatchObject({
    scope: 'api',
    upstreamId: 'default',
    protocol: 'responses',
    priority: 150,
    weight: 3,
    maxConcurrency: 4,
    order: 'least_concurrent',
    policy: 'account_pause',
    outletPolicy: 'backup',
    models: ['other-model', 'test-model'],
  })
  await expect(card.getByRole('link', { name: '创建密钥' })).toHaveAttribute(
    'href',
    '/keys?channel=' + channel.id,
  )
  await expect(card.getByRole('link', { name: '查看开发环境的使用记录' })).toHaveAttribute(
    'href',
    '/usage?channel=' + channel.id,
  )
  await card.getByRole('button', { name: '编辑' }).click()
  await expect(dialog.getByLabel('渠道类型')).toBeDisabled()
  await expect(dialog.getByLabel('上游协议')).toBeDisabled()
  await expect(dialog.getByLabel('上游服务')).toBeDisabled()
  await expect(dialog.getByLabel('网关 ISP 出口')).toHaveAttribute('data-value', 'backup')
  await dialog.getByLabel('允许的模型').fill('test-model')
  await dialog.getByRole('button', { name: '保存修改' }).click()
  await expect(page.getByRole('dialog', { name: '缩小模型范围' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog.getByLabel('允许的模型')).toHaveValue('test-model')
  await dialog.getByRole('button', { name: '保存修改' }).click()
  await page.getByRole('button', { name: '确认保存' }).click()
  await expect(card).toContainText('仅允许 1 个模型')
  await expect(card).toContainText('仅限当前走备用线路')

  const manage = card.getByRole('button', { name: '管理账号' })
  const remove = card.getByRole('button', { name: '删除渠道' })
  await manage.click()
  await expect(dialog.getByText('当前出口不符合目标渠道要求')).toBeVisible()
  await expect(dialog.getByRole('link', { name: '查看主力账号的线路设置' })).toHaveAttribute(
    'href',
    '/accounts?account=' + account.id,
  )
  await expect(dialog.getByRole('link', { name: '添加 API Key' })).toHaveAttribute(
    'href',
    '/accounts?channel=' + channel.id,
  )
  await dialog.getByRole('button', { name: '移入' }).click()
  await expect(page.getByRole('dialog', { name: '移动账号' })).toContainText('中止')
  await expect(page.getByRole('dialog', { name: '移动账号' })).toContainText('移入后暂时无法调度')
  await page.keyboard.press('Escape')
  await expect(dialog.getByText('本渠道暂无账号。')).toBeVisible()
  await dialog.getByRole('button', { name: '移入' }).click()
  await page.getByRole('button', { name: '确认移动' }).click()
  await expect(dialog.getByRole('status')).toContainText('已将')
  await expect(dialog.getByText('当前出口不符合本渠道要求')).toBeVisible()
  expect(
    (await state(page.request)).workspace?.accounts.find((item) => item.id === account.id)
      ?.channelId,
  ).toBe(channel.id)
  await page.keyboard.press('Escape')
  await expect(manage).toBeFocused()
  await expect(card).toContainText('暂无可用模型')
  await remove.click()
  await expect(page.getByRole('status')).toContainText('移出全部账号')
  await card.getByRole('button', { name: '停用' }).click()
  await dialog.getByRole('button', { name: '取消' }).click()
  await card.getByRole('button', { name: '停用' }).click()
  await dialog.getByRole('button', { name: '确认停用' }).click()
  await expect(card).toContainText('已停用')
  await expect(card.getByRole('link', { name: '创建密钥' })).toHaveCount(0)
  await card.getByRole('button', { name: '启用' }).click()
  await dialog.getByRole('button', { name: '确认启用' }).click()
  await card.getByRole('button', { name: '编辑' }).click()
  await chooseOption(dialog.getByLabel('网关 ISP 出口'), 'primary')
  await dialog.getByRole('button', { name: '保存修改' }).click()
  await expect(card).toContainText('1 个可用模型')
  await manage.click()
  await expect(dialog.getByText('当前出口不符合本渠道要求')).toHaveCount(0)
  await chooseOption(dialog.getByLabel('将主力账号移至'), 'default-api')
  await page.getByRole('button', { name: '确认移动' }).click()
  await expect(dialog.getByText('本渠道暂无账号。')).toBeVisible()
  await page.keyboard.press('Escape')
  await remove.click()
  await dialog.getByRole('button', { name: '取消' }).click()
  await remove.click()
  await dialog.getByRole('button', { name: '确认删除' }).click()
  await expect(card).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('article')).toHaveCount(2)
})

test('Chat Completions 渠道保持客户端接口，隔离同上游的其他协议账号和模型', async ({ page }) => {
  await provision(page.request, '原生响应账号')
  await page.goto('/channels')
  await page.getByRole('button', { name: '新建渠道' }).click()
  const dialog = page.getByRole('dialog')
  const protocol = dialog.getByLabel('上游协议')
  await dialog.getByLabel('渠道名称').fill('文本应用')
  await dialog.getByRole('button', { name: 'test-model', exact: true }).click()
  await chooseOption(protocol, 'chat_completions')
  await expect(dialog.getByLabel('允许的模型')).toHaveValue('')
  await expect(dialog.getByRole('button', { name: 'test-model', exact: true })).toHaveCount(0)
  await expect(dialog).toContainText('/v1/responses')
  await expect(dialog).toContainText('不会自动改用其他协议重试')
  await dialog.getByRole('button', { name: '创建渠道' }).click()
  const card = page.getByRole('article', { name: '文本应用' })
  await expect(card).toContainText('Chat Completions')
  await expect(card).toContainText('普通函数')
  await expect(card).toContainText('previous_response_id')
  await expect(card).toContainText('Compact')
  await card.getByRole('button', { name: '编辑' }).click()
  await expect(protocol).toBeDisabled()
  await expect(protocol).toHaveAttribute('data-value', 'chat_completions')
  await dialog.getByLabel('权重').fill('7')
  await dialog.getByRole('button', { name: '保存修改' }).click()
  await expect(card).toContainText('权重 7')
  const channel = (await state(page.request)).workspace?.channels.find(
    (item) => item.name === '文本应用',
  )
  expect(channel).toMatchObject({
    scope: 'api',
    upstreamId: 'default',
    protocol: 'chat_completions',
    weight: 7,
  })
  await card.getByRole('button', { name: '管理账号' }).click()
  await expect(dialog).toContainText('更换协议需重新接入并质检')
  await expect(dialog.getByText('原生响应账号')).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: '移入' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.getByRole('searchbox', { name: '搜索渠道' }).fill('chat completions')
  await expect(page.getByRole('article')).toHaveCount(1)
  await expect(card).toBeVisible()
})

test('套餐渠道固定官方上游，移动导航、筛选与暗色编辑窗适配各断点', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (entry) => {
    if (entry.type() === 'error') errors.push(entry.text())
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await page.getByRole('button', { name: '展开导航' }).click()
  await page.getByRole('navigation').getByRole('link', { name: '渠道管理' }).click()
  await expect(page).toHaveURL(/\/channels$/)
  await page.getByRole('button', { name: '切换为暗色模式' }).click()
  await page
    .getByRole('group', { name: '筛选渠道类型' })
    .getByRole('button', { name: 'ChatGPT 套餐' })
    .click()
  await expect(page.getByRole('article')).toHaveCount(1)
  await page.getByRole('button', { name: '新建渠道' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('上游服务')).toBeDisabled()
  await expect(dialog.getByLabel('上游服务')).toContainText('OpenAI 官方')
  await expect(dialog.getByLabel('上游协议')).toBeDisabled()
  await expect(dialog.getByLabel('上游协议')).toHaveAttribute('data-value', 'chatgpt')
  await dialog.getByLabel('渠道名称').fill('套餐优先')
  for (const [label, value] of [
    ['账号调度', 'smart'],
    ['异常策略', 'failover'],
    ['网关 ISP 出口', 'bound'],
  ]) {
    const setting = dialog.getByLabel(label)
    await setting.scrollIntoViewIfNeeded()
    await expect(setting).toBeInViewport({ ratio: 1 })
    await chooseOption(setting, value)
  }
  await dialog.getByLabel('允许的模型').fill('model-v1，model-v1')
  for (const [width, height] of [
    [1440, 960],
    [1024, 768],
    [390, 844],
    [320, 700],
  ]) {
    await page.setViewportSize({ width, height })
    await expect(dialog.getByRole('button', { name: '创建渠道' })).toBeInViewport({ ratio: 1 })
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
  }
  await dialog.getByRole('button', { name: '创建渠道' }).click()
  const card = page.getByRole('article', { name: '套餐优先' })
  await expect(card).toContainText('智能到期优先')
  const channel = (await state(page.request)).workspace?.channels.find(
    (item) => item.name === '套餐优先',
  )
  expect(channel).toMatchObject({
    scope: 'chatgpt',
    upstreamId: 'chatgpt',
    protocol: 'chatgpt',
    order: 'smart',
    policy: 'failover',
    outletPolicy: 'bound',
    models: ['model-v1'],
  })
  await expect(card.getByRole('link', { name: '创建密钥' })).toHaveAttribute(
    'href',
    '/keys?scope=chatgpt&channel=' + channel?.id,
  )
  await page.getByRole('searchbox', { name: '搜索渠道' }).fill('model-v1')
  await expect(page.getByRole('article')).toHaveCount(1)
  await card.getByRole('button', { name: '管理账号' }).click()
  await expect(dialog.getByText('本渠道暂无账号。')).toBeVisible()
  await expect(dialog.getByRole('link', { name: '前往我的号池' })).toHaveAttribute(
    'href',
    '/accounts?planChannel=' + channel?.id,
  )
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await page.keyboard.press('Escape')
  expect(errors).toEqual([])
})

test('仅开放普通渠道时隐藏套餐管理，并按服务端快照更新用量', async ({ page }) => {
  const session = await state(page.request)
  if (!session.workspace) throw Error('需要登录工作空间')
  const workspace = session.workspace
  workspace.channels = workspace.channels.filter((item) => item.scope === 'api')
  workspace.upstreams.push({ id: 'sample', name: '模拟网关', host: 'gateway.example.org' })
  await page.clock.install()
  await page.route('**/api/session*', (route) => route.fulfill({ json: session }))
  await page.goto('/channels')
  await expect(page.getByText('当前访问方式仅支持 API Key 渠道。')).toBeVisible()
  const card = page.getByRole('article')
  await expect(card).toContainText('0 次请求')
  Object.assign(workspace.channels[0], {
    inFlight: 3,
    maxConcurrency: 5,
    requests: 1200,
    tokens: 54321,
  })
  await page.getByRole('button', { name: '刷新渠道' }).click()
  await expect(card).toContainText('3 / 5')
  await expect(card).toContainText('1,200 次请求')
  await expect(card).toContainText('54,321 Token')
  workspace.channels[0].inFlight = 4
  await page.clock.fastForward(10_000)
  await expect(card).toContainText('4 / 5')
  await page.getByRole('button', { name: '新建渠道' }).click()
  await expect(page.getByLabel('渠道类型')).toBeDisabled()
  await expect(page.getByLabel('渠道类型')).toContainText('API Key')
  await chooseOption(page.getByLabel('上游服务'), 'sample')
  await page.getByLabel('渠道名称').fill('尚未保存')
  workspace.channels[0].inFlight = 2
  await page.clock.fastForward(10_000)
  await expect(page.getByLabel('渠道名称')).toHaveValue('尚未保存')
  await expect(page.getByLabel('上游服务')).toContainText('gateway.example.org')
  await page.keyboard.press('Escape')
  await expect(card).toContainText('4 / 5')
  await page.clock.fastForward(10_000)
  await expect(card).toContainText('2 / 5')
})
