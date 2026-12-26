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
    'enabled = true # 启用\ndisplay_name = "routerapi" # 名称\npassword = "a\\\\n\\t\\\\\\"b\\\\\\\\"\nsmtp_host = "smtp.example.com"\nsmtp_port = 994\nencryption = "ssl"\n',
  )
  expect(parsed.enabled).toBe(true)
  expect(parsed.display_name).toBe('routerapi')
  expect(parsed.password).toBe('a\\n\t\\"b\\\\')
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
    ROUTER_SMTP_PASSWORD: '',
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

  // 注册验证码未携带有效邀请码或 CDK 时拒绝发信，且对已注册邮箱也返回 400（防枚举与 SMTP 滥用）
  const beforeRegDenied = sent.length
  await user.call('/api/auth/send-code', { email: 'admin@example.org', purpose: 'register' }, 400)
  await user.call(
    '/api/auth/send-code',
    { email: 'alice@example.org', purpose: 'register', cdk: 'invalid-cdk' },
    400,
  )
  await user.call(
    '/api/auth/send-code',
    { email: 'alice@example.org', purpose: 'register', invite: 'invalid-invite' },
    400,
  )
  expect(sent.length).toBe(beforeRegDenied)

  // 发送注册验证码并完成注册（携带有效 CDK）
  await user.call(
    '/api/auth/send-code',
    { email: 'admin@example.org', purpose: 'register', cdk },
    409,
  )
  await user.call('/api/auth/send-code', { email: 'alice@example.org', purpose: 'register', cdk })
  const regCode = /(\d{6})/.exec(sent.at(-1)!.text)![1]
  await user.call('/api/register', {
    email: 'alice@example.org',
    password: 'alice-password-1',
    cdk,
    emailCode: regCode,
  })
  expect((await user.call('/api/session')).workspace.user.email).toBe('alice@example.org')

  // 忘记密码发送验证码（未知邮箱也返回成功，且与已注册邮箱保持一致的 60 秒 429 冷却，防枚举）
  const beforeCount = sent.length
  await user.call('/api/auth/send-code', { email: 'nobody@example.org', purpose: 'reset' })
  expect(sent.length).toBe(beforeCount)
  await user.call('/api/auth/send-code', { email: 'nobody@example.org', purpose: 'reset' }, 429)

  await user.call('/api/auth/send-code', { email: 'alice@example.org', purpose: 'reset' })
  const resetCode = /(\d{6})/.exec(sent.at(-1)!.text)![1]
  // 连续 5 次输错验证码后，第 6 次即使填正确也必须被锁定返回 429（回归 P0-01 事务回滚漏洞）
  const wrongCode = resetCode === '000000' ? '111111' : '000000'
  for (let i = 0; i < 5; i++) {
    await user.call(
      '/api/password/reset',
      { email: 'alice@example.org', code: wrongCode, next: 'alice-new-password-2' },
      400,
    )
  }
  await user.call(
    '/api/password/reset',
    { email: 'alice@example.org', code: resetCode, next: 'alice-new-password-2' },
    429,
  )

  // 用新邮箱验证正常重置并注销旧会话（也验证邀请码发信路径）
  const { value: cdk2 } = await admin.call('/api/cdk', {})
  const adminInvite = (await admin.call('/api/session')).workspace.invite
  await user.call('/api/auth/send-code', {
    email: 'bob@example.org',
    purpose: 'register',
    invite: adminInvite,
  })
  const bobRegCode = /(\d{6})/.exec(sent.at(-1)!.text)![1]
  await user.call('/api/register', {
    email: 'bob@example.org',
    password: 'bob-password-123',
    cdk: cdk2,
    emailCode: bobRegCode,
  })
  await user.call('/api/auth/send-code', { email: 'bob@example.org', purpose: 'reset' })
  const bobResetCode = /(\d{6})/.exec(sent.at(-1)!.text)![1]
  await user.call('/api/password/reset', {
    email: 'bob@example.org',
    code: bobResetCode,
    next: 'bob-new-password-2',
  })

  // 重置后旧会话已注销，需用新密码登录
  expect((await user.call('/api/session')).workspace).toBeNull()
  await user.call('/api/login', {
    email: 'bob@example.org',
    password: 'bob-new-password-2',
  })
  expect((await user.call('/api/session')).workspace.user.email).toBe('bob@example.org')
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

  const ssrf = await fetch(`http://127.0.0.1:${port}/v1/lines/${'a'.repeat(32)}`, {
    method: 'PUT',
    headers: {
      Authorization: 'Bearer sidecar-test-token-123456',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      spec: {
        protocol: 'hysteria2',
        host: '169.254.169.254',
        address: '169.254.169.254',
        port: 443,
        password: 'demo-password',
      },
    }),
  })
  expect(ssrf.status).toBe(403)
})
