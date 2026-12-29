import { chromium, expect } from '@playwright/test'
import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { planClientPath } from '../src/lib/examples.ts'
import { fixture } from '../tests/integration/fixture.ts'
import { simulatedCallback } from '../tests/integration/plan-fixture.ts'
import { renderTutorial } from './tutorial-video.mjs'

// 全程使用隔离的本机夹具。浏览器只允许访问演示实例和模拟授权的回环窗口。
async function interceptLogin(context, base) {
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') return route.abort()
    if (url.origin === base && url.pathname === '/api/chatgpt/management/open') {
      const response = await route.fetch({ maxRedirects: 0 })
      expect(response.status()).toBe(303)
      await route.fulfill({
        status: 200,
        contentType: 'text/plain; charset=utf-8',
        body: '模拟授权完成',
      })
    } else if (url.pathname === '/auth/start') {
      const response = await route.fetch({ maxRedirects: 0 })
      expect(response.status()).toBe(303)
      const callback = simulatedCallback(new URL(response.headers().location))
      expect(callback.origin).toBe(url.origin)
      await route.fulfill({ status: 303, headers: { location: callback.href } })
    } else if (url.origin === base || url.pathname === '/auth/callback') {
      await route.continue()
    } else await route.abort()
  })
}

// 在截图前替换临时身份与密钥，关闭用户层的通知浮窗，不截取登录页和回调窗口。
async function screenshot(page, options = {}) {
  await page.evaluate(() => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const node = walker.currentNode
      const text = node.textContent
        .replace(/[\w.+-]+@[\w.-]+/g, '演示用户')
        .replace(/rp-[A-Za-z0-9_-]{43}/g, 'YOUR_WORKSPACE_KEY')
        .replace(/ChatGPT · [a-f0-9]{8}/g, 'ChatGPT · 演示账号')
      if (node.textContent !== text) node.textContent = text
    }
    if (
      /rp-[A-Za-z0-9_-]{43}|oaiapp_|[?&](ticket|state|code)=|fixture-|test-proxy|@example\./i.test(
        document.body.innerText,
      )
    )
      throw Error('演示页面包含需要隐藏的内容，已停止录制')
  })
  return page.screenshot({
    animations: 'disabled',
    caret: 'hide',
    style:
      '.toast {visibility:hidden !important} input[type="password"], input[placeholder="无认证可留空"] {-webkit-text-security:disc !important}',
    ...options,
  })
}

