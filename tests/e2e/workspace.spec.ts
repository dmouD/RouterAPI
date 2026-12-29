import { readFile } from 'node:fs/promises'
import tutorial from '../../src/assets/tutorial.json' with { type: 'json' }
import { test, expect, post, provision, state, chooseOption } from './fixture'
const pages = [
  ['/', '工作台'],
  ['/guide', '接入指南'],
  ['/proxy', '我的 ISP'],
  ['/accounts', '我的号池'],
  ['/channels', '渠道管理'],
  ['/chatgpt', 'ChatGPT 套餐'],
  ['/keys', 'API 密钥'],
  ['/usage', '使用记录'],
  ['/iq-test', '智商测试'],
  ['/settings', '个人设置'],
  ['/invite', '邀请注册'],
  ['/changelog', '更新日志'],
  ['/tutorial', '教程视频'],
  ['/login', '登录私人工作空间'],
]

test('主要页面跨断点检查，无横向溢出或控制台错误', async ({ page }) => {
  test.setTimeout(90000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  for (const [path, name] of pages) {
    if (path === '/login') await post(page.request, 'logout')
    await page.goto(path)
    await expect(page.locator('main')).toBeVisible()
    await expect(page.locator('body')).toContainText(name)
    for (const [width, height] of [
      [1440, 960],
      [1024, 768],
      [961, 810],
      [768, 1024],
      [390, 844],
      [320, 700],
    ]) {
      await page.setViewportSize({ width, height })
      if (width >= 961 && path !== '/login') {
        const profile = page.locator('.profile')
        await expect(profile).toBeInViewport({ ratio: 1 })
      }
      const causes = await page.evaluate(() => {
        if (document.documentElement.scrollWidth <= window.innerWidth) return []
        return [...document.querySelectorAll('body *')]
          .filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1)
          .slice(0, 5)
          .map((el) => el.tagName + '.' + el.className)
      })
      expect.soft(causes, path + ' ' + width + 'px').toEqual([])
    }
  }
  expect(errors).toEqual([])
})

test('本地服务不提供仓库说明文件', async ({ request }) => {
  for (const path of ['/README.md', '/@fs/' + process.cwd() + '/README.md', '/AGENTS.md']) {
    const response = await request.get(path)
    expect([403, 404]).toContain(response.status())
  }
})

test('快速跳转支持关键字、键盘和焦点恢复，桌面折叠后仍可用手机导航', async ({ page }) => {
  await page.goto('/')
  const jump = page.getByRole('button', { name: '快速跳转' })
  await jump.click()
  const input = page.getByRole('combobox', { name: '搜索页面' })
  await expect(input).toBeFocused()
  await input.fill('没有这个页面')
  await input.press('Enter')
  await expect(page.getByText('没有找到匹配的页面')).toBeVisible()
  await input.press('Escape')
  await expect(jump).toBeFocused()
  await page.keyboard.press('Control+k')
  await input.press('ArrowDown')
  await expect(page.getByRole('option', { selected: true })).toContainText('我的 ISP')
  await input.press('Enter')
  await expect(page).toHaveURL(/\/proxy$/)
  await page.getByRole('button', { name: '隐藏侧栏' }).click()
  await page.reload()
  await expect(page.getByRole('button', { name: '显示侧栏' })).toBeVisible()
  await expect(page.locator('.workspace')).toHaveAttribute('data-mini', 'y')
  await expect(page.getByRole('navigation').getByText('使用记录', { exact: true })).toBeHidden()
  await page.keyboard.press('Meta+k')
  await input.fill('用量')
  await input.press('Enter')
  await expect(page).toHaveURL(/\/usage$/)
  await page.setViewportSize({ width: 320, height: 700 })
  await page.getByRole('button', { name: '展开导航' }).click()
  await page.getByRole('navigation').getByRole('link', { name: '接入指南' }).click()
  await expect(page).toHaveURL(/\/guide$/)
  await jump.click()
  await expect(input).toBeFocused()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
})

