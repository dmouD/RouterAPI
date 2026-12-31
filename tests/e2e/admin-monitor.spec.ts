import { adminTest, chooseOption, expect, post, provision, state, test } from './fixture'

const admin = { email: 'admin@example.org', password: 'fixture-password' }

adminTest('运行趋势只在选中时段有失败时显示失败次数', async ({ page, app }) => {
  const { key } = await provision(page.request, '趋势测试', app.proxyPort)
  const data = { model: 'test-model', input: 'sample', stream: true }
  const sample = await page.request.post('/v1/responses', {
    headers: { Authorization: 'Bearer ' + key.value },
    data,
  })
  expect(sample.status()).toBe(200)
  await post(page.request, 'login', admin)
  await page.goto('/admin/monitor')
  const trend = page.locator('.monitor-trend')
  const slider = trend.getByRole('slider', { name: '查看时间段指标' })
  await expect(trend).toContainText('1 次请求')
  await expect(trend).not.toContainText('失败')
  await expect(slider).toHaveAttribute('aria-valuetext', /1 次请求 · 成功 1 次$/)

  expect((await page.request.post('/v1/responses', { data })).status()).toBe(401)
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await expect(trend).toContainText('失败 1 次')
  await expect(slider).toHaveAttribute('aria-valuetext', /2 次请求 · 成功 1 次 · 失败 1 次$/)
  await slider.press('Home')
  await expect(trend).toContainText('暂无请求')
  await expect(trend).not.toContainText(/成功|失败/)
  await slider.press('End')
  await expect(trend).toContainText('失败 1 次')
  await trend.getByRole('button', { name: 'Token' }).click()
  await expect(trend).not.toContainText(/成功|失败/)

  await page.getByRole('link', { name: '查看 默认上游 的健康统计' }).click()
  await expect(slider).toHaveAttribute('aria-valuetext', /1 次尝试 · 成功 1 次$/)
  await expect(trend).not.toContainText('失败')
  await slider.press('Home')
  await expect(trend).toContainText('暂无尝试')
})