async function record(page, server) {
  const scenes = []
  const chapters = []
  let duration = 0
  const main = page.getByRole('main')
  const dialog = page.getByRole('dialog')
  const button = (name, root = page) => root.getByRole('button', { name, exact: true })
  const link = (name, root = page) => root.getByRole('link', { name, exact: true })
  const choice = (value) => page.getByRole('option', { name: value, exact: true })
  function chapter(name, path, route) {
    console.log('录制', name)
    chapters.push({ name, path, time: duration, route })
  }

  // 每一步在真实控件上定位。镜头宽度使用页面 CSS 像素，录制和字幕共享同一条时间线。
  async function show(target, title, caption, { click = false, width = 680, seconds = 4 } = {}) {
    await expect(target).toBeVisible()
    if (click) await expect(target).toBeEnabled()
    await target.scrollIntoViewIfNeeded()
    await page.evaluate(() => document.fonts.ready)
    await page.waitForTimeout(220)
    const box = await target.boundingBox()
    if (!box) throw Error('录制时找不到控件：' + title)
    const panel = await target.evaluate((el) => {
      const section = el.closest('.code-block, .line-form, dialog, .plan-account')
      return section?.getBoundingClientRect().toJSON()
    })
    scenes.push({
      title,
      caption,
      width,
      seconds,
      box,
      panel,
      click,
      time: duration,
      chapter: chapters.length - 1,
      image: await screenshot(page),
    })
    duration += seconds
    if (click) await target.click()
  }
  const click = (target, title, caption, width, seconds) =>
    show(target, title, caption, { click: true, width, seconds })

  await page.goto(server.base)
  await page.getByLabel('邮箱地址').fill('tutorial@example.org')
  await page.getByLabel('登录密码', { exact: true }).fill('fixture-tutorial')
  await button('创建并进入工作空间').click()
  await expect(page.locator('.flowsteps a')).toHaveCount(4)
  chapter('两种接入方式', '/')
  await show(
    page.locator('[data-tour="ready"]'),
    '从工作台选择接入方式',
    '普通 API Key 和 ChatGPT 套餐各有一份接入清单。',
    { width: 1280 },
  )
  await click(
    page.getByRole('link', { name: /配置专属 ISP/ }),
    '先准备一条可用线路',
    '本次演示先配置 ISP，再分别接入两种号池。',
    840,
    3,
  )

  chapter('配置 ISP 线路', '/proxy', 'both')
  await click(
    button('添加线路'),
    '打开「我的 ISP」',
    '点击「添加线路」，这里以 SOCKS5 为例。',
    1050,
    3,
  )
  await dialog.getByLabel('ISP 名称').fill('演示线路')
  await dialog
    .getByLabel('快速解析导入')
    .fill('socks5h://test-user:test-proxy@127.0.0.1:' + server.proxyPort)
  await click(
    button('解析填入', dialog),
    '解析代理地址',
    '填写线路名称，粘贴本人有权使用的代理地址。',
    740,
  )
  await click(
    button('检测连接与出口', dialog),
    '检测连接与出口',
    '核对主机、端口和认证信息，再检测出口。',
    720,
  )
  await expect(dialog.getByText(/检测通过 · 出口/)).toBeVisible()
  await click(
    button('保存专属 ISP 配置', dialog),
    '确认出口 IP 后保存',
    '第一条线路会成为默认线路。演示地址仅供测试。',
    720,
  )
  await expect(dialog).toHaveCount(0)
  await link('前往我的号池').click()

  chapter('接入上游 API Key', '/accounts', 'api')
  await click(
    button('一键自动上号'),
    '选择普通 API Key 接入',
    '已知模型 ID 用「一键自动上号」，否则选「添加 API Key」。',
    1040,
    5,
  )
  await dialog.getByLabel('账号名称').fill('开发账号')
  await dialog.getByLabel('上游 API Key').fill('fixture-record')
  await dialog.getByLabel('质检模型').fill('test-model')
  await show(
    dialog.getByLabel('质检模型'),
    '填入上游密钥和模型 ID',
    '选好绑定线路，填写服务商提供的密钥和模型 ID。',
  )
  await dialog.getByRole('checkbox').check()
  await click(
    button('一键授权并质检', dialog),
    '确认质检费用',
    '质检会发起一次模型请求，核对费用提示后再确认。',
  )
  await expect(dialog).toHaveCount(0)
  await expect(main.getByText('开发账号', { exact: true })).toBeVisible()
  await click(
    link('API 密钥', main),
    '质检通过后创建工作空间密钥',
    '上游密钥留在服务端。给客户端单独创建密钥。',
    820,
  )

  chapter('创建 API 密钥', '/keys', 'api')
  await click(
    button('创建密钥').first(),
    '为每台设备单独签发密钥',
    '点击「创建密钥」，用设备名称区分用途。',
    1020,
    3,
  )
  await button('主力开发机 Codex', dialog).click()
  await click(
    button('创建密钥', dialog),
    '核对号池类型',
    '普通密钥选择「API Key 账号」，只能调用普通号池。',
    690,
  )
  await expect(dialog.locator('.secret-text')).toBeVisible()
  await click(
    link('打开接入指南', dialog),
    '妥善保管工作空间密钥',
    '把密钥保存在本机安全位置，再打开接入指南。',
    680,
  )

  chapter('配置 Codex CLI', '/guide', 'api')
  await expect(button('复制 Codex 配置')).toBeEnabled()
  await show(
    page.locator('.endpoint'),
    '核对接口地址',
    '使用当前部署的地址，选择与客户端对应的示例。',
    { width: 1160 },
  )
  await click(
    button('Bash / macOS'),
    '选择模型和终端',
    '这里选 Bash。Windows 用户可以切换到 PowerShell。',
    810,
  )
  await page.locator('.guide-main .code-block').first().scrollIntoViewIfNeeded()
  await show(
    button('复制 Codex 配置'),
    '合并 Codex 配置',
    '将提供方配置合并到 config.toml，保留现有设置。',
    { width: 850 },
  )
  await show(
    button('复制启动命令'),
    '在本地终端启动 Codex',
    '将 YOUR_API_KEY 换成刚创建的普通密钥，再运行命令。',
    { width: 800, seconds: 5 },
  )

  await link('工作台').click()
  chapter('连接 ChatGPT', '/accounts', 'plan')
  await expect(page.locator('.ready .flowsteps a')).toHaveCount(4)
  await click(
    button('套餐 API', page.locator('.ready')),
    '切换到套餐 API',
    '回到工作台，切换到「套餐 API」查看接入清单。',
    1060,
  )
  await click(
    page.getByRole('link', { name: /授权 ChatGPT/ }),
    '从「授权 ChatGPT」开始',
    '已有 ISP 可直接用这条路线，无需先添加上游 API Key。',
    1200,
    5,
  )
  await click(
    button('添加账号'),
    '连接本人的 ChatGPT 账号',
    '在「我的号池」点击「添加账号」，进入套餐授权。',
    1040,
  )
  await dialog.getByRole('checkbox').check()
  await click(
    dialog.getByRole('button', { name: /继续授权/ }),
    '核对浏览器的代理出口',
    '将浏览器代理设为所选 ISP，确认出口一致后再继续。',
    820,
  )
  await dialog.getByRole('checkbox').check()
  await click(
    button('生成 RouterCli 授权链接', dialog),
    '生成一次性主授权链接',
    '再次核对线路。授权链接仅限本人使用，请勿转发。',
    790,
  )
  const primary = link('Continue with ChatGPT', dialog)
  await show(
    primary,
    '在 OpenAI 授权页完成登录',
    '点击 Continue with ChatGPT，在授权页核对应用名 RouterAPI。',
    { width: 790, seconds: 5 },
  )
  const [login] = await Promise.all([page.waitForEvent('popup'), primary.click()])
  await login.waitForURL('**/api/chatgpt/received')
  await login.close()
  await click(
    button('保存主授权并继续 OS OAuth', dialog),
    '核对身份后保存主授权',
    '只使用套餐可选「仅保存主授权」。这里继续设置额度同步。',
    790,
    5,
  )
  await click(
    button('开始 OS OAuth 授权', dialog),
    '按需同步 Codex 额度',
    'OS OAuth 单独管理 Codex 额度，需要安装 Codex CLI。',
    760,
  )
  const manage = link('打开 Codex 授权页', dialog)
  await show(manage, '使用同一账号和工作区', '在 Codex 授权页选择主授权所用的账号和工作区。', {
    width: 750,
  })
  const [management] = await Promise.all([page.waitForEvent('popup'), manage.click()])
  await expect(management.locator('body')).toContainText('模拟授权完成')
  await management.close()
  await expect(dialog.getByText('两次授权的邮箱一致')).toBeVisible({ timeout: 15000 })
  await dialog.getByRole('checkbox').check()
  await click(
    button('保存管理授权', dialog),
    '确认工作区并保存管理授权',
    '核对两次登录的工作区。Codex 额度和应用限额分别计算。',
    810,
    5,
  )
  await expect(dialog).toHaveCount(0)

  chapter('套餐质检与入池', '/accounts', 'plan')
  const account = page.locator('.plan-account')
  await click(
    button('模型质检', account),
    '按模型进行质检',
    '在套餐账号行查看 Codex 剩余额度，点击「模型质检」。',
    1030,
  )
  await expect(dialog.getByLabel('质检模型')).toHaveAttribute('data-value', 'test-model')
  await dialog.getByRole('checkbox').check()
  await click(
    button('确认质检', dialog),
    '确认使用套餐额度',
    '质检按模型分别进行。选中模型并确认消耗一次额度。',
    730,
  )
  await click(
    button('加入套餐号池', account),
    '将已通过质检的账号入池',
    '质检成功后，点击该账号的「加入套餐号池」。',
    1010,
  )
  await click(
    button('确认加入', dialog),
    '核对开放的模型',
    '核对模型和线路。入池后本人的套餐密钥即可使用它。',
    680,
  )
  await expect(account).toContainText('已加入套餐号池')

  chapter('套餐密钥与接入', '/keys?scope=chatgpt', 'plan')
  await click(
    link('创建套餐密钥', main),
    '创建套餐专用密钥',
    '号池状态栏显示可用模型和分配策略。点击「创建套餐密钥」。',
    1110,
    5,
  )
  await expect(dialog.getByLabel('号池类型')).toHaveAttribute('data-value', 'chatgpt')
  await dialog.getByLabel('密钥名称').fill('个人套餐')
  await dialog.getByRole('checkbox').check()
  await click(
    button('创建密钥', dialog),
    '选择 ChatGPT 套餐号池',
    '填写名称，确认仅供本人使用并同意消耗套餐额度。',
    730,
  )
  await expect(dialog.locator('.secret-text')).toBeVisible()
  await click(
    link('打开接入指南', dialog),
    '打开套餐接入指南',
    '单独保存这把套餐密钥。普通密钥和套餐密钥不能混用。',
    685,
  )
  await expect(page.getByLabel('套餐模型')).toHaveAttribute('data-value', 'test-model')
  await show(
    page.getByLabel('套餐模型'),
    '按模型分配或指定账号',
    '选择已通过质检的模型。默认按号池策略分配账号。',
    { width: 700 },
  )
  await show(
    page.locator('.guide-plan-code .code-block').first(),
    '从环境变量读取密钥',
    '按示例设置 ROUTERAPI_PLAN_KEY，先查询可用模型。',
    { width: 810, seconds: 5 },
  )
  await show(
    page.locator('.guide-plan-code .code-block').last(),
    '通过 Responses 调用套餐模型',
    '核对模型和输入后再运行请求。实际调用会消耗套餐额度。',
    { width: 820, seconds: 5 },
  )

  chapter('套餐接入 CC Switch', planClientPath('CC Switch'), 'plan')
  await click(
    button('CC Switch', main),
    '打开 CC Switch 套餐教程',
    '在「套餐 API」下选择 CC Switch，先核对套餐专用密钥和模型。',
    760,
  )
  await expect(page).toHaveURL(server.base + planClientPath('CC Switch'))
  const guide = page.locator('.switch-guide')
  const fields = guide.locator('.switch-fields')
  await show(
    guide.locator('.stepBlock').first().locator('p').first(),
    '为 Codex 添加自定义供应商',
    '在 CC Switch 依次选择 Codex、直连、添加供应商和自定义配置。',
    { width: 830, seconds: 5 },
  )
  await show(
    fields.locator('div').filter({ hasText: '请求地址' }),
    '复制当前实例的请求地址',
    '名称填 RouterAPI Plan。复制本页地址，保留一个 /v1，不追加 /responses。',
    { width: 825, seconds: 5 },
  )
  await show(
    fields.locator('div').filter({ hasText: 'API Key' }),
    '填写自己的套餐密钥',
    '在密钥页找到同名的 ChatGPT 套餐密钥，手动复制到 CC Switch 的 API Key 栏。',
    { width: 825, seconds: 5 },
  )
  await show(
    fields.locator('div').filter({ hasText: '默认模型' }),
    '选择原生 Responses 和套餐模型',
    '上游格式选 Responses（原生）。默认模型使用已通过质检的模型 ID。',
    { width: 825, seconds: 5 },
  )
  const config = guide.locator('.code-block')
  await expect(config).toContainText('model = "test-model"')
  await show(
    config,
    '核对 config.toml 供应商配置',
    '核对地址、模型和重试设置。只合并对应配置，保留其他设置。默认由渠道分配账号。',
    { width: 940, seconds: 6 },
  )
  await show(
    guide.locator('.stepBlock').last().locator('p').first(),
    '切换供应商并重启 Codex',
    '保存后切换到 RouterAPI Plan。重启 Codex，确认愿意消耗额度后用新会话测试。',
    { width: 825, seconds: 6 },
  )
  await show(
    guide.locator('.stepBlock').last().locator('p').last(),
    '回到 RouterAPI 核对请求',
    '在使用记录中筛选「ChatGPT API」，核对密钥名称、模型和请求状态。',
    { width: 825, seconds: 5 },
  )

  chapter('运行智商测试', '/iq-test')
  await click(
    link('智商测试'),
    '用固定题目比较模型',
    '也可以直接在工作空间测试模型，无需手动粘贴密钥。',
    810,
  )
  await button('糖果测试').click()
  await page.getByLabel('使用我的 API 密钥').click()
  await click(
    choice('套餐 API · 个人套餐'),
    '选择套餐密钥',
    '普通和套餐密钥分开标注。切换号池后需重新选择模型。',
    680,
  )
  await expect(page.getByLabel('测试模型')).toBeEnabled()
  await page.getByLabel('测试模型').click()
  await click(
    choice('test-model'),
    '选择可用的套餐模型',
    '这里只列出已入池、质检通过且线路可用的模型。',
    645,
  )
  await click(
    button('剩余糖果'),
    '选择题目变体',
    '这里用「糖果测试」的第二道题，推理强度保留模型默认值。',
    820,
    5,
  )
  await click(
    button('立即生成'),
    '手动发起一次测试',
    '套餐密钥仅支持手动测试。每小时任务使用普通密钥。',
    750,
  )
  // 只覆盖测试上游的本次回答，沿用真实调度、结果保存与计量。
  server.plan.respond = () =>
    Response.json({
      status: 'completed',
      output: [
        {
          type: 'message',
          content: [
            {
              type: 'output_text',
              text: '原来有 24 颗糖。\n取走一半后还有 9 + 3 = 12 颗，所以原来有 12 × 2 = 24 颗。',
            },
          ],
        },
      ],
      usage: { input_tokens: 12, output_tokens: 5, input_tokens_details: { cached_tokens: 2 } },
    })
  await click(
    button('确认调用', dialog),
    '核对模型和额度提示',
    '确认密钥、模型和题目后，再点击「确认调用」。',
    655,
  )
  await expect(dialog.locator('.model-output')).toContainText('24 颗糖')
  server.plan.respond = undefined
  await show(
    dialog.locator('.model-output'),
    '查看本次回答',
    '结果会标注调用来源，最近 24 小时内可以回看。',
    { width: 950 },
  )
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await click(
    link('API 调用', main),
    '从生成记录进入用量明细',
    '在「近 24 小时生成记录」旁点击「API 调用」。',
    830,
    3,
  )

  chapter('用量与缓存命中率', '/usage')
  const cache = page.locator('.usage-stat').filter({ hasText: '缓存命中率' })
  await expect(cache).toContainText('%')
  await show(cache, '查看整体缓存命中率', '只统计上游已报告缓存明细的请求，按输入 Token 加权。', {
    width: 740,
    seconds: 5,
  })
  await page.getByLabel('请求类别').click()
  await click(
    choice('ChatGPT 糖果测试'),
    '按题目筛选套餐用量',
    '在请求类别中选择「ChatGPT 糖果测试」，单独查看这次调用。',
    850,
    5,
  )
  const filtered = page.locator('.usage-filter-cache')
  await expect(filtered).toContainText('16.7%')
  await show(
    filtered.locator('strong'),
    '对照筛选后的缓存命中率',
    '本例 12 个输入 Token 中有 2 个命中缓存，命中率为 16.7%。',
    { width: 700, seconds: 5 },
  )
  const billing = page.getByRole('cell', { name: 'ChatGPT 套餐', exact: true })
  await page
    .getByRole('columnheader', { name: '费用', exact: true })
    .evaluate((cell) =>
      cell.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'instant' }),
    )
  await show(
    billing,
    '确认套餐计量方式',
    '套餐调用记录实际用量，费用栏的横线表示未按 API 单价估算。',
    { width: 1050, seconds: 5 },
  )
  return { chapters, scenes, duration }
}

