import { once } from 'node:events'
import { createServer, request as httpRequest, type IncomingHttpHeaders } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { client } from './client'
import { fixture } from './fixture'
import { simulatedCallback } from './plan-fixture'

let app: Awaited<ReturnType<typeof fixture>>
const model = 'test-model'

function rawRequest(
  base: string,
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
) {
  const target = new URL(path, base)
  return new Promise<{ status: number; headers: IncomingHttpHeaders; text: string }>(
    (resolve, reject) => {
      const req = httpRequest(
        {
          hostname: target.hostname,
          port: target.port,
          path: target.pathname + target.search,
          method: options.method ?? 'GET',
          headers: options.headers,
        },
        (res) => {
          const chunks: Buffer[] = []
          res.on('data', (chunk: Buffer) => chunks.push(chunk))
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              text: Buffer.concat(chunks).toString('utf8'),
            }),
          )
        },
      )
      req.on('error', reject)
      if (options.body) req.write(options.body)
      req.end()
    },
  )
}

function remoteClient(base: string, origin: string, extraHeaders: Record<string, string> = {}) {
  const host = new URL(origin).host
  let cookie = ''
  let lastSetCookie = ''
  async function call(path: string, body?: unknown, status = 200) {
    const res = await rawRequest(base, path, {
      method: body ? 'POST' : 'GET',
      headers: {
        Host: host,
        Origin: origin,
        Cookie: cookie,
        'X-RouterApi': '1',
        'Content-Type': 'application/json',
        ...extraHeaders,
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    const set = res.headers['set-cookie']?.[0]
    if (set) {
      lastSetCookie = set
      cookie = set.split(';')[0]
    }
    const result = JSON.parse(res.text)
    expect(res.status, path + ' ' + result.error?.message).toBe(status)
    return result
  }
  return {
    call,
    cookie: () => cookie,
    lastSetCookie: () => lastSetCookie,
    state: async () => (await call('/api/session')).workspace!,
  }
}

async function addLine(who: ReturnType<typeof remoteClient>, name = 'isp-remote') {
  const checked = await who.call('/api/lines/check', {
    host: '127.0.0.1',
    port: app.proxyPort,
    username: 'test-user',
    password: 'test-proxy',
  })
  const { id } = await who.call('/api/lines/create', { ticket: checked.ticket, name, note: '' })
  return { id, exitIp: checked.exitIp as string }
}

beforeEach(async () => {
  app = await fixture()
})
afterEach(async () => {
  vi.restoreAllMocks()
  await app.close()
})

it('支持无域名 HTTP 接入并自动适配 Cookie Secure，首次管理员初始化仍禁止外部抢注', async () => {
  const httpOrigin = 'http://198.51.100.10:5173'
  app.config.origin = httpOrigin
  app.config.allowInsecureHttp = true
  const external = remoteClient(app.base, httpOrigin)
  await external.call(
    '/api/register',
    { email: 'hijack@example.org', password: 'external-password' },
    403,
  )
  const local = client(app.base)
  await local.call('/api/register', { email: 'admin@example.org', password: 'admin-password' })
  await external.call('/api/login', { email: 'admin@example.org', password: 'admin-password' })
  expect(external.lastSetCookie()).toContain('HttpOnly')
  expect(external.lastSetCookie()).not.toContain('Secure')
  expect((await external.state()).user.email).toBe('admin@example.org')

  app.config.origin = 'https://workspace.test'
  const httpsExternal = remoteClient(app.base, 'https://workspace.test')
  await httpsExternal.call('/api/login', { email: 'admin@example.org', password: 'admin-password' })
  expect(httpsExternal.lastSetCookie()).toContain('; Secure')
})

it('远程三步弹窗支持粘贴 127.0.0.1 回调完成 ISP 绑定主授权，校验来源与一次性消费且终端仍限本机', async () => {
  const local = client(app.base)
  await local.call('/api/register', { email: 'owner@example.org', password: 'owner-password' })
  const invite = (await local.state()).invite

  const origin = 'https://workspace.test'
  app.config.origin = origin
  app.config.allowRemotePlan = true
  const owner = remoteClient(app.base, origin, { 'X-Forwarded-For': '203.0.113.9' })
  await owner.call('/api/login', { email: 'owner@example.org', password: 'owner-password' })
  const other = remoteClient(app.base, origin, { 'X-Forwarded-For': '203.0.113.10' })
  await other.call('/api/register', {
    email: 'guest@example.org',
    password: 'guest-password',
    invite,
  })

  expect(await owner.call('/api/chatgpt/status', {})).toMatchObject({
    local: true,
    remote: true,
    poolPolicy: 'pool_pause',
    poolOrder: 'round_robin',
    terminalUntil: null,
  })
  await owner.call('/api/chatgpt/pair', { id: 'a'.repeat(32), code: '12345678' }, 403)
  await owner.call('/api/chatgpt/unpair', {}, 403)
  expect(
    (
      await rawRequest(app.base, '/api/chatgpt/terminal/open', {
        method: 'POST',
        headers: { Host: 'workspace.test', 'X-RouterApi': '1', 'Content-Type': 'application/json' },
        body: '{}',
      })
    ).status,
  ).toBe(403)

  const line = await addLine(owner)
  const locked = await owner.call('/api/chatgpt/connect/lock', {
    lineId: line.id,
    exitIp: line.exitIp,
    confirm: true,
  })
  expect(locked.manual).toBe(true)
  const generated = await owner.call('/api/chatgpt/connect/generate', {
    flow: locked.flow,
    confirm: true,
  })
  expect(generated.manual).toBe(true)
  expect(generated.url).toMatch(/^https:\/\/auth\.openai\.com\/api\/accounts\/authorize\?/)
  const authUrl = new URL(generated.url)
  const callback = simulatedCallback(authUrl, 'success').href

  // 错误域名、错误端口或错误 state 均返回 400 且保留等待状态
  await owner.call(
    '/api/chatgpt/connect/callback',
    { flow: locked.flow, callbackUrl: 'https://evil.test/auth/callback?code=1&state=2' },
    400,
  )
  await owner.call(
    '/api/chatgpt/connect/callback',
    { flow: locked.flow, callbackUrl: callback.replace('state=', 'state=wrong-') },
    400,
  )
  // 跨用户提交拒绝
  await other.call(
    '/api/chatgpt/connect/callback',
    { flow: locked.flow, callbackUrl: callback },
    410,
  )

  const verified = await owner.call('/api/chatgpt/connect/callback', {
    flow: locked.flow,
    callbackUrl: callback,
  })
  expect(verified.phase).toBe('verified')
  expect(verified.email).toBe('person@example.org')
  // 同一流程回调不可重复提交
  await owner.call(
    '/api/chatgpt/connect/callback',
    { flow: locked.flow, callbackUrl: callback },
    409,
  )

  const saved = await owner.call('/api/chatgpt/connect/complete', {
    flow: locked.flow,
    confirm: true,
  })
  expect(saved.id).toMatch(/^[a-f0-9]{32}$/)
  expect(app.planRoutes.length).toBeGreaterThan(0)
  await app.restart()
  expect((await owner.call('/api/chatgpt/status', {})).profiles[0]).toMatchObject({
    id: saved.id,
    lineId: line.id,
    exitIp: line.exitIp,
    status: 'ready',
  })
})

it('远程 /chatgpt 快速直连与 Codex OS OAuth 管理授权支持粘贴回调与严格回环校验，并开启定时刷新', async () => {
  const local = client(app.base)
  await local.call('/api/register', { email: 'owner@example.org', password: 'owner-password' })
  const origin = 'https://workspace.test'
  app.config.origin = origin
  app.config.allowRemotePlan = true
  const owner = remoteClient(app.base, origin, { 'X-Forwarded-For': '203.0.113.11' })
  await owner.call('/api/login', { email: 'owner@example.org', password: 'owner-password' })

  const started = await owner.call('/api/chatgpt/start', {})
  expect(started.manual).toBe(true)
  expect(started.url).toMatch(/^https:\/\/auth\.openai\.com\/api\/accounts\/authorize\?/)
  const cancelFlow = await owner.call('/api/chatgpt/start', {})
  await owner.call('/api/chatgpt/cancel', { flow: cancelFlow.flow })
  await owner.call(
    '/api/chatgpt/callback',
    {
      flow: cancelFlow.flow,
      callbackUrl: simulatedCallback(new URL(cancelFlow.url), 'success').href,
    },
    410,
  )

  const fresh = await owner.call('/api/chatgpt/start', {})
  const cb = simulatedCallback(new URL(fresh.url), 'success').href
  await owner.call(
    '/api/chatgpt/callback',
    { flow: fresh.flow, callbackUrl: 'http://127.0.0.1:1/bad' },
    400,
  )
  expect(await owner.call('/api/chatgpt/callback', { flow: fresh.flow, callbackUrl: cb })).toEqual({
    notice: 'connected',
  })
  const profileId = (await owner.call('/api/chatgpt/status', {})).profiles[0].id as string

  // 模拟本机 codex app-server 的回环回调监听
  let receivedPath = ''
  const codexServer = createServer((req, res) => {
    receivedPath = req.url ?? ''
    app.codex.finish(true)
    res.writeHead(200).end('ok')
  })
  codexServer.listen(0, '127.0.0.1')
  await once(codexServer, 'listening')
  const codexAddr = codexServer.address()
  if (!codexAddr || typeof codexAddr === 'string') throw Error('failed to bind codex mock')
  const expectedCallback = `http://127.0.0.1:${codexAddr.port}/auth/callback`
  app.codex.url =
    'https://auth.openai.com/authorize?state=codex-ok&redirect_uri=' +
    encodeURIComponent(expectedCallback)

  try {
    const mgmt = await owner.call('/api/chatgpt/management/start', {
      id: profileId,
      confirm: true,
    })
    expect(mgmt.manual).toBe(true)
    expect(mgmt.url).toBe(app.codex.url)

    // 拒绝任何非精确匹配回环回调地址的输入（防 SSRF）
    for (const bad of [
      'https://evil.test/auth/callback?code=1&state=codex-ok',
      `http://127.0.0.1:${codexAddr.port}/other?code=1&state=codex-ok`,
      `http://127.0.0.1:${codexAddr.port === 1 ? 2 : 1}/auth/callback?code=1&state=codex-ok`,
      expectedCallback,
    ]) {
      await owner.call(
        '/api/chatgpt/management/callback',
        { flow: mgmt.flow, callbackUrl: bad },
        400,
      )
    }
    expect(receivedPath).toBe('')

    const progress = await owner.call('/api/chatgpt/management/callback', {
      flow: mgmt.flow,
      callbackUrl: expectedCallback + '?code=codex-code&state=codex-ok',
    })
    expect(receivedPath).toBe('/auth/callback?code=codex-code&state=codex-ok')
    expect(progress.phase).toBe('verified')
    await owner.call('/api/chatgpt/management/confirm', { flow: mgmt.flow, confirm: true })
    expect(app.codex.reads).toBe(1)

    // 远程开启时后台定时额度刷新也正常运行
    app.codex.used = 64
    const db = new DatabaseSync(join(app.dir, 'workspace.db'))
    try {
      db.exec('UPDATE chatgpt_management SET nextAt=1')
    } finally {
      db.close()
    }
    await app.tick()
    expect(app.codex.reads).toBe(2)
    expect(
      (await owner.call('/api/chatgpt/status', {})).profiles[0].management.snapshot.buckets[0]
        .windows[0].remaining,
    ).toBe(36)
  } finally {
    codexServer.close()
  }
})

it('支持套餐号池异常策略三档切换（整池熔断、单账号隔离暂停、当次无感自动切换）并持久化', async () => {
  const local = client(app.base)
  await local.call('/api/register', { email: 'owner@example.org', password: 'owner-password' })
  const origin = 'https://workspace.test'
  app.config.origin = origin
  app.config.allowRemotePlan = true
  const owner = remoteClient(app.base, origin, { 'X-Forwarded-For': '203.0.113.12' })
  await owner.call('/api/login', { email: 'owner@example.org', password: 'owner-password' })

  async function joinDirect(mode: string) {
    const started = await owner.call('/api/chatgpt/start', {})
    const cb = simulatedCallback(new URL(started.url), mode).href
    await owner.call('/api/chatgpt/callback', { flow: started.flow, callbackUrl: cb })
    const status = await owner.call('/api/chatgpt/status', {})
    const id = String(status.profiles.find((p: { active: boolean }) => p.active).id)
    await owner.call('/api/chatgpt/check', { id, model, confirm: true })
    await owner.call('/api/chatgpt/pool', { id, join: true, confirm: true })
    return id
  }

  const a = await joinDirect('success')
  const b = await joinDirect('second')
  const key = await owner.call('/api/keys/create', {
    name: 'remote-plan-key',
    scope: 'chatgpt',
    confirm: true,
  })
  const callPool = (input?: string, headers: Record<string, string> = {}, extra: object = {}) =>
    rawRequest(app.base, '/v1/' + (input === undefined ? 'models' : 'responses'), {
      method: input === undefined ? 'GET' : 'POST',
      headers: {
        Host: 'workspace.test',
        'X-Forwarded-For': '203.0.113.12',
        Authorization: 'Bearer ' + key.value,
        'Content-Type': 'application/json',
        ...headers,
      },
      body: input === undefined ? undefined : JSON.stringify({ model, input, ...extra }),
    })

  // 1. 默认整池熔断（pool_pause）
  expect((await owner.state()).user.planPolicy).toBe('pool_pause')
  expect(JSON.parse((await callPool()).text).data).toHaveLength(1)
  expect((await callPool('limited')).status).toBe(429)
  expect((await callPool('next-while-paused')).status).toBe(429)
  await owner.call('/api/chatgpt/pool', { id: a, join: true, confirm: true })

  // 2. 单账号隔离暂停（account_pause）：当次照实报错，后续新请求自动分给其余正常账号，且重启持久化
  await owner.call('/api/chatgpt/pool/policy', { policy: 'account_pause' })
  await app.restart()
  expect((await owner.state()).user.planPolicy).toBe('account_pause')
  const firstLimited = await callPool('limited')
  expect(firstLimited.status).toBe(429)
  const pausedProfile = String(firstLimited.headers['x-routerapi-profile'])
  const healthyProfile = pausedProfile === a ? b : a
  const nextOk = await callPool('after-single-pause')
  expect(nextOk.status).toBe(200)
  expect(nextOk.headers['x-routerapi-profile']).toBe(healthyProfile)
  // 指定已暂停账号仍被拒绝
  expect((await callPool('pin-paused', { 'x-routerapi-profile': pausedProfile })).status).toBe(429)
  // 第二个账号也限流后，全部暂停
  expect((await callPool('limited')).status).toBe(429)
  expect((await callPool('all-paused')).status).toBe(429)
  // 手动恢复两个账号
  await owner.call('/api/chatgpt/pool', { id: a, join: true, confirm: true })
  await owner.call('/api/chatgpt/pool', { id: b, join: true, confirm: true })

  // 3. 当次无感自动切换（failover）：首个账号 429 且未输出内容时，同一次请求切到第二个账号完成
  await owner.call('/api/chatgpt/pool/policy', { policy: 'failover' })
  // 显式指定单账号（pin）遇 429 绝不切号
  const pinnedLimited = await callPool('limited', { 'x-routerapi-profile': a })
  expect(pinnedLimited.status).toBe(429)
  expect(pinnedLimited.headers['x-routerapi-profile']).toBe(a)
  // B 仍正常
  const stillB = await callPool('only-b')
  expect(stillB.status).toBe(200)
  expect(stillB.headers['x-routerapi-profile']).toBe(b)

  // 恢复 A，模拟本次请求首个命中的账号遇到 429，在未写出响应前自动无感切到另一账号完成 200
  await owner.call('/api/chatgpt/pool', { id: a, join: true, confirm: true })
  const beforeFailover = app.plan.inputs.length
  app.plan.limitCount = 1
  const switched = await callPool('failover-hello')
  expect(switched.status).toBe(200)
  const winner = String(switched.headers['x-routerapi-profile'])
  const loser = winner === a ? b : a
  expect(app.plan.inputs).toHaveLength(beforeFailover + 2)
  const profilesAfter = (await owner.call('/api/chatgpt/status', {})).profiles as {
    id: string
    pool?: { paused: number }
  }[]
  expect(profilesAfter.find((p) => p.id === loser)?.pool?.paused).toBe(429)
  expect(profilesAfter.find((p) => p.id === winner)?.pool?.paused).toBe(0)
  const history = (await owner.state()).history
  expect(history[0].status).toBe(200)
  expect(history[1].status).toBe(429)

  // 流式已输出首段后中途断流（cut）绝不重放切号
  await owner.call('/api/chatgpt/pool', { id: loser, join: true, confirm: true })
  const beforeCut = app.plan.inputs.length
  const cut = await callPool('cut', {}, { stream: true })
  expect(cut.text).toContain('未收到完成事件')
  expect(app.plan.inputs).toHaveLength(beforeCut + 1)

  // 验证旧库升级兼容：缺少 planPolicy 列时重启迁移自动回填默认 pool_pause
  const db = new DatabaseSync(join(app.dir, 'workspace.db'))
  try {
    db.exec('ALTER TABLE users DROP COLUMN planPolicy')
  } finally {
    db.close()
  }
  await app.restart()
  expect((await owner.state()).user.planPolicy).toBe('pool_pause')
})

it('已绑定 ISP 的账号在 Codex 管理授权、刷新和注销时严格经账号主备 ISP，拒绝绕过代理且断线绝不回退直连', async () => {
  const local = client(app.base)
  await local.call('/api/register', { email: 'owner@example.org', password: 'owner-password' })
  const origin = 'https://workspace.test'
  app.config.origin = origin
  app.config.allowRemotePlan = true
  const owner = remoteClient(app.base, origin, { 'X-Forwarded-For': '203.0.113.15' })
  await owner.call('/api/login', { email: 'owner@example.org', password: 'owner-password' })

  // 创建主备两条 ISP 线路（分别用不同 SOCKS5 账号区分）
  const primary = await addLine(owner, 'isp-primary')
  const backupChecked = await owner.call('/api/lines/check', {
    host: '127.0.0.1',
    port: app.proxyPort,
    username: 'test-second',
    password: 'test-proxy',
  })
  const backup = {
    id: (
      await owner.call('/api/lines/create', {
        ticket: backupChecked.ticket,
        name: 'isp-backup',
        note: '',
      })
    ).id as string,
    exitIp: backupChecked.exitIp as string,
  }

  // 绑定主 ISP 完成 ChatGPT 主授权
  const locked = await owner.call('/api/chatgpt/connect/lock', {
    lineId: primary.id,
    exitIp: primary.exitIp,
    confirm: true,
  })
  const generated = await owner.call('/api/chatgpt/connect/generate', {
    flow: locked.flow,
    confirm: true,
  })
  await owner.call('/api/chatgpt/connect/callback', {
    flow: locked.flow,
    callbackUrl: simulatedCallback(new URL(generated.url), 'success').href,
  })
  const { id: profileId } = await owner.call('/api/chatgpt/connect/complete', {
    flow: locked.flow,
    confirm: true,
  })

  // 启动模拟本机 Codex 回调服务
  const codexServer = createServer((_req, res) => {
    app.codex.finish(true)
    res.writeHead(200).end('ok')
  })
  codexServer.listen(0, '127.0.0.1')
  await once(codexServer, 'listening')
  const codexAddr = codexServer.address()
  if (!codexAddr || typeof codexAddr === 'string') throw Error('failed to bind codex mock')
  const expectedCallback = `http://127.0.0.1:${codexAddr.port}/auth/callback`
  app.codex.url =
    'https://auth.openai.com/authorize?state=codex-isp&redirect_uri=' +
    encodeURIComponent(expectedCallback)

  try {
    // 1. 若检测到 Codex 绕过代理直连（proxyHits === 0），拒绝保存并清理临时槽位
    app.codex.bypassProxy = true
    const bypassStart = await owner.call('/api/chatgpt/management/start', {
      id: profileId,
      confirm: true,
    })
    expect(app.codex.proxies.at(-1)?.username).toBe('test-user')
    const bypassProgress = await owner.call('/api/chatgpt/management/callback', {
      flow: bypassStart.flow,
      callbackUrl: expectedCallback + '?code=c1&state=codex-isp',
    })
    expect(bypassProgress.phase).toBe('failed')
    expect(bypassProgress.error).toContain('未经已绑定的 ISP 代理')
    await owner.call(
      '/api/chatgpt/management/confirm',
      { flow: bypassStart.flow, confirm: true },
      409,
    )
    await vi.waitFor(() => expect(app.codex.sessions.size).toBe(0))
    app.codex.bypassProxy = false

    // 2. 正常经主 ISP 代理完成 OS OAuth 管理授权并保存
    const okStart = await owner.call('/api/chatgpt/management/start', {
      id: profileId,
      confirm: true,
    })
    expect(app.codex.proxies.at(-1)?.username).toBe('test-user')
    const okProgress = await owner.call('/api/chatgpt/management/callback', {
      flow: okStart.flow,
      callbackUrl: expectedCallback + '?code=c2&state=codex-isp',
    })
    expect(okProgress.phase).toBe('verified')
    await owner.call('/api/chatgpt/management/confirm', { flow: okStart.flow, confirm: true })
    const readsAfterConfirm = app.codex.reads
    expect(readsAfterConfirm).toBe(2)

    // 3. 主 ISP 出口 IP 变化后，刷新与定时同步不启动 Codex、不回退直连，且保留原快照进入退避（非永久失效）
    app.exit.ip = '198.51.100.200'
    await owner.call('/api/lines/recheck', { id: primary.id })
    const proxyOpensBefore = app.codex.proxies.length
    const refreshed = await owner.call('/api/chatgpt/management/refresh', { id: profileId })
    expect(refreshed.error).toContain('未回退直连')
    expect(refreshed.nextAt).toBeGreaterThan(Date.now())
    expect(refreshed.snapshot.buckets[0].windows[0].remaining).toBe(73)
    expect(app.codex.proxies.length).toBe(proxyOpensBefore)
    expect(app.codex.reads).toBe(readsAfterConfirm)

    // 4. 线路不可用时断开管理授权：绝不回退直连调 account/logout，但仍清理本机目录
    const logoutBefore = app.codex.logout
    const disconnected = await owner.call('/api/chatgpt/management/disconnect', {
      id: profileId,
      confirm: true,
    })
    expect(disconnected).toEqual({ revoked: false, removed: true })
    expect(app.codex.logout).toBe(logoutBefore)
    expect(app.codex.sessions.size).toBe(0)

    // 5. 线路不可用且无备用时，禁止发起新的管理授权（直接 409 不启动 Codex）
    await owner.call('/api/chatgpt/management/start', { id: profileId, confirm: true }, 409)
    expect(app.codex.proxies.length).toBe(proxyOpensBefore)

    // 6. 配置备用 ISP 为 auto 策略后（备用出口仍与确认时一致），管理授权与刷新自动走备用 ISP
    app.exit.ip = primary.exitIp
    await owner.call('/api/lines/recheck', { id: backup.id })
    await owner.call('/api/chatgpt/route', {
      id: profileId,
      lineId: primary.id,
      backupLineId: backup.id,
      backupExitIp: backup.exitIp,
      policy: 'auto',
      confirm: true,
    })
    const backupStart = await owner.call('/api/chatgpt/management/start', {
      id: profileId,
      confirm: true,
    })
    expect(app.codex.proxies.at(-1)?.username).toBe('test-second')
    const backupProgress = await owner.call('/api/chatgpt/management/callback', {
      flow: backupStart.flow,
      callbackUrl: expectedCallback + '?code=c3&state=codex-isp',
    })
    expect(backupProgress.phase).toBe('verified')
    await owner.call('/api/chatgpt/management/confirm', { flow: backupStart.flow, confirm: true })
    app.codex.used = 50
    const backupRefresh = await owner.call('/api/chatgpt/management/refresh', { id: profileId })
    expect(backupRefresh.error).toBe('')
    expect(backupRefresh.snapshot.buckets[0].windows[0].remaining).toBe(50)
    expect(app.codex.proxies.at(-1)?.username).toBe('test-second')
  } finally {
    codexServer.close()
  }
})

it('远程 Codex 管理授权跟进同源回环 302 /success 收尾、拒绝 400 并允许重试，且绝不跟进外部或跨端口跳转', async () => {
  const local = client(app.base)
  await local.call('/api/register', { email: 'owner@example.org', password: 'owner-password' })
  const origin = 'https://workspace.test'
  app.config.origin = origin
  app.config.allowRemotePlan = true
  const owner = remoteClient(app.base, origin, { 'X-Forwarded-For': '203.0.113.20' })
  await owner.call('/api/login', { email: 'owner@example.org', password: 'owner-password' })

  const started = await owner.call('/api/chatgpt/start', {})
  await owner.call('/api/chatgpt/callback', {
    flow: started.flow,
    callbackUrl: simulatedCallback(new URL(started.url), 'success').href,
  })
  const profileId = (await owner.call('/api/chatgpt/status', {})).profiles[0].id as string

  // 1. 真实 Codex 行为：错 state 返回 400 且不退出；正确回调返回 302 -> /success，收到 /success 后才发出 completed
  const hits: string[] = []
  let mode: 'redirect-local' | 'redirect-external' | 'terminal-error' = 'redirect-local'
  let trapHits = 0
  const trapServer = createServer((_req, res) => {
    trapHits++
    res.writeHead(200).end('trap')
  })
  trapServer.listen(0, '127.0.0.1')
  await once(trapServer, 'listening')
  const trapAddr = trapServer.address()
  if (!trapAddr || typeof trapAddr === 'string') throw Error('failed to bind trap server')

  const codexServer = createServer((req, res) => {
    const url = req.url ?? ''
    hits.push(url)
    if (url.startsWith('/auth/callback')) {
      const parsed = new URL(url, 'http://127.0.0.1')
      if (mode === 'terminal-error') {
        app.codex.finish(false)
        res.writeHead(400).end('login failed')
        return
      }
      if (parsed.searchParams.get('state') !== 'codex-ok') {
        res.writeHead(400).end('State mismatch')
        return
      }
      if (mode === 'redirect-external') {
        app.codex.finish(true)
        res.writeHead(302, { Location: `http://127.0.0.1:${trapAddr.port}/steal` }).end()
        return
      }
      const addr = codexServer.address()
      const port = addr && typeof addr !== 'string' ? addr.port : 0
      res
        .writeHead(302, {
          Location: `http://localhost:${port}/success?codex_streamlined_login=true`,
        })
        .end()
      return
    }
    if (url.startsWith('/success')) {
      app.codex.finish(true)
      res.writeHead(200).end('ok')
      return
    }
    res.writeHead(404).end('not found')
  })
  codexServer.listen(0, '127.0.0.1')
  await once(codexServer, 'listening')
  const codexAddr = codexServer.address()
  if (!codexAddr || typeof codexAddr === 'string') throw Error('failed to bind codex mock')
  const expectedCallback = `http://127.0.0.1:${codexAddr.port}/auth/callback`
  app.codex.url =
    'https://auth.openai.com/authorize?state=codex-ok&redirect_uri=' +
    encodeURIComponent(expectedCallback)

  try {
    const mgmt = await owner.call('/api/chatgpt/management/start', {
      id: profileId,
      confirm: true,
    })

    // 错 state 返回 400，且流程保持等待允许重试
    await owner.call(
      '/api/chatgpt/management/callback',
      { flow: mgmt.flow, callbackUrl: expectedCallback + '?code=c1&state=wrong' },
      400,
    )
    expect(await owner.call('/api/chatgpt/management/progress', { flow: mgmt.flow })).toMatchObject(
      { phase: 'waiting', unopened: true },
    )

    // 正确回调触发 302 -> http://localhost:<port>/success，服务端自动跟进并完成校验
    const verified = await owner.call('/api/chatgpt/management/callback', {
      flow: mgmt.flow,
      callbackUrl: expectedCallback + '?code=c2&state=codex-ok',
    })
    expect(verified.phase).toBe('verified')
    expect(hits).toEqual([
      '/auth/callback?code=c1&state=wrong',
      '/auth/callback?code=c2&state=codex-ok',
      '/success?codex_streamlined_login=true',
    ])
    await owner.call('/api/chatgpt/management/cancel', { flow: mgmt.flow })

    // 2. 跨端口跳转（SSRF 防护）绝不跟进
    mode = 'redirect-external'
    const externalFlow = await owner.call('/api/chatgpt/management/start', {
      id: profileId,
      confirm: true,
    })
    const externalVerified = await owner.call('/api/chatgpt/management/callback', {
      flow: externalFlow.flow,
      callbackUrl: expectedCallback + '?code=c3&state=codex-ok',
    })
    expect(externalVerified.phase).toBe('verified')
    expect(trapHits).toBe(0)
    await owner.call('/api/chatgpt/management/cancel', { flow: externalFlow.flow })

    // 3. Codex 返回 400 并立即结束登录时，直接进入 failed 态而不是假装可重试
    mode = 'terminal-error'
    const errFlow = await owner.call('/api/chatgpt/management/start', {
      id: profileId,
      confirm: true,
    })
    const failed = await owner.call('/api/chatgpt/management/callback', {
      flow: errFlow.flow,
      callbackUrl: expectedCallback + '?error=access_denied&state=codex-ok',
    })
    expect(failed.phase).toBe('failed')
  } finally {
    codexServer.close()
    trapServer.close()
  }
})

it('支持套餐号池「主号优先」分配与置顶主号，结合单账号暂停与无感切换顺延并兼容旧库迁移', async () => {
  const local = client(app.base)
  await local.call('/api/register', { email: 'owner@example.org', password: 'owner-password' })
  const invite = (await local.state()).invite
  const origin = 'https://workspace.test'
  app.config.origin = origin
  app.config.allowRemotePlan = true
  const owner = remoteClient(app.base, origin, { 'X-Forwarded-For': '203.0.113.21' })
  await owner.call('/api/login', { email: 'owner@example.org', password: 'owner-password' })
  const other = remoteClient(app.base, origin, { 'X-Forwarded-For': '203.0.113.22' })
  await other.call('/api/register', {
    email: 'guest@example.org',
    password: 'guest-password',
    invite,
  })

  async function joinDirect(mode: string) {
    const started = await owner.call('/api/chatgpt/start', {})
    const cb = simulatedCallback(new URL(started.url), mode).href
    await owner.call('/api/chatgpt/callback', { flow: started.flow, callbackUrl: cb })
    const status = await owner.call('/api/chatgpt/status', {})
    const id = String(status.profiles.find((p: { active: boolean }) => p.active).id)
    await owner.call('/api/chatgpt/check', { id, model, confirm: true })
    await owner.call('/api/chatgpt/pool', { id, join: true, confirm: true })
    return id
  }

  const a = await joinDirect('success')
  const b = await joinDirect('second')
  const key = await owner.call('/api/keys/create', {
    name: 'priority-plan-key',
    scope: 'chatgpt',
    confirm: true,
  })
  const callPool = (input: string, headers: Record<string, string> = {}) =>
    rawRequest(app.base, '/v1/responses', {
      method: 'POST',
      headers: {
        Host: 'workspace.test',
        'X-Forwarded-For': '203.0.113.21',
        Authorization: 'Bearer ' + key.value,
        'Content-Type': 'application/json',
        ...headers,
      },
      body: JSON.stringify({ model, input }),
    })

  // 默认按会话轮询，未提供会话标识时仍逐次轮换
  expect((await owner.state()).user.planOrder).toBe('round_robin')
  expect((await callPool('rr-1')).headers['x-routerapi-profile']).toBe(a)
  expect((await callPool('rr-2')).headers['x-routerapi-profile']).toBe(b)

  // 切换为主号优先：连续请求固定命中排第一的账号 a
  await owner.call('/api/chatgpt/pool/order', { order: 'priority' })
  expect((await owner.state()).user.planOrder).toBe('priority')
  for (let i = 0; i < 3; i++) {
    expect((await callPool('prio-a-' + i)).headers['x-routerapi-profile']).toBe(a)
  }

  // 跨用户置顶拒绝；将 b 置顶后重启仍持久化优先调用 b
  await other.call('/api/chatgpt/pool/prioritize', { id: b }, 409)
  await owner.call('/api/chatgpt/pool/prioritize', { id: b })
  await app.restart()
  const statusAfter = await owner.call('/api/chatgpt/status', {})
  expect(statusAfter.poolOrder).toBe('priority')
  expect(statusAfter.profiles.find((p: { id: string }) => p.id === b).pool.rank).toBe(1)
  expect(statusAfter.profiles.find((p: { id: string }) => p.id === a).pool.rank).toBe(2)
  for (let i = 0; i < 3; i++) {
    expect((await callPool('prio-b-' + i)).headers['x-routerapi-profile']).toBe(b)
  }

  // 搭配单账号暂停：主号 b 触发 429 后暂停，后续固定顺延至 a；恢复 b 后重新优先回到 b
  await owner.call('/api/chatgpt/pool/policy', { policy: 'account_pause' })
  const limited = await callPool('limited')
  expect(limited.status).toBe(429)
  expect(limited.headers['x-routerapi-profile']).toBe(b)
  for (let i = 0; i < 2; i++) {
    expect((await callPool('fallback-a-' + i)).headers['x-routerapi-profile']).toBe(a)
  }
  await owner.call('/api/chatgpt/pool', { id: b, join: true, confirm: true })
  expect((await callPool('back-to-b')).headers['x-routerapi-profile']).toBe(b)

  // 搭配无感切换：主号 b 首次 429 且未输出前自动切到 a 完成，后续也留在 a
  await owner.call('/api/chatgpt/pool/policy', { policy: 'failover' })
  app.plan.limitCount = 1
  const failoverRes = await callPool('prio-failover')
  expect(failoverRes.status).toBe(200)
  expect(failoverRes.headers['x-routerapi-profile']).toBe(a)
  expect((await callPool('stay-on-a')).headers['x-routerapi-profile']).toBe(a)

  // 移出号池后禁止置顶
  await owner.call('/api/chatgpt/pool', { id: b, join: false, confirm: true })
  await owner.call('/api/chatgpt/pool/prioritize', { id: b }, 409)

  // 旧库迁移兼容：缺少 planOrder 与 priority 列时重启自动回填默认值
  const db = new DatabaseSync(join(app.dir, 'workspace.db'))
  try {
    db.exec('ALTER TABLE users DROP COLUMN planOrder')
    db.exec('ALTER TABLE chatgpt_pool DROP COLUMN priority')
  } finally {
    db.close()
  }
  await app.restart()
  expect((await owner.state()).user.planOrder).toBe('round_robin')
  expect((await owner.call('/api/chatgpt/status', {})).poolOrder).toBe('round_robin')
})

it('支持 Magpie 风格智能调度（Smart/Pace/LeastUsed）、会话亲和、旧库 CHECK 迁移与快照接口限流', async () => {
  const local = client(app.base)
  await local.call('/api/register', { email: 'owner@example.org', password: 'owner-password' })
  const origin = 'https://workspace.test'
  app.config.origin = origin
  app.config.allowRemotePlan = true
  const owner = remoteClient(app.base, origin, { 'X-Forwarded-For': '203.0.113.31' })
  await owner.call('/api/login', { email: 'owner@example.org', password: 'owner-password' })

  async function joinWithQuota(
    mode: string,
    email: string,
    used: number,
    secondaryUsed: number,
    secondaryResetsInHours: number,
  ) {
    const started = await owner.call('/api/chatgpt/start', {})
    const cb = simulatedCallback(new URL(started.url), mode).href
    await owner.call('/api/chatgpt/callback', { flow: started.flow, callbackUrl: cb })
    const status = await owner.call('/api/chatgpt/status', {})
    const id = String(status.profiles.find((p: { active: boolean }) => p.active).id)
    await owner.call('/api/chatgpt/check', { id, model, confirm: true })
    await owner.call('/api/chatgpt/pool', { id, join: true, confirm: true })

    app.codex.email = email
    app.codex.used = used
    app.codex.secondaryUsed = secondaryUsed
    app.codex.secondaryResetsAt = Math.ceil(Date.now() / 1000) + secondaryResetsInHours * 3600
    app.codex.url =
      'https://auth.openai.com/authorize?state=codex-ok&redirect_uri=' +
      encodeURIComponent('http://127.0.0.1:44556/auth/callback')
    const mgmt = await owner.call('/api/chatgpt/management/start', { id, confirm: true })
    app.codex.finish(true)
    await vi.waitFor(async () => {
      const p = await owner.call('/api/chatgpt/management/progress', { flow: mgmt.flow })
      expect(p.phase).toBe('verified')
    })
    await owner.call('/api/chatgpt/management/confirm', { flow: mgmt.flow, confirm: true })
    return id
  }

  // a：周剩 3%，1h 后重置（Smart 最优先，Pace 仅 3%/h）
  const a = await joinWithQuota('success', 'person@example.org', 20, 97, 1)
  // b：周剩 90%，2h 后重置（Pace 高达 45%/h，LeastUsed 已用仅 20% 与 10% 最充裕）
  const b = await joinWithQuota('second', 'second@example.org', 10, 10, 2)

  const key = await owner.call('/api/keys/create', {
    name: 'magpie-plan-key',
    scope: 'chatgpt',
    confirm: true,
  })
  const callPool = (input: string, promptCacheKey?: string) =>
    rawRequest(app.base, '/v1/responses', {
      method: 'POST',
      headers: {
        Host: 'workspace.test',
        'X-Forwarded-For': '203.0.113.31',
        Authorization: 'Bearer ' + key.value,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        input,
        ...(promptCacheKey ? { prompt_cache_key: promptCacheKey } : {}),
      }),
    })

  // 1. Smart：最快重置优先 -> 选 a（1h < 2h）
  await owner.call('/api/chatgpt/pool/order', { order: 'smart' })
  expect((await callPool('smart-1')).headers['x-routerapi-profile']).toBe(a)

  // 2. Pace：每小时剩余周额度最大优先 -> 选 b（45%/h > 3%/h），并记录会话亲和
  await owner.call('/api/chatgpt/pool/order', { order: 'pace' })
  expect((await callPool('pace-1', 'thread-sticky-1')).headers['x-routerapi-profile']).toBe(b)

  // 3. LeastUsed：余量最充裕 -> 选 b（10% < 97%）
  await owner.call('/api/chatgpt/pool/order', { order: 'least_used' })
  expect((await callPool('least-1')).headers['x-routerapi-profile']).toBe(b)

  // 4. 会话亲和：切换回 Smart（无亲和时选 a），带新会话选 a，而带 thread-sticky-2 先建立在 b 后再切 Smart 应被重置
  await owner.call('/api/chatgpt/pool/order', { order: 'priority' })
  await owner.call('/api/chatgpt/pool/prioritize', { id: b })
  expect((await callPool('stick-init', 'thread-stick')).headers['x-routerapi-profile']).toBe(b)
  // 同一策略下即使另一个账号优先度变化前仍粘住 b；手动置顶 a 后（NoteReordered）立即打破旧亲和切到 a
  expect((await callPool('stick-keep', 'thread-stick')).headers['x-routerapi-profile']).toBe(b)
  await owner.call('/api/chatgpt/pool/prioritize', { id: a })
  expect((await callPool('stick-reordered', 'thread-stick')).headers['x-routerapi-profile']).toBe(a)

  // 5. 重启持久化 + 旧库窄 CHECK 约束自动升级
  await owner.call('/api/chatgpt/pool/order', { order: 'pace' })
  await app.restart()
  expect((await owner.state()).user.planOrder).toBe('pace')

  // 模拟旧版仅允许 round_robin/priority 的 CHECK 约束，验证重启升级后可保存 smart 并保持外键完整
  const db = new DatabaseSync(join(app.dir, 'workspace.db'))
  try {
    db.exec('PRAGMA foreign_keys=OFF')
    db.exec(`
      CREATE TABLE users_legacy (
        id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,password TEXT NOT NULL,admin INTEGER NOT NULL,
        invite TEXT UNIQUE NOT NULL,inviter TEXT REFERENCES users(id), joined INTEGER NOT NULL,activated INTEGER NOT NULL DEFAULT 0,
        totp TEXT,counter INTEGER NOT NULL DEFAULT -1,
        planPolicy TEXT NOT NULL DEFAULT 'pool_pause' CHECK(planPolicy IN ('pool_pause','account_pause','failover')),
        planOrder TEXT NOT NULL DEFAULT 'round_robin' CHECK(planOrder IN ('round_robin','priority'))
      );
      INSERT INTO users_legacy SELECT id,email,password,admin,invite,inviter,joined,activated,totp,counter,planPolicy,'priority' FROM users;
      DROP TABLE users;
      ALTER TABLE users_legacy RENAME TO users;
    `)
    db.exec('PRAGMA foreign_keys=ON')
  } finally {
    db.close()
  }
  await app.restart()
  expect((await owner.state()).user.planOrder).toBe('priority')
  await owner.call('/api/chatgpt/pool/order', { order: 'smart' })
  expect((await owner.state()).user.planOrder).toBe('smart')

  // 6. snapshots 接口限流（90 次/分钟内放行，超出返回 429）
  for (let i = 0; i < 90; i++) {
    await owner.call('/api/chatgpt/management/snapshots', {})
  }
  await owner.call('/api/chatgpt/management/snapshots', {}, 429)
})