test('教程的两种接入路线、跨分钟跳转和中文字幕与视频同步', async ({ page }) => {
  await page.goto('/tutorial')
  const video = page.locator('video')
  await page.getByRole('button', { name: '点击播放 · 接入流程与中文字幕' }).click()
  await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.paused)).toBe(false)
  await expect
    .poll(() => video.evaluate((el: HTMLVideoElement) => el.textTracks[0]?.cues?.length))
    .toBeGreaterThan(0)
  await expect(video).toHaveJSProperty('duration', tutorial.duration)
  const cues = await video.evaluate((el: HTMLVideoElement) =>
    Array.from(el.textTracks[0].cues ?? [], (cue) => [cue.startTime, cue.endTime]),
  )
  expect(cues[0][0]).toBe(0)
  expect(cues.at(-1)?.[1]).toBe(tutorial.duration)
  for (const [i, [start, end]] of cues.entries()) {
    expect(end).toBeGreaterThan(start)
    if (i) expect(start).toBe(cues[i - 1][1])
  }
  const chapters = page.locator('.movie-chapters')
  await expect(chapters.locator('.chapter')).toHaveCount(tutorial.chapters.length)
  for (const { time, name, path } of tutorial.chapters) {
    expect(cues.some(([start]) => start === time)).toBe(true)
    await expect(chapters.locator('.chapter').filter({ hasText: name }).locator('code')).toHaveText(
      new Date(time * 1000).toISOString().slice(14, 19),
    )
    await expect(
      chapters.getByRole('link', { name: '打开「' + name + '」对应页面' }),
    ).toHaveAttribute('href', path)
  }
  await page.getByRole('button', { name: '1.5x' }).click()
  await expect(video).toHaveJSProperty('playbackRate', 1.5)
  const diagram = page.locator('.diagram')
  await expect(diagram.getByRole('link', { name: '配置 Codex CLI' })).toHaveAttribute(
    'href',
    '/guide',
  )
  for (const [name, caption] of [
    ['连接 ChatGPT', '套餐 API'],
    ['套餐接入 CC Switch', 'CC Switch'],
    ['运行智商测试', '工作空间测试模型'],
    ['用量与缓存命中率', '输入 Token'],
  ]) {
    const target = chapters.getByRole('button', {
      name: new RegExp('[0-9]{2}:[0-5][0-9].*' + name),
    })
    await target.click()
    await expect(target).toHaveAttribute('aria-pressed', 'true')
    await expect
      .poll(() =>
        video.evaluate((el: HTMLVideoElement) => {
          const active = el.textTracks[0].activeCues?.[0]
          return active instanceof VTTCue ? active.text : ''
        }),
      )
      .toContain(caption)
    await expect(page.locator('.movie-caption')).toContainText(caption)
  }
  await video.evaluate((el: HTMLVideoElement) => {
    el.pause()
    el.textTracks[0].mode = 'disabled'
  })
  await expect(page.locator('.movie-caption')).toHaveCount(0)
  await video.evaluate((el: HTMLVideoElement) => {
    el.textTracks[0].mode = 'showing'
  })
  await expect(page.locator('.movie-caption')).toContainText('输入 Token')
  await expect(diagram.getByRole('link', { name: '套餐密钥与接入' })).toHaveAttribute(
    'href',
    '/keys?scope=chatgpt',
  )
  await expect(diagram.getByRole('link', { name: '套餐接入 CC Switch' })).toHaveAttribute(
    'href',
    '/guide?scope=chatgpt&client=cc-switch',
  )
  await page.setViewportSize({ width: 320, height: 844 })
  await diagram.getByRole('button', { name: /跳转至套餐质检与入池/ }).click()
  await expect(video).toBeInViewport()
  await expect(chapters.locator('.current')).toContainText('套餐质检与入池')
  await expect(page.locator('.movie-caption')).toContainText('Codex 剩余额度')
  expect(await page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(320)
  await page.getByRole('button', { name: 'API Key', exact: true }).click()
  await expect(diagram.getByRole('link', { name: '配置 Codex CLI' })).toBeVisible()
  await chapters.getByRole('link', { name: '打开「运行智商测试」对应页面' }).click()
  await expect(page).toHaveURL(/\/iq-test$/)
})

test('退出后需重新登录，回到原访问页面', async ({ page, member }) => {
  await page.goto('/guide')
  await page.getByRole('button', { name: '用户菜单' }).click()
  await page.getByRole('menuitem', { name: '退出' }).click()
  await expect(page).toHaveURL(/\/login$/)
  await page.goto('/accounts')
  await expect(page).toHaveURL(/\/login$/)
  expect((await state(page.request)).workspace).toBeNull()
  await page.getByRole('button', { name: /使用 CDK 注册/ }).click()
  await expect(page.getByText('CDK 激活码')).toBeVisible()
  await page.getByRole('button', { name: /返回登录/ }).click()
  await page.getByRole('button', { name: '随机重构' }).click()
  await page.getByLabel('邮箱地址').fill(member.email)
  await page.getByLabel('登录密码', { exact: true }).fill(member.password)
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: '进入工作空间' }).click()
  await expect(page).toHaveURL(/accounts$/)
  expect((await state(page.request)).workspace?.user.email).toBe(member.email)
})

