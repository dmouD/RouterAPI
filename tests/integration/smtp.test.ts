import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createHttp } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { router } from '../../server/app.ts'
import { settings } from '../../server/config.ts'
import { parseSmtpToml, loadSmtpConfigFile } from '../../server/config-file.ts'
import type { MailMessage, MailSender } from '../../server/mail.ts'
import { createSidecarServer } from '../../server/proxy/sidecar.ts'
import { client } from './client.ts'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  while (cleanups.length) {
    await cleanups
      .pop()?.()
      .catch(() => {})
  }
})

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'routerapi-smtp-'))
  cleanups.push(async () => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('支持 TOML/JSON SMTP 配置文件解析，环境变量优先覆盖', () => {
  const dir = tempDir()
  const tomlPath = join(dir, 'config.toml')
  writeFileSync(
    tomlPath,
    `
[smtp]
enabled = true
username = "mail@example.com"
from_address = "mail@example.com"
password = "file-password"
display_name = "routerapi"
smtp_host = "smtp.example.com"
smtp_port = 994
encryption = "ssl"
`,
  )
  const parsed = parseSmtpToml(
    'enabled = true\nsmtp_host = "smtp.example.com"\nsmtp_port = 994\nencryption = "ssl"\n',
  )
  expect(parsed.smtp_port).toBe(994)
  expect(loadSmtpConfigFile(dir)).toMatchObject({
    enabled: true,
    username: 'mail@example.com',
    from_address: 'mail@example.com',
    display_name: 'routerapi',
    smtp_host: 'smtp.example.com',
    smtp_port: 994,
    encryption: 'ssl',
  })

  const cfg = settings({
    ROUTER_DATA_DIR: dir,
    ROUTER_SMTP_HOST: 'override.example.com',
    ROUTER_SMTP_PORT: '587',
    ROUTER_SMTP_ENCRYPTION: 'starttls',
  })
  expect(cfg.smtp).toMatchObject({
    enabled: true,
    host: 'override.example.com',
    port: 587,
    encryption: 'starttls',
    username: 'mail@example.com',
    password: 'file-password',
  })
})

test('SMTP 启用后：首任管理员免验证、普通注册强制验证码、忘记密码重置注销旧会话、管理员测试发信', async () => {
  const dir = tempDir()
  const sent: MailMessage[] = []
  const fakeMailer: MailSender = {
    enabled: true,
    async send(msg) {
      sent.push(msg)
    },
  }
  const cfg = settings({
    ROUTER_DATA_DIR: dir,
    ROUTER_SMTP_ENABLED: 'true',
    ROUTER_SMTP_HOST: 'smtp.example.com',
    ROUTER_SMTP_PORT: '994',
    ROUTER_SMTP_FROM_ADDRESS: 'mail@example.com',
  })
  const app = router(cfg, undefined, undefined, fakeMailer)
  cleanups.push(() => app.close())
  const server = createHttp((req, res) => {
    void app.handle(req, res, () => res.writeHead(404).end())
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw Error('服务启动失败')
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
      }),
  )
  const base = `http://127.0.0.1:${addr.port}`
  const admin = client(base)

  // 首任管理员初始化不需要邮箱验证码
  const sess0 = await admin.call('/api/session')
  expect(sess0.smtp).toBe(true)
  expect(sess0.proxy).toBeUndefined()
  await admin.call('/api/register', { email: 'admin@example.org', password: 'password-1234' })

  // 管理员测试发信成功
  await admin.call('/api/smtp/test', {})
  expect(sent.at(-1)?.to).toBe('admin@example.org')

  // 签发 CDK，注册新用户前未填验证码会被拒绝
  const { value: cdk } = await admin.call('/api/cdk', {})
  const user = client(base)
  await user.call(
    '/api/register',
    { email: 'alice@example.org', password: 'alice-password-1', cdk },
    400,
  )

  // 发送注册验证码并完成注册
  await user.call('/api/auth/send-code', { email: 'alice@example.org', purpose: 'register' })
  const regCode = /(\d{6})/.exec(sent.at(-1)!.text)![1]
  await user.call('/api/register', {
    email: 'alice@example.org',
    password: 'alice-password-1',
    cdk,
    emailCode: regCode,
  })
  expect((await user.call('/api/session')).workspace.user.email).toBe('alice@example.org')

  // 忘记密码发送验证码（未知邮箱也返回成功，防枚举）
  const beforeCount = sent.length
  await user.call('/api/auth/send-code', { email: 'nobody@example.org', purpose: 'reset' })
  expect(sent.length).toBe(beforeCount)

  await user.call('/api/auth/send-code', { email: 'alice@example.org', purpose: 'reset' })
  const resetCode = /(\d{6})/.exec(sent.at(-1)!.text)![1]
  await user.call('/api/password/reset', {
    email: 'alice@example.org',
    code: resetCode,
    next: 'alice-new-password-2',
  })

  // 重置后旧会话已注销，需用新密码登录
  expect((await user.call('/api/session')).workspace).toBeNull()
  await user.call('/api/login', {
    email: 'alice@example.org',
    password: 'alice-new-password-2',
  })
  expect((await user.call('/api/session')).workspace.user.email).toBe('alice@example.org')
})

test('配置安全：拒绝共享配置指向 Web 目录、拒绝 Sidecar 与共享配置冲突、Sidecar healthz/鉴权', async () => {
  expect(() =>
    settings({
      ROUTER_DATA_DIR: tempDir(),
      ROUTER_PROXY_EXTERNAL_CONFIG_PATH: join(process.cwd(), 'src', 'leak.json'),
    }),
  ).toThrow(/Web 目录/)

  expect(() =>
    settings({
      ROUTER_DATA_DIR: tempDir(),
      ROUTER_PROXY_EXTERNAL_URL: 'http://127.0.0.1:10900',
      ROUTER_PROXY_EXTERNAL_TOKEN: 'secret-token-123456',
      ROUTER_PROXY_EXTERNAL_CONFIG_PATH: join(tempDir(), 'shared.json'),
    }),
  ).toThrow(/不能同时设置/)

  const sidecar = createSidecarServer({
    host: '127.0.0.1',
    port: 0,
    token: 'sidecar-test-token-123456',
    engine: 'sing-box',
    bin: '/nonexistent-bin',
  })
  const port = await sidecar.listen()
  cleanups.push(() => sidecar.close())
  const health = await fetch(`http://127.0.0.1:${port}/healthz`)
  expect(health.status).toBe(200)
  const denied = await fetch(`http://127.0.0.1:${port}/v1/lines/${'a'.repeat(32)}`, {
    method: 'DELETE',
  })
  expect(denied.status).toBe(401)
})
