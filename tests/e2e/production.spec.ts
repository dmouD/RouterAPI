import { test, expect } from '@playwright/test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

async function launch(dir: string) {
  const child = spawn(process.execPath, ['--experimental-strip-types', 'server/start.ts'], {
    env: { PATH: process.env.PATH, HOME: dir, PORT: '0', ROUTER_DATA_DIR: dir },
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
    await page.goto('about:blank')
    await server.stop()
    server = await launch(dir)
    await page.goto(server.url + '/keys')
    await expect(page.getByText('restart', { exact: true })).toBeVisible()
    const models = await page.request.get(server.url + '/v1/models', {
      headers: { Authorization: 'Bearer ' + value },
    })
    expect(await models.json()).toEqual({ object: 'list', data: [] })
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