test('邀请重置、预览和更新日志筛选', async ({ page, browser }) => {
  await page.goto('/invite')
  const url = await page.locator('.invitation code').innerText()
  await expect(page.locator('#invite-code')).toBeVisible()
  await page.getByRole('button', { name: '重置邀请码' }).click()
  await page.getByRole('button', { name: '取消' }).click()
  await expect(page.locator('.invitation code')).toHaveText(url)
  await page.getByRole('button', { name: '重置邀请码' }).click()
  await page.getByRole('dialog').getByRole('button', { name: '重置' }).click()
  await expect(page.locator('.invitation code')).not.toHaveText(url)
  await page.getByRole('button', { name: '预览邀请页' }).click()
  await expect(page.getByText('免 CDK 邀请注册')).toBeVisible()
  const guest = await browser.newPage()
  await guest.goto(url)
  await guest.getByLabel('邮箱地址').fill('inactive@example.com')
  await guest.getByLabel('登录密码', { exact: true }).fill('invalid-link')
  await guest.getByRole('button', { name: '注册并进入工作空间' }).click()
  await expect(guest.getByRole('alert')).toContainText('邀请链接已失效')
  await guest.close()
  await page.goto('/changelog')
  await page.getByRole('searchbox').fill('R41')
  await expect(page.locator('article')).toContainText('额度重置券')
  await page.getByRole('searchbox').fill('R46')
  await expect(page.locator('article')).toHaveCount(1)
  await page.getByRole('button', { name: '展开详情' }).click()
  await expect(page.locator('article ul')).toBeVisible()
  await page.getByRole('button', { name: 'Pre-release' }).click()
  await expect(page.getByText('没有匹配的版本')).toBeVisible()
})

test('模型测试与统计、筛选、导出及工作台联动', async ({ page }) => {
  const { key } = await provision(page.request)
  await page.goto('/iq-test')
  await chooseOption(page.getByLabel('使用我的 API 密钥'), key.id)
  await chooseOption(page.getByLabel('测试模型'), 'test-model')
  await page.getByRole('button', { name: '立即生成' }).click()
  await page.getByRole('button', { name: '确认调用' }).click()
  await expect(page.locator('figure')).toContainText('鹈鹕')
  await page.getByRole('button', { name: '关闭', exact: true }).click()
  await page.getByRole('button', { name: '糖果测试' }).click()
  await page.getByRole('button', { name: '立即生成' }).click()
  await page.getByRole('button', { name: '确认调用' }).click()
  await expect(page.locator('figure')).toContainText('35 颗糖果')
  await page.getByRole('button', { name: '关闭', exact: true }).click()
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: '开启每小时测试' }).click()
  await expect(page.getByText(/下次运行/)).toBeVisible()
  await page.reload()
  await page.getByRole('button', { name: '关闭每小时测试' }).click()
  await page.getByRole('button', { name: '确认关闭' }).click()
  await expect(page.getByText('已关闭', { exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'API 调用' }).click()
  await expect(page.locator('tbody tr')).toHaveCount(3)
  await expect(page.locator('.usage-stat').first().locator('strong')).toHaveText('3')
  await chooseOption(page.getByLabel('请求类别'), '糖果测试')
  await expect(page.locator('tbody tr')).toHaveCount(1)
  await page.getByRole('button', { name: '重置' }).click()
  await page.getByRole('button', { name: '列设置' }).click()
  await page.getByLabel('IP', { exact: true }).uncheck()
  await page.getByRole('button', { name: '完成' }).click()
  await expect(page.getByRole('columnheader', { name: 'IP' })).toHaveCount(0)
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出 CSV' }).click()
  const file = await download
  expect(file.suggestedFilename()).toBe('usage.csv')
  const csv = await readFile(await file.path(), 'utf8')
  const [header, ...records] = csv.trim().split(/\r?\n/)
  expect(header).toContain('"缓存","缓存命中率"')
  expect(records).toHaveLength(3)
  for (const record of records) expect(record).toContain('"3","25%"')
  await page.getByRole('link', { name: '工作台' }).click()
  await expect(page.locator('.stats a').nth(1).locator('strong')).toHaveText('3')
})