test('网关总览区分本地拒绝和上游尝试，可按时段查看趋势、模型及关联诊断', async ({ page }) => {
  const { key } = await provision(page.request, '监控测试专用线路')
  const data = { model: 'test-model', input: '仅在网关处理的模拟正文', stream: true }
  const sample = await page.request.post('/v1/responses', {
    headers: { Authorization: 'Bearer ' + key.value },
    data,
  })
  expect(sample.status()).toBe(200)
  const cut = await page.request.post('/v1/responses', {
    headers: { Authorization: 'Bearer ' + key.value },
    data: { ...data, input: 'cut' },
  })
  expect(cut.status()).toBe(200)
  expect((await page.request.post('/v1/responses', { data })).status()).toBe(401)
  await post(page.request, 'login', admin)
  const issues: string[] = []
  page.on('pageerror', (e) => issues.push(e.name))
  page.on('console', (msg) => {
    if (msg.type() === 'error') issues.push(msg.text())
  })
  await page.goto('/admin')
  const nav = page.getByRole('navigation', { name: '管理后台' })
  const main = page.locator('main')
  await nav.getByRole('link', { name: '运行监控' }).click()
  await expect(page).toHaveTitle('运行监控 · RouterAPI')
  await expect(main.getByLabel('实时指标')).toContainText('缓存命中率')
  await expect(main.getByRole('link', { name: '密钥无效或已停用' })).toHaveAttribute(
    'href',
    /reason=invalid_key/,
  )
  await expect(main).not.toContainText(data.input)
  await expect(main).not.toContainText('监控测试专用线路')
  const slider = main.getByRole('slider', { name: '查看时间段指标' })
  await slider.press('Home')
  await expect(slider).toHaveValue('0')
  await slider.press('ArrowRight')
  await expect(slider).toHaveValue('1')
  await main.getByRole('button', { name: '首字延迟', exact: true }).click()
  await expect(slider).toHaveAttribute('aria-valuetext', /首字延迟/)
  await chooseOption(main.getByLabel('时间范围'), '5m')
  const table = main.getByRole('region', { name: '上游健康统计' })
  await expect(table).toContainText('ChatGPT 官方套餐')
  const detail = main.getByRole('link', { name: '查看 默认上游 的健康统计' })
  const models = main.getByRole('region', { name: '上游模型统计' })
  for (const [width, height] of [
    [1440, 960],
    [1024, 768],
    [390, 844],
    [320, 700],
  ]) {
    await page.setViewportSize({ width, height })
    if (width === 390) await page.getByRole('button', { name: /切换为.*色模式/ }).click()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    expect(await table.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await detail.click()
    await expect(page).toHaveURL('/admin/monitor?range=5m&upstreamId=default')
    await expect(models).toContainText('test-model')
    await expect(main).toContainText('最近成功')
    await expect(main).not.toContainText('密钥无效或已停用')
    await expect(main.getByRole('link', { name: '请求诊断' })).toHaveAttribute(
      'href',
      '/admin/diagnostics?range=5m&upstreamId=default&view=health',
    )
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.goBack()
    await expect(table).toBeVisible()
  }
  await detail.click()
  await main.getByRole('link', { name: '流中断或缺少完成事件' }).click()
  await expect(page).toHaveURL(/view=health&reason=stream_interrupted/)
  await expect(main).toContainText('按上游尝试的时间和原因筛选')
  const filters = main.getByRole('form', { name: '筛选请求' }).getByRole('combobox').locator('span')
  expect(
    await filters.evaluateAll((labels) =>
      labels.every((label) => label.scrollWidth <= label.clientWidth),
    ),
  ).toBe(true)
  await expect(main.getByRole('region', { name: '请求诊断列表' })).toContainText(
    cut.headers()['x-routerapi-request-id'].slice(0, 8),
  )
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  expect(issues).toEqual([])
})

test('上游管理可进入无样本详情，切换窗口不混用数据，刷新失败可重试', async ({ page }) => {
  await post(page.request, 'login', admin)
  const name = '无样本' + 'x'.repeat(50)
  const { id } = await post(page.request, 'admin/save-upstream', {
    name,
    url: 'https://upstream.test/v1',
    protocol: 'responses',
  })
  try {
    await page.goto('/admin/upstreams')
    await page.getByRole('link', { name: '查看 ' + name + ' 的健康统计' }).click()
    await expect(page).toHaveURL('/admin/monitor?upstreamId=' + id)
    await page.reload()
    const main = page.locator('main')
    await expect(main.getByText('暂无样本', { exact: true })).toBeVisible()
    await expect(main).toContainText('没有可统计的模型调用')
    await page.setViewportSize({ width: 320, height: 700 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    const invalid = () =>
      page.route('**/api/admin/monitor', (route) => route.fulfill({ json: {} }), { times: 1 })
    await invalid()
    await main.getByRole('button', { name: '刷新', exact: true }).click()
    await expect(main.getByRole('alert')).toContainText('上次成功读取的数据')
    await expect(main.getByLabel('实时指标')).toBeVisible()
    await main.getByRole('button', { name: '重新读取' }).click()
    await expect(main.getByRole('alert')).toHaveCount(0)
    await invalid()
    await chooseOption(main.getByLabel('时间范围'), '7d')
    await expect(main.getByRole('alert')).toContainText('无效数据')
    await expect(main.getByLabel('实时指标')).toHaveCount(0)
    await main.getByRole('button', { name: '重新读取' }).click()
    await expect(main.getByLabel('实时指标')).toBeVisible()
    await main.getByRole('link', { name: '返回网关总览' }).click()
    await expect(page).toHaveURL('/admin/monitor?range=7d')
  } finally {
    await post(page.request, 'admin/delete-upstream', { id, version: 1, confirm: true })
  }
})

test('运行监控单独授权，页面隐藏时停止轮询，恢复后立即更新', async ({ page, member, instance }) => {
  const userId = (await state(page.request)).workspace!.user.id
  let polls = 0
  page.on('request', (req) => {
    if (req.url().endsWith('/api/admin/monitor')) polls++
  })
  await page.goto('/admin/monitor')
  await expect(page.getByRole('heading', { name: '权限不足' })).toBeVisible()
  expect(polls).toBe(0)
  await post(instance.admin, 'admin/save-administrator', {
    userId,
    version: 0,
    permissions: ['monitor'],
    expires: null,
    reason: '查看网关监控',
    password: admin.password,
  })
  await post(page.request, 'login', member)
  await page.clock.install()
  await page.goto('/guide')
  await page.getByRole('link', { name: '管理后台' }).click()
  await expect(page).toHaveURL('/admin/monitor')
  await expect(page.getByLabel('实时指标')).toBeVisible()
  await expect(page.getByRole('link', { name: /请求诊断|上游管理/ })).toHaveCount(0)
  const first = polls
  await page.clock.fastForward(5100)
  await expect.poll(() => polls).toBeGreaterThan(first)
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  const last = polls
  await page.clock.fastForward(20_000)
  expect(polls).toBe(last)
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden')
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect.poll(() => polls).toBe(last + 1)
  await post(instance.admin, 'admin/revoke-administrator', {
    userId,
    version: 1,
    reason: '监控测试完成',
    password: admin.password,
  })
})
