import { TOTP, Secret } from 'otpauth'
import { test, expect, provision, post, state, chooseOption } from './fixture'

test('一键上号、限额、提醒、重新授权与移除', async ({ page }) => {
  const { account } = await provision(page.request)
  await post(page.request, 'accounts/delete', { id: account.id })
  await page.goto('/accounts')
  await page.getByRole('button', { name: '一键自动上号' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('账号名称').fill('首个账号')
  await dialog.getByLabel('上游 API Key').fill('fixture-automatic')
  await dialog.getByLabel('质检模型').fill('test-model')
  const save = dialog.getByRole('button', { name: '一键授权并质检' })
  await expect(save).toBeDisabled()
  await dialog.getByRole('checkbox').check()
  await save.click()
  await page.getByRole('button', { name: '详情与限额' }).click()
  await expect(dialog).toContainText('38 / 60')
  await expect(dialog).toContainText('9,500 / 12,000')
  await dialog.getByLabel('账号名称').fill('更新账号')
  await dialog.getByLabel('到期提醒').fill('2000-01-01')
  await dialog.getByRole('button', { name: '保存账号信息' }).click()
  await expect(page.getByText(/手动提醒.*已到期/)).toBeVisible()
  await page.getByRole('button', { name: '重新授权' }).click()
  await dialog.getByLabel('上游 API Key').fill('fixture-replace')
  await dialog.getByRole('button', { name: '验证并读取模型' }).click()
  await chooseOption(dialog.getByLabel('质检模型'), 'other-model')
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '质检并保存' }).click()
  await expect(page.getByText(/other-model 质检于/)).toBeVisible()
  await page.getByRole('button', { name: '暂停', exact: true }).click()
  await expect(dialog).toContainText('已经发出的请求会继续执行')
  await dialog.getByRole('button', { name: '取消' }).click()
  await expect(page.getByRole('button', { name: '暂停', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '移除账号 更新账号' }).click()
  await expect(dialog).toContainText('立即中断该账号正在进行的请求')
  await expect(dialog).toContainText('已发送到上游的请求仍可能计费')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: '移除账号 更新账号' })).toBeFocused()
  await page.getByRole('button', { name: '移除账号 更新账号' }).click()
  await dialog.getByRole('button', { name: '移除' }).click()
  await expect(page.getByText('你的私人池，等待第一个账号')).toBeVisible()
  expect((await state(page.request)).workspace?.lines.length).toBe(1)
})