test('从渠道进入使用记录，改名后仍按原编号汇总和导出，窄屏可清除筛选', async ({ page }) => {
  const { account } = await provision(page.request)
  const { id } = await post(page.request, 'channels/create', { name: '历史名称', scope: 'api' })
  await post(page.request, 'channels/move', { id, accountId: account.id, confirm: true })
  const { value } = await post(page.request, 'keys/create', { name: '开发', channelIds: [id] })
  const response = await page.request.post('/v1/responses', {
    headers: { Authorization: 'Bearer ' + value },
    data: { model: 'test-model', input: 'sample' },
  })
  expect(response.status()).toBe(200)
  const name = '新的渠道名称'.repeat(6)
  await post(page.request, 'channels/edit', { id, name })
  await page.goto('/channels')
  await page.locator('a[href="/usage?channel=' + id + '"]').click()
  const selector = page.getByLabel('统计渠道')
  await expect(selector).toHaveAttribute('data-value', id)
  await expect(page.locator('tbody tr')).toHaveCount(1)
  await expect(page.locator('tbody')).toContainText('历史名称')
  await expect(page.locator('.usage-stat').first().locator('strong')).toHaveText('1')
  await expect(page.locator('.usage-stat').last().locator('strong')).toHaveText('25%')
  await page.reload()
  await expect(selector).toHaveAttribute('data-value', id)
  const pending = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出 CSV' }).click()
  const file = await pending
  const csv = await readFile(await file.path(), 'utf8')
  expect(csv).toContain('"渠道"')
  expect(csv).toContain('"历史名称"')
  expect(csv).not.toContain('默认 API Key')
  await page.setViewportSize({ width: 320, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
  await chooseOption(selector, { label: '全部渠道' })
  await expect(page.locator('tbody tr')).toHaveCount(2)
  await page.goBack()
  await expect(selector).toHaveAttribute('data-value', id)
})

test('网关通过服务端鉴权，停用立即生效', async ({ page, request }) => {
  const { key } = await provision(page.request)
  const headers = { Authorization: 'Bearer ' + key.value }
  expect((await request.post('/__demo/state')).status()).toBe(404)
  const noKey = await request.get('/v1/models')
  expect(noKey.status()).toBe(401)
  const models = await request.get('/v1/models', { headers })
  expect((await models.json()).data[0].id).toEqual('test-model')
  const example = { model: 'test-model', input: 'Hello' }
  const result = await request.post('/v1/responses', { headers, data: example })
  expect((await result.json()).output[0].content[0].text).toContain('test output: Hello')
  const sse = await request.post('/v1/responses', { headers, data: { ...example, stream: true } })
  expect(sse.headers()['content-type']).toMatch(/text\/event-stream/)
  const events = (await sse.text())
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => JSON.parse(line.slice(6)))
  expect(events.at(-1).type).toBe('response.completed')
  expect(
    events
      .filter((e) => e.type === 'response.output_text.delta')
      .map((e) => e.delta)
      .join(''),
  ).toEqual('你好')
  const wrongModel = await request.post('/v1/responses', {
    headers,
    data: { ...example, model: 'unknown' },
  })
  expect(wrongModel.status()).toBe(400)
  const wrongType = await request.post('/v1/responses', { headers, data: '{}' })
  expect(wrongType.status()).toBe(415)
  const broken = await request.post('/v1/responses', {
    headers: { ...headers, 'Content-Type': 'application/json' },
    data: '{no',
  })
  expect(broken.status()).toBe(400)
  await page.goto('/usage')
  await expect(page.locator('tbody tr')).toHaveCount(3)
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('已刷新')
  await expect(page.locator('tbody tr')).toHaveCount(3)
  await page.getByRole('link', { name: 'API 密钥', exact: true }).click()
  await page.getByRole('button', { name: '停用' }).click()
  await page.getByRole('dialog').getByRole('button', { name: '停用' }).click()
  await expect.poll(async () => (await request.get('/v1/models', { headers })).status()).toBe(401)
})

test('窄屏长名称可换行，跨标签停用密钥会更新接入指南', async ({ page, context }) => {
  const long = 'demo'.repeat(16)
  await provision(page.request, long)
  await page.setViewportSize({ width: 320, height: 690 })
  for (const path of ['/', '/accounts', '/proxy', '/keys', '/guide']) {
    await page.goto(path)
    await expect(page.locator('h1').first()).toBeVisible()
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
      path,
    ).toBeLessThanOrEqual(320)
  }
  await expect(page.getByRole('button', { name: '导入 Cockpit Tools' })).toBeVisible()
  const other = await context.newPage()
  await other.goto('/keys')
  await other.getByRole('button', { name: '停用' }).click()
  await other.getByRole('dialog').getByRole('button', { name: '停用' }).click()
  await expect(page.getByRole('link', { name: '前往创建 API 密钥' })).toHaveCount(2)
  await other.close()
})
