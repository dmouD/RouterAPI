import { chromium } from '@playwright/test'
import { fixture } from '../tests/integration/fixture.ts'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, copyFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// 在空白浏览器中操作本地界面。只在所有步骤和转码都成功后替换教程。
const temp = await mkdtemp(join(tmpdir(), 'routerapi-tutorial-'))
const server = await fixture(5189)
const path =
  process.env.CHROMIUM_PATH ??
  (existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined)
let browser
try {
  browser = await chromium.launch({ executablePath: path })
  const page = await browser.newPage({
    viewport: { width: 1440, height: 810 },
    deviceScaleFactor: 4 / 3,
    locale: 'zh-CN',
    reducedMotion: 'reduce',
  })
  page.setDefaultTimeout(5000)
  const video = join(temp, 'tutorial.webm')
  const captions = ['WEBVTT', '']
  const time = (s) =>
    '00:' +
    String(Math.floor(s / 60)).padStart(2, '0') +
    ':' +
    String(s % 60).padStart(2, '0') +
    '.000'
  let frame = 0
  async function show(target, caption, click = true) {
    await target.waitFor({ state: 'visible' })
    await target.evaluate((el) => {
      el.scrollIntoView({ block: 'center' })
      el.style.outline = '3px solid #3455eb'
      el.style.outlineOffset = '4px'
    })
    await page.waitForTimeout(200)
    const box = await target.boundingBox()
    await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.5)
    await page.screenshot({
      path: join(temp, frame + '.png'),
      animations: 'disabled',
      mask: [page.locator('dialog code.secret-text, .profile small')],
      maskColor: '#91a3b6',
    })

    captions.push(time(frame * 3) + ' --> ' + time(frame * 3 + 3), caption, '')
    frame++
    await target.evaluate((el) => {
      el.style.outline = ''
      el.style.outlineOffset = ''
    })
    if (click) await target.click()
  }
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  const link = (name) => page.getByRole('link', { name, exact: true }).first()
  await page.goto(server.base)
  await page.getByLabel('邮箱地址').fill('tutorial@example.org')
  await page.getByLabel('登录密码', { exact: true }).fill('fixture-tutorial')
  await button('创建并进入工作空间').click()

  await show(page.locator('[data-tour="ready"]'), '工作台的四步清单会显示接入进度。', false)
  await show(link('先配置 ISP'), '先打开「我的 ISP」，配置第一条代理线路。')
  await page
    .getByLabel('快速解析导入')
    .fill('socks5h://test-user:test-proxy@127.0.0.1:' + server.proxyPort)
  await show(button('解析填入'), '粘贴你有权使用的 SOCKS5 代理地址，点击「解析填入」。')
  await show(
    page.getByLabel('代理公网地址'),
    '核对主机、端口和认证信息。画面中的本机地址仅供测试。',
    false,
  )
  await show(button('检测连接与出口'), '点击「检测连接与出口」，核对代理出口 IP 和延迟。')
  await page.getByText(/检测通过 · 出口/).waitFor()
  await show(button('保存专属 ISP 配置'), '保存后，第一条线路会自动成为默认线路。')
  await show(link('添加账号'), '选择「添加账号」，进入我的号池。')
  await show(button('一键自动上号'), '已知模型 ID 时可选择「一键自动上号」。')
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('上游 API Key').fill('fixture-record')
  await dialog.getByLabel('质检模型').fill('test-model')
  await dialog.getByRole('checkbox').check()
  await show(button('一键授权并质检'), '填写上游 API Key 和模型，确认可能产生的费用，再发起质检。')
  await show(
    page.getByRole('main').getByRole('link', { name: 'API 密钥' }),
    '账号显示正常后，进入「API 密钥」。',
  )
  await show(button('创建密钥'), '为本地开发工具创建一把独立密钥。')
  await show(button('主力开发机 Codex'), '填写名称，或直接选择一个快捷名称。')
  await show(
    page.getByRole('dialog').getByRole('button', { name: '创建密钥' }),
    '确认创建。请妥善保管工作空间密钥。',
  )
  await show(
    page.getByRole('dialog').getByRole('link', { name: '打开接入指南' }),
    '打开「接入指南」查看配置示例。',
  )
  await show(page.locator('.endpoint'), '接口地址会跟随当前部署站点自动生成。', false)
  await show(
    page.locator('.guide-tabs'),
    '根据客户端选择 Codex CLI、Cockpit Tools 或 HTTP。',
    false,
  )
  await show(button('Bash / macOS'), '选择对应的终端环境，下方命令会同步更新。')
  await show(button('复制启动命令'), '复制当前示例。示例仅包含占位密钥，请勿提交真实凭据。', false)
  await page.goto(server.base + '/guide')
  await page.getByRole('heading', { name: '接入指南', exact: true }).waitFor()
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.screenshot({
    path: join(temp, 'guide-desktop.png'),
    scale: 'css',
    animations: 'disabled',
    fullPage: true,
  })
  await button('切换为暗色模式').click()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({
    path: join(temp, 'guide-mobile.png'),
    scale: 'css',
    animations: 'disabled',
    fullPage: true,
  })
  execFileSync('ffmpeg', [
    '-loglevel',
    'error',
    '-framerate',
    '1/3',
    '-i',
    join(temp, '%d.png'),
    '-vf',
    'fps=5',
    '-pix_fmt',
    'yuv420p',
    '-c:v',
    'libvpx-vp9',
    '-crf',
    '25',
    '-b:v',
    '0',
    '-threads',
    '4',
    '-row-mt',
    '1',
    '-speed',
    '4',
    video,
  ])
  for (const file of ['guide-desktop.png', 'guide-mobile.png'])
    await copyFile(join(temp, file), join('docs', file))
  await copyFile(video, 'src/assets/tutorial.webm')
  await writeFile('src/assets/tutorial.vtt', captions.join('\n'))
  console.log('已生成本地接入教程，共 ' + frame * 3 + ' 秒')
} finally {
  await browser?.close()
  await server.close()
  await rm(temp, { recursive: true, force: true })
}