test('密码修改要求重新登录，两个标签同步注销，开启验证器后要求动态验证码', async ({
  page,
  context,
  member,
}) => {
  const other = await context.newPage()
  await other.goto('/guide')
  await expect(other.getByRole('heading', { name: '接入指南', exact: true })).toBeVisible()
  await page.goto('/settings')
  await page.getByRole('button', { name: '账户安全', exact: true }).click()
  await page.getByLabel('当前密码').fill(member.password)
  await page.getByLabel('新密码', { exact: false }).first().fill('updated-fixture')
  await page.getByLabel('确认新密码').fill('mismatch')
  await page.getByRole('button', { name: '更新密码并重新登录' }).click()
  await expect(page.getByRole('alert')).toContainText('不一致')
  await page.getByLabel('确认新密码').fill('updated-fixture')
  await page.getByRole('button', { name: '更新密码并重新登录' }).click()
  await expect(page).toHaveURL(/login$/)
  await expect(other).toHaveURL(/login$/)
  await other.close()
  async function login() {
    await page.getByLabel('邮箱地址').fill(member.email)
    await page.getByLabel('登录密码', { exact: true }).fill('updated-fixture')
    await page.getByRole('button', { name: '进入工作空间' }).click()
  }
  await login()
  await expect(page).not.toHaveURL(/\/login$/)
  await page.goto('/settings')
  await page.getByRole('button', { name: '账户安全', exact: true }).click()
  await page.getByRole('button', { name: '开启两步验证' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('当前密码').fill('updated-fixture')
  await dialog.getByRole('button', { name: '获取二维码' }).click()
  const secret = await dialog.locator('code').innerText()
  const generator = new TOTP({ secret: Secret.fromBase32(secret) })
  await dialog.getByLabel('两步验证码').fill(generator.generate())
  await dialog.getByRole('button', { name: '验证并开启' }).click()
  await expect(page.getByRole('button', { name: '关闭两步验证' })).toBeVisible()
  await page.getByRole('button', { name: '用户菜单' }).click()
  await page.getByRole('menuitem', { name: '退出' }).click()
  await login()
  await expect(page.getByRole('alert')).toContainText('请输入两步验证码')
  await page.getByLabel('两步验证码').fill(generator.generate({ timestamp: Date.now() + 30000 }))
  await page.getByRole('button', { name: '进入工作空间' }).click()
  await expect(page).toHaveURL(/settings$/)
  expect(await page.evaluate(() => Object.keys(localStorage).sort())).toEqual([
    'routerapi.appearance',
  ])
})

test('管理员签发一次性 CDK，用户注册后能通过自己的邀请链接开通新工作空间', async ({
  browser,
  baseURL,
  page,
}) => {
  const owner = await browser.newPage({ baseURL })
  await owner.goto('/login')
  await owner.getByLabel('邮箱地址').fill('admin@example.org')
  await owner.getByLabel('登录密码', { exact: true }).fill('fixture-password')
  await owner.getByRole('button', { name: '进入工作空间' }).click()
  await expect(owner).not.toHaveURL(/\/login$/)
  await owner.goto('/settings')
  await owner.getByRole('button', { name: '邀请与 CDK', exact: true }).click()
  await owner.getByRole('button', { name: '生成一次性 CDK' }).click()
  const cdk = await owner.getByRole('dialog').locator('code').innerText()
  await owner.close()
  await post(page.request, 'logout')
  await page.goto('/login')
  await page.getByRole('button', { name: /使用 CDK 注册/ }).click()
  await page.getByLabel('CDK 激活码').fill(cdk)
  await page.getByLabel('邮箱地址').fill('new-member@example.org')
  await page.getByLabel('登录密码', { exact: true }).fill('new-member-fixture')
  await page.getByRole('button', { name: '注册并进入工作空间' }).click()
  await expect(page.getByText('工作空间就绪指引')).toBeVisible()
  await page.goto('/invite')
  const url = await page.locator('.invitation code').innerText()
  const guest = await browser.newPage()
  await guest.goto(url)
  await guest.getByLabel('邮箱地址').fill('new-guest@example.org')
  await guest.getByLabel('登录密码', { exact: true }).fill('new-guest-fixture')
  await guest.getByRole('button', { name: '注册并进入工作空间' }).click()
  await expect(guest.getByText('工作空间就绪指引')).toBeVisible()
  await guest.close()
  await page.getByRole('button', { name: '刷新数据' }).click()
  await expect(page.getByText('n***@example.org', { exact: true })).toBeVisible()
})

test('个人设置支持切换套餐号池分配方式与三档异常策略并在刷新和窄屏下保持正常', async ({
  page,
  member,
}) => {
  expect(member.email).toContain('@')
  await page.goto('/settings')
  await page.getByRole('button', { name: '套餐与调度', exact: true }).click()
  const orderGroup = page.getByRole('group', { name: /套餐号池分配方式/ })
  await expect(orderGroup.getByRole('button', { name: /按会话轮询（默认）/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await orderGroup.getByRole('button', { name: /主号优先/ }).click()
  await expect(orderGroup.getByRole('button', { name: /主号优先/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  const group = page.getByRole('group', { name: /套餐号池异常策略/ })
  await expect(group.getByRole('button', { name: /整池熔断/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await group.getByRole('button', { name: /单账号隔离暂停/ }).click()
  await expect(group.getByRole('button', { name: /单账号隔离暂停/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await page.reload()
  await page.getByRole('button', { name: '套餐与调度', exact: true }).click()
  await expect(orderGroup.getByRole('button', { name: /主号优先/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(group.getByRole('button', { name: /单账号隔离暂停/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await group.getByRole('button', { name: /当次无感自动切换/ }).click()
  await expect(group.getByRole('button', { name: /当次无感自动切换/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await page.setViewportSize({ width: 320, height: 844 })
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  )
  expect(overflow).toBe(false)
})
