import { randomUUID } from 'node:crypto'
import { test, expect } from '@playwright/test'
import { fixture } from '../integration/fixture'
import { chooseOption } from './fixture'

test('缓存与告警可单独访问、筛选、委派范围内联动，站内更新和邮件在隔离实例中完成', async ({
  page,
}) => {
  test.setTimeout(75_000)
  const sent: string[] = []
  const app = await fixture(0, {
    serveUI: true,
    mailer: {
      enabled: true,
      send: async (m) => {
        sent.push(m.subject)
      },
    },
  })
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.name))
  page.on('console', (entry) => {
    if (entry.type() === 'error') errors.push('console')
  })
  try {
    async function post(path: string, data: object) {
      const res = await page.request.post(app.base + '/api/' + path, {
        headers: { 'X-RouterAPI': '1' },
        data,
      })
      expect(res.status(), path).toBe(200)
      return res.json()
    }
    await post('register', { email: 'demo@example.org', password: randomUUID() })
    const probe = await post('lines/check', {
      host: '127.0.0.1',
      port: app.proxyPort,
      username: 'test-user',
      password: 'test-proxy',
    })
    const { id: lineId } = await post('lines/create', {
      ticket: probe.ticket,
      name: '临时线路',
      note: '',
    })
    const { ticket } = await post('accounts/discover', { token: 'fixture-' + randomUUID(), lineId })
    await post('accounts/create', { ticket, model: 'test-model', name: '临时账号', confirm: true })
    const key = await post('keys/create', { name: '临时密钥' })
    async function request(input: string) {
      const response = await page.request.post(app.base + '/v1/responses', {
        headers: { Authorization: 'Bearer ' + key.value, 'session-id': 'private-fixture-only' },
        data: { model: 'test-model', stream: true, input },
      })
      expect(response.status()).toBe(200)
    }
    await request('test')
    await request('test')
    const main = page.locator('main')
    const nav = page.getByRole('navigation', { name: '管理后台' })
    const dialog = page.getByRole('dialog')
    await page.goto(app.base + '/admin/cache')
    await expect(page).toHaveTitle('缓存分析 · RouterAPI')
    await expect(nav.getByRole('link', { name: '缓存分析' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    await expect(main.getByLabel('缓存与会话指标')).toContainText('25%')
    await expect(main.getByLabel('模型缓存分析')).toContainText('100%')
    await expect(main).not.toContainText('private-fixture-only')
    const trend = main.getByRole('slider', { name: '查看时段命中与复用' })
    await trend.press('ArrowLeft')
    await expect(trend).toHaveValue('46')
    await chooseOption(main.getByLabel('账号类型'), 'chatgpt')
    await expect(main).toContainText('所选时段内暂无已分配上游的网关推理请求')
    await page.reload()
    await expect(main).toContainText('所选时段内暂无已分配上游的网关推理请求')
    await page.goBack()
    await expect(main.getByLabel('模型缓存分析')).toContainText('test-model')
    await nav.getByRole('link', { name: '异常告警' }).click()
    await expect(page).toHaveTitle('异常告警 · RouterAPI')
    await expect(main).toContainText('当前筛选下暂无告警')
    const subscribe = main.getByRole('button', { name: '订阅告警邮件' })
    await subscribe.click()
    await page.keyboard.press('Escape')
    await expect(subscribe).toBeFocused()
    await subscribe.click()
    await dialog.getByRole('button', { name: '确认订阅' }).click()
    await expect(main.getByRole('button', { name: '取消邮件订阅' })).toBeVisible()
    await main.getByRole('button', { name: '规则设置' }).click()
    await main.getByRole('button', { name: '编辑上游失败率规则' }).click()
    await dialog.getByLabel('最少样本数').fill('1')
    await dialog.getByRole('button', { name: '保存规则' }).click()
    await expect(main).toContainText('至少 1 次有效尝试')
    await request('cut')
    await app.tick()
    await page.goto(app.base + '/admin/alerts')
    const record = main.getByRole('article')
    await expect(record).toContainText('上游失败率')
    await expect(page.getByRole('link', { name: '查看异常告警，1 条待处理' })).toBeVisible()
    await record.getByRole('button', { name: '静默' }).click()
    await chooseOption(dialog.getByLabel('静默时长'), '15')
    await dialog.getByRole('button', { name: '确认静默' }).click()
    await expect(record).toContainText('静默至')
    await record.getByRole('button', { name: '解除静默' }).click()
    await dialog.getByRole('button', { name: '确认解除' }).click()
    await record.getByRole('button', { name: '确认' }).click()
    await dialog.getByRole('button', { name: '确认告警' }).click()
    await expect(record).toContainText('已确认')
    await expect(page.getByRole('link', { name: '查看异常告警，0 条待处理' })).toBeVisible()
    await request('test')
    await request('test')
    await app.tick()
    await main.getByRole('button', { name: /^已恢复/ }).click()
    await expect(record).toContainText('恢复于')
    expect(sent).toEqual([expect.stringContaining('待处理'), expect.stringContaining('已恢复')])
    for (const [width, height] of [
      [1440, 960],
      [1024, 768],
      [390, 844],
      [320, 700],
    ]) {
      await page.setViewportSize({ width, height })
      if (width === 390) await page.getByRole('button', { name: '切换为暗色模式' }).click()
      for (const [path, selector] of [
        ['alerts?state=resolved', '.alert-record'],
        ['alerts?tab=rules', '.alert-rule'],
        ['cache', '.cache-trend'],
      ]) {
        await page.goto(app.base + '/admin/' + path)
        await expect(main.locator(selector).first()).toBeVisible()
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
        ).toBeLessThanOrEqual(0)
      }
    }
    expect(errors).toEqual([])
  } finally {
    await app.close()
  }
})
