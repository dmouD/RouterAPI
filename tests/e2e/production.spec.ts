import { test, expect } from '@playwright/test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

async function freePort() {
  const probe = createServer()
  probe.listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const address = probe.address()
  probe.close()
  if (!address || typeof address === 'string') throw Error('无法申请临时端口')
  return address.port
}

async function launch(dir: string, extraEnv: Record<string, string> = {}) {
  const child = spawn(process.execPath, ['--experimental-strip-types', 'server/start.ts'], {
    env: { PATH: process.env.PATH, HOME: dir, PORT: '0', ROUTER_DATA_DIR: dir, ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const output = createInterface({ input: child.stdout })
  const stopped = once(child, 'exit')
  async function stop() {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
    await stopped
    output.close()
  }
  try {
    const ready = once(output, 'line', { signal: AbortSignal.timeout(5000) }).then(([line]) =>
      String(line),
    )
    const result = await Promise.race([
      ready,
      stopped.then(() => {
        throw Error('生产进程启动失败')
      }),
    ])
    const url = /^RouterAPI (http:\/\/127\.0\.0\.1:\d+)$/.exec(result)?.[1]
    if (!url) throw Error('生产进程没有返回监听地址')
    return { url, stop }
  } catch (e) {
    await stop()
    throw e
  }
}

test('独立生产进程首次初始化，重启保留登录和密钥，私有文件无法访问', async ({ page }) => {
  const dir = await mkdtemp(join(tmpdir(), 'routerapi-production-'))
  let server: Awaited<ReturnType<typeof launch>> | undefined
  try {
    server = await launch(dir)
    const pageLoad = await page.goto(server.url + '/guide')
    expect(pageLoad?.headers()['content-security-policy']).toContain("frame-ancestors 'none'")
    await expect(page.getByText('创建管理员账号', { exact: true })).toBeVisible()
    await page.getByLabel('邮箱地址').fill('production@example.org')
    await page.getByLabel('登录密码', { exact: true }).fill('production-test')
    await page.getByRole('button', { name: '创建并进入工作空间' }).click()
    await expect(page.getByRole('heading', { name: '接入指南', exact: true })).toBeVisible()
    await page.getByRole('link', { name: 'API 密钥', exact: true }).click()
    await page.getByRole('button', { name: '创建密钥' }).first().click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('密钥名称').fill('restart')
    await dialog.getByRole('button', { name: '创建密钥' }).click()
    const value = await dialog.locator('code').innerText()
    const rejected = await page.request.post(server.url + '/v1/responses', { data: {} })
    expect(rejected.status()).toBe(401)
    const requestId = rejected.headers()['x-routerapi-request-id']
    expect(requestId).toMatch(/^[a-f0-9]{32}$/)
    await page.goto(server.url + '/admin/monitor')
    await expect(
      page.getByRole('main').getByRole('link', { name: '密钥无效或已停用' }),
    ).toBeVisible()
    await page.goto('about:blank')
    await server.stop()
    server = await launch(dir)
    await page.goto(server.url + '/keys')
    await expect(page.getByText('restart', { exact: true })).toBeVisible()
    const models = await page.request.get(server.url + '/v1/models', {
      headers: { Authorization: 'Bearer ' + value },
    })
    expect(await models.json()).toEqual({ object: 'list', data: [] })
    await page.goto(server.url + '/admin/cache')
    await expect(page.getByLabel('缓存与会话指标')).toBeVisible()
    await page.goto(server.url + '/admin/alerts?tab=rules')
    await expect(page.getByRole('heading', { name: '实例告警规则' })).toBeVisible()
    await expect(page.getByRole('button', { name: '订阅告警邮件' })).toBeDisabled()
    await page.goto(server.url + '/admin/diagnostics?requestId=' + requestId)
    await expect(page.getByRole('dialog')).toContainText('密钥无效或已停用')
    for (const path of [
      '/README.md',
      '/AGENTS.md',
      '/.routerapi/master.key',
      '/.routerapi/workspace.db',
      '/.env',
    ]) {
      expect((await page.request.get(server.url + path)).status()).toBe(404)
    }
  } finally {
    await server?.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test('独立生产进程支持远程套餐模式与无域名 HTTP 源，展示手动粘贴回调界面', async ({ page }) => {
  const dir = await mkdtemp(join(tmpdir(), 'routerapi-remote-prod-'))
  const port = await freePort()
  const remoteOrigin = `http://localhost:${port}`
  let server: Awaited<ReturnType<typeof launch>> | undefined
  try {
    server = await launch(dir, {
      HOST: '127.0.0.1',
      PORT: String(port),
      ROUTER_ALLOW_INSECURE_HTTP: '1',
      ROUTER_ALLOW_REMOTE_PLAN: '1',
      ROUTER_PUBLIC_ORIGIN: remoteOrigin,
    })
    // 外部源无法完成首次管理员初始化
    await page.goto(remoteOrigin + '/login')
    await page.getByLabel('邮箱地址').fill('remote@example.org')
    await page.getByLabel('登录密码', { exact: true }).fill('remote-password')
    await page.getByRole('button', { name: '创建并进入工作空间' }).click()
    await expect(page.getByRole('alert')).toContainText('回环地址')

    // 通过回环地址初始化管理员
    await page.goto(server.url + '/login')
    await page.getByLabel('邮箱地址').fill('remote@example.org')
    await page.getByLabel('登录密码', { exact: true }).fill('remote-password')
    await page.getByRole('button', { name: '创建并进入工作空间' }).click()
    await expect(page.getByRole('heading', { name: '工作空间就绪指引' })).toBeVisible()

    // 切到外部 HTTP 源登录（验证非 HTTPS 下 Cookie 正常生效且远程套餐开启）
    await page.goto(remoteOrigin + '/login')
    await page.getByLabel('邮箱地址').fill('remote@example.org')
    await page.getByLabel('登录密码', { exact: true }).fill('remote-password')
    await page.getByRole('button', { name: '进入工作空间' }).click()
    await expect(page.getByRole('heading', { name: '工作空间就绪指引' })).toBeVisible()
    await page.goto(remoteOrigin + '/settings')
    await page.getByRole('button', { name: '套餐与调度', exact: true }).click()
    await expect(page.getByText('远程模式已启用')).toBeVisible()
    await page
      .getByRole('group', { name: /套餐号池异常策略/ })
      .getByRole('button', { name: /当次无感自动切换/ })
      .click()
    await expect(
      page
        .getByRole('group', { name: /套餐号池异常策略/ })
        .getByRole('button', { name: /当次无感自动切换/ }),
    ).toHaveAttribute('aria-pressed', 'true')

    await page.goto(remoteOrigin + '/chatgpt')
    await page.getByRole('button', { name: /Continue with ChatGPT/ }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('heading', { name: '完成 ChatGPT 远程授权' })).toBeVisible()
    await expect(dialog.getByLabel('粘贴浏览器回调链接')).toBeVisible()
    const href = await dialog
      .getByRole('link', { name: /Continue with ChatGPT/ })
      .getAttribute('href')
    expect(href).toMatch(/^https:\/\/auth\.openai\.com\/api\/accounts\/authorize\?/)
    await dialog.getByRole('button', { name: '取消' }).click()

    await page.goto(remoteOrigin + '/guide?scope=chatgpt')
    await expect(page.getByText('远程已启用')).toBeVisible()
    await expect(page.getByText(remoteOrigin + '/v1', { exact: true })).toBeVisible()
  } finally {
    await server?.stop()
    await rm(dir, { recursive: true, force: true })
  }
})