const temp = await mkdtemp(join(tmpdir(), 'routerapi-tutorial-'))
let server, browser
try {
  server = await fixture(5189)
  browser = await chromium.launch({
    executablePath:
      process.env.CHROMIUM_PATH ??
      (existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined),
  })
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 2,
    locale: 'zh-CN',
    reducedMotion: 'reduce',
    colorScheme: 'light',
  })
  await interceptLogin(context, server.base)
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  const timeline = await record(page, server)
  await page.goto(server.base + '/guide')
  await expect(page.getByRole('button', { name: '复制 Codex 配置' })).toBeEnabled()
  await page.setViewportSize({ width: 1440, height: 960 })
  await screenshot(page, { path: join(temp, 'guide-desktop.png'), scale: 'css', fullPage: true })
  await page.getByRole('button', { name: '切换为暗色模式' }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  await screenshot(page, { path: join(temp, 'guide-mobile.png'), scale: 'css', fullPage: true })
  await context.close()
  await renderTutorial(browser, temp, timeline)
  for (const name of ['guide-desktop.png', 'guide-mobile.png'])
    await copyFile(join(temp, name), join('docs', name))
  for (const ext of ['webm', 'vtt', 'json'])
    await copyFile(join(temp, 'tutorial.' + ext), join('src/assets', 'tutorial.' + ext))
  console.log('已生成本地接入教程，共 ' + timeline.duration + ' 秒')
} finally {
  await browser?.close()
  await server?.close()
  await rm(temp, { recursive: true, force: true })
}
