import { chooseOption, expect, post, provision, state, test } from './fixture'

const admin = { email: 'admin@example.org', password: 'fixture-password' }
const requestHeader = 'x-routerapi-request-id'

test('从日志打开诊断详情，查看流式首字、调度和账号尝试，编号可复制并在刷新后继续查看', async ({
  page,
  context,
  member,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const { key, account } = await provision(page.request, '诊断不可见的账号名称')
  const userId = (await state(page.request)).workspace!.user.id
  const data = { model: 'test-model', stream: true, input: '诊断不可见的请求内容' }
  const response = await page.request.post('/v1/responses', {
    headers: { Authorization: 'Bearer ' + key.value },
    data,
  })
  expect(response.status()).toBe(200)
  const requestId = response.headers()[requestHeader]
  expect(requestId).toMatch(/^[a-f0-9]{32}$/)
  await post(page.request, 'login', admin)
  await page.goto('/admin/requests?userId=' + userId)
  await page.getByRole('link', { name: '查看诊断' }).click()
  await expect(page).toHaveURL('/admin/diagnostics?requestId=' + requestId)
  await expect(page).toHaveTitle('请求诊断 · RouterAPI')
  const dialog = page.getByRole('dialog', { name: '请求详情' })
  await expect(dialog).toContainText('收到首次有效输出')
  await expect(dialog).toContainText('已保存用量记录')
  await expect(dialog).toContainText('计入样本')
  await expect(dialog).toContainText(account.id.slice(0, 8))
  await expect(dialog).toContainText(key.id.slice(0, 8))
  const contents = await dialog.innerText()
  for (const value of [
    key.value,
    key.id,
    account.id,
    member.email,
    data.input,
    '诊断不可见的账号名称',
  ]) {
    expect(contents.includes(value)).toBe(false)
  }
  await dialog.getByRole('button', { name: '复制请求编号' }).click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(requestId)
  await page.reload()
  await expect(dialog).toContainText(requestId)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  const filters = page.getByRole('form', { name: '筛选请求' })
  await chooseOption(filters.getByLabel('时间范围'), '1h')
  await chooseOption(filters.getByLabel('账号类型'), 'api')
  await chooseOption(filters.getByLabel('请求状态'), 'exact')
  await filters.getByLabel('状态码', { exact: true }).fill('200')
  await filters.getByLabel('用户 ID').fill(userId)
  await filters.getByLabel('模型').fill('TEST-MODEL')
  await filters.getByRole('button', { name: '查询' }).click()
  await expect(page).toHaveURL(/status=200/)
  expect(page.url()).not.toContain('TEST-MODEL')
  const table = page.getByRole('region', { name: '请求诊断列表' })
  await expect(table).toContainText(requestId.slice(0, 8))
  const details = table.getByRole('button', { name: /查看诊断详情/ })
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.name))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  for (const [width, height] of [
    [1440, 960],
    [1024, 768],
    [390, 844],
    [320, 700],
  ]) {
    await page.setViewportSize({ width, height })
    if (width === 390) await page.getByRole('button', { name: /切换为.*色模式/ }).click()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    if (width <= 390)
      expect(await table.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await details.click()
    await expect(dialog).toContainText('请求完成')
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.keyboard.press('Escape')
    await expect(details).toBeFocused()
  }
  await details.click()
  await expect(dialog).toContainText(requestId)
  await page.goBack()
  await expect(dialog).toHaveCount(0)
  await page.goForward()
  await expect(dialog).toContainText(requestId)
  expect(errors).toEqual([])
})

test('诊断独立授权，未计量拒绝可定位，空结果和读取失败提供恢复入口', async ({
  page,
  member,
  instance,
}) => {
  const userId = (await state(page.request)).workspace!.user.id
  const rejected = await page.request.post('/v1/responses', {
    data: { model: 'test-model', input: 'unused' },
  })
  expect(rejected.status()).toBe(401)
  const requestId = rejected.headers()[requestHeader]
  expect(requestId).toMatch(/^[a-f0-9]{32}$/)
  let reads = 0
  page.on('request', (req) => {
    if (req.url().includes('/api/admin/diagnostic')) reads++
  })
  await page.goto('/admin/diagnostics?requestId=' + requestId)
  await expect(page.getByRole('heading', { name: '权限不足' })).toBeVisible()
  expect(reads).toBe(0)
  const proof = { userId, password: admin.password, reason: '测试诊断功能' }
  await post(instance.admin, 'admin/save-administrator', {
    ...proof,
    version: 0,
    permissions: ['diagnostics'],
    expires: null,
  })
  try {
    await post(page.request, 'login', member)
    await page.goto('/guide')
    await page.getByRole('link', { name: '管理后台' }).click()
    await expect(page).toHaveURL('/admin/diagnostics')
    await expect(page.getByRole('link', { name: /请求日志|运行监控|用户管理/ })).toHaveCount(0)
    const filters = page.getByRole('form', { name: '筛选请求' })
    await filters.getByLabel('上游 ID').fill('no-such-provider')
    await filters.getByRole('button', { name: '查询' }).click()
    await expect(page.getByText('没有符合条件的请求')).toBeVisible()
    await page.route('**/api/admin/diagnostic', (route) => route.fulfill({ json: {} }), {
      times: 1,
    })
    await page.getByLabel('请求编号', { exact: true }).fill(requestId)
    await page.getByRole('button', { name: '定位', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '请求详情' })
    await expect(dialog.getByRole('alert')).toContainText('无效数据')
    await dialog.getByRole('button', { name: '重新读取' }).click()
    await expect(dialog).toContainText('密钥无效或已停用')
    await expect(dialog).toContainText('未关联')
    await expect(dialog).toContainText('未记录账号尝试')
    await dialog.getByRole('button', { name: '关闭' }).click()
    await filters.getByRole('button', { name: '重置' }).click()
    await chooseOption(filters.getByLabel('处理原因'), 'invalid_key')
    await filters.getByRole('button', { name: '查询' }).click()
    await expect(page).toHaveURL(/reason=invalid_key/)
    await expect(page.getByRole('region', { name: '请求诊断列表' })).toContainText(
      '密钥无效或已停用',
    )
  } finally {
    await post(instance.admin, 'admin/revoke-administrator', { ...proof, version: 1 })
  }
})
