import type { SpawnOptions } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createHttp } from 'node:http'
import { createServer as createTcp, connect } from 'node:net'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { router } from '../../server/app.ts'
import { settings } from '../../server/config.ts'
import { startSocksBridge } from '../../server/chatgpt/bridge.ts'
import { createEgressRuntime } from '../../server/proxy/runtime.ts'
import { allStoredLines, storedLine, type LineRow } from '../../server/repository.ts'
import { Store } from '../../server/store.ts'
import { fixture } from './fixture.ts'
import { client } from './client.ts'

// Windows 不解析 shebang。仅给本测试生成的脚本补上 Node 解释器，保留真实的子进程和启动选项。
const coreScripts = vi.hoisted(() => new Set<string>())
vi.mock('node:child_process', async (importOriginal) => {
  const child = await importOriginal<typeof import('node:child_process')>()
  if (process.platform !== 'win32') return child
  return {
    ...child,
    spawn(bin: string, args: string[], options: SpawnOptions) {
      if (coreScripts.has(bin)) return child.spawn(process.execPath, [bin, ...args], options)
      return child.spawn(bin, args, options)
    },
  }
})

function writeCoreScript(dir: string, code: string) {
  const script = join(dir, 'fake-sing-box.mjs')
  writeFileSync(script, `#!${process.execPath}\n${code}`, { mode: 0o700 })
  coreScripts.add(script)
  return script
}

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  while (cleanups.length) {
    await cleanups
      .pop()?.()
      .catch(() => {})
  }
  coreScripts.clear()
})

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'routerapi-proxy-'))
  cleanups.push(async () => rmSync(dir, { recursive: true, force: true }))
  return dir
}

// 启动一个本地测试 HTTP 服务器包装 RouterAPI router 实例。
async function serveRouter(app: ReturnType<typeof router>) {
  const server = createHttp((req, res) => {
    void app.handle(req, res, () => res.writeHead(404).end())
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw Error('测试服务监听失败')
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
      }),
  )
  return `http://127.0.0.1:${addr.port}`
}

// 启动一个要求 RFC 1929 认证的本地 SOCKS5H 代理，并转发到指定端口。
async function startMockSocks(targetPort: number, username: string, password: string) {
  const server = createTcp((socket) => {
    socket.on('error', () => socket.destroy())
    socket.once('data', (hello) => {
      if (hello[0] !== 5 || !hello.subarray(2).includes(2)) return socket.destroy()
      socket.write(Buffer.from([5, 2]))
      socket.once('data', (auth) => {
        const ulen = auth[1]
        const u = auth.subarray(2, 2 + ulen).toString('utf8')
        const plen = auth[2 + ulen]
        const p = auth.subarray(3 + ulen, 3 + ulen + plen).toString('utf8')
        if (u !== username || p !== password) {
          socket.end(Buffer.from([1, 1]))
          return
        }
        socket.write(Buffer.from([1, 0]))
        socket.once('data', (req) => {
          if (req[0] !== 5 || req[1] !== 1 || req[3] !== 3) return socket.destroy()
          const upstream = connect({ host: '127.0.0.1', port: targetPort }, () => {
            socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]))
            socket.pipe(upstream).pipe(socket)
          })
          upstream.on('error', () => socket.destroy())
          socket.on('close', () => upstream.destroy())
        })
      })
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw Error('监听失败')
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
      }),
  )
  return { port: addr.port }
}

// 模拟 sing-box：从 stdin 读取 JSON、断言无 direct/block outbound、并把受鉴权 SOCKS5H 流量转发给上游模拟 SOCKS5H。
function createFakeSingBoxScript(dir: string, upstreamSocksPort: number, logFile: string) {
  const code = `
import { appendFileSync } from 'node:fs'
import { createServer, connect } from 'node:net'
let raw = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (c) => { raw += c })
process.stdin.on('end', () => {
  const cfg = JSON.parse(raw)
  const inbound = cfg.inbounds[0]
  const out = cfg.outbounds[0]
  const hasDirect = cfg.outbounds.some((o) => o.type === 'direct' || o.type === 'block')
  appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({
    port: inbound.listen_port,
    protocol: out.type,
    server: out.server,
    hasDirect,
    final: cfg.route.final,
  }) + '\\n')
  if (hasDirect) process.exit(2)
  const user = inbound.users[0]
  const server = createServer((socket) => {
    socket.on('error', () => socket.destroy())
    socket.once('data', (hello) => {
      if (hello[0] !== 5 || !hello.subarray(2).includes(2)) return socket.destroy()
      socket.write(Buffer.from([5, 2]))
      socket.once('data', (auth) => {
        const ulen = auth[1]
        const u = auth.subarray(2, 2 + ulen).toString('utf8')
        const plen = auth[2 + ulen]
        const p = auth.subarray(3 + ulen, 3 + ulen + plen).toString('utf8')
        if (u !== user.username || p !== user.password) return socket.end(Buffer.from([1, 1]))
        socket.write(Buffer.from([1, 0]))
        socket.once('data', (req) => {
          if (req[0] !== 5 || req[1] !== 1 || req[3] !== 3) return socket.destroy()
          // 通过 fixture 的带认证 SOCKS5H（test-user:test-proxy）转发到测试 TLS 上游。
          const upstream = connect({ host: '127.0.0.1', port: ${upstreamSocksPort} }, () => {
            upstream.write(Buffer.from([5, 1, 2]))
            upstream.once('data', () => {
              const uBytes = Buffer.from('test-user')
              const pBytes = Buffer.from('test-proxy')
              upstream.write(Buffer.concat([Buffer.from([1, uBytes.length]), uBytes, Buffer.from([pBytes.length]), pBytes]))
              upstream.once('data', () => {
                upstream.write(req)
                upstream.once('data', (reply) => {
                  if (reply[1] !== 0) return socket.destroy()
                  socket.write(reply)
                  socket.pipe(upstream).pipe(socket)
                })
              })
            })
          })
          upstream.on('error', () => socket.destroy())
          socket.on('close', () => upstream.destroy())
        })
      })
    })
  })
  server.listen(inbound.listen_port, '127.0.0.1')
  process.on('SIGTERM', () => server.close(() => process.exit(0)))
})
`
  return writeCoreScript(dir, code)
}

test('模式 2（local-core）：stdin 注入、禁止 direct、导出/保存/重启兼容/删除全流程', async () => {
  const f = await fixture()
  cleanups.push(() => f.close())
  const dir = tempDir()
  const logFile = join(dir, 'starts.jsonl')
  const fakeBin = createFakeSingBoxScript(dir, f.proxyPort, logFile)
  const dataDir = join(dir, 'data')

  const config = {
    ...f.config,
    directory: dataDir,
    proxyCore: {
      defaultBackend: 'local' as const,
      allowInsecure: false,
      local: { type: 'sing-box' as const, bin: fakeBin, idleMs: 60000, maxProcesses: 16 },
    },
  }
  const app = router(config)
  cleanups.push(() => app.close())
  const base = await serveRouter(app)
  const api = client(base)

  await api.call('/api/register', { email: 'owner@example.org', password: 'password-1234' })
  const check = await api.call('/api/lines/check', {
    protocol: 'hysteria2',
    backend: 'local',
    host: '127.0.0.1',
    port: f.proxyPort,
    password: 'hy2-test-password',
    tls: { sni: 'node.example.test' },
  })
  expect(check.exitIp).toBe('203.0.113.37')

  const created = await api.call('/api/lines/create', {
    ticket: check.ticket,
    name: 'HY2-本地核心',
    note: '测试线路',
  })

  // 会话白名单只包含非敏感摘要，不含密码
  const sessionRes = await api.call('/api/session')
  const savedLine = sessionRes.workspace.lines[0]
  expect(savedLine.protocol).toBe('hysteria2')
  expect(savedLine.backend).toBe('local')
  expect(JSON.stringify(savedLine)).not.toContain('hy2-test-password')
  expect(sessionRes.proxy.localCore).toBe('sing-box')

  // 验证 fake sing-box 收到配置时不含 direct/block 且锁定了 IPv4
  const starts = readFileSync(logFile, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
  expect(starts.length).toBeGreaterThanOrEqual(1)
  expect(starts[0].protocol).toBe('hysteria2')
  expect(starts[0].server).toBe('127.0.0.1')
  expect(starts[0].hasDirect).toBe(false)
  expect(starts[0].final).toBe('proxy-out')

  // 重新检测走常驻进程池，然后删除线路触发回收
  await api.call('/api/lines/recheck', { id: created.id })
  await api.call('/api/lines/delete', { id: created.id })
  await app.close()

  // 重启后数据库 schema 与旧记录完全兼容
  const db = new Store(config)
  expect(allStoredLines(db)).toEqual([])
  db.close()
})

test('模式 3B（external sidecar 与共享配置热重载）及 Codex 桥接复用', async () => {
  const dir = tempDir()
  const echo = createTcp((s) => s.on('data', (c) => s.write(c)))
  echo.listen(0, '127.0.0.1')
  await once(echo, 'listening')
  const echoAddr = echo.address()
  if (!echoAddr || typeof echoAddr === 'string') throw Error('echo 监听失败')
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        echo.close(() => resolve())
      }),
  )

  const mockSocks = await startMockSocks(echoAddr.port, 'ext-u', 'ext-p')
  const sidecarCalls: string[] = []
  const token = 'external-sidecar-token-123456'

  const sidecar = createHttp((req, res) => {
    if (req.headers.authorization !== 'Bearer ' + token) {
      res.writeHead(401).end()
      return
    }
    sidecarCalls.push(`${req.method} ${req.url}`)
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify({
        host: '127.0.0.1',
        address: '127.0.0.1',
        port: mockSocks.port,
        username: 'ext-u',
        password: 'ext-p',
      }),
    )
  })
  sidecar.listen(0, '127.0.0.1')
  await once(sidecar, 'listening')
  const scAddr = sidecar.address()
  if (!scAddr || typeof scAddr === 'string') throw Error('sidecar 监听失败')
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        sidecar.close(() => resolve())
      }),
  )

  // 1) Sidecar 模式端到端校验（含 Codex 桥接复用 managed lease）
  const sidecarConfig = settings({
    ROUTER_DATA_DIR: join(dir, 'sidecar-data'),
    ROUTER_TRUSTED_PROXIES: '203.0.113.20:443',
    ROUTER_PROXY_CORE_MODE: 'external',
    ROUTER_PROXY_EXTERNAL_URL: `http://127.0.0.1:${scAddr.port}`,
    ROUTER_PROXY_EXTERNAL_TOKEN: token,
    ROUTER_PROXY_EXTERNAL_ENGINE: 'mihomo',
  })
  const runtime = createEgressRuntime(sidecarConfig)
  const vlessSpec = {
    protocol: 'vless' as const,
    backend: 'external' as const,
    host: 'node.example.test',
    address: '203.0.113.20',
    port: 443,
    uuid: '11111111-2222-3333-4444-555555555555',
    encryption: 'none',
    security: 'tls' as const,
    transport: 'xhttp' as const,
    path: '/xhttp',
    tls: { sni: 'cdn.example.test' },
  }
  const lease = await runtime.acquire({
    id: 'a'.repeat(32),
    owner: 'b'.repeat(32),
    protocol: 'vless',
    backend: 'external',
    spec: vlessSpec,
  })
  expect(lease.managed).toBe(true)
  expect(lease.backend).toBe('external')

  // 将 managed lease 直接交给 startSocksBridge（不要求 external 端口额外写入 trustedProxies）
  const bridge = await startSocksBridge({ trustedProxies: [] }, lease)
  expect(bridge.url).not.toContain('ext-p')
  await bridge.close()
  await runtime.invalidate('a'.repeat(32))
  expect(sidecarCalls.some((c) => c.startsWith('PUT /v1/lines/'))).toBe(true)
  expect(sidecarCalls.some((c) => c.startsWith('DELETE /v1/lines/'))).toBe(true)
  await runtime.close()

  // 2) 共享配置模式原子写入 auth_user + 热重载端点
  let reloaded = false
  const reloadServer = createHttp((req, res) => {
    if (req.method === 'POST' && req.url === '/reload') reloaded = true
    res.writeHead(204).end()
  })
  reloadServer.listen(0, '127.0.0.1')
  await once(reloadServer, 'listening')
  const rlAddr = reloadServer.address()
  if (!rlAddr || typeof rlAddr === 'string') throw Error('reload 监听失败')
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        reloadServer.close(() => resolve())
      }),
  )
  const sharedPath = join(dir, 'shared-sing-box.json')
  const sharedCfg = settings({
    ROUTER_DATA_DIR: join(dir, 'shared-data'),
    ROUTER_TRUSTED_PROXIES: '203.0.113.30:443',
    ROUTER_PROXY_CORE_MODE: 'external',
    ROUTER_PROXY_EXTERNAL_CONFIG_PATH: sharedPath,
    ROUTER_PROXY_EXTERNAL_ENGINE: 'sing-box',
    ROUTER_PROXY_EXTERNAL_SOCKS_HOST: '127.0.0.1',
    ROUTER_PROXY_EXTERNAL_SOCKS_PORT: String(mockSocks.port),
    ROUTER_PROXY_EXTERNAL_RELOAD_URL: `http://127.0.0.1:${rlAddr.port}/reload`,
  })
  const sharedRuntime = createEgressRuntime(sharedCfg)
  const anytlsSpec = {
    protocol: 'anytls' as const,
    backend: 'external' as const,
    host: 'node.example.test',
    address: '203.0.113.30',
    port: 443,
    password: 'any-secret-password',
    tls: { sni: 'node.example.test' },
  }
  const sharedLease = await sharedRuntime.acquire({
    id: 'c'.repeat(32),
    owner: 'd'.repeat(32),
    protocol: 'anytls',
    backend: 'external',
    spec: anytlsSpec,
  })
  expect(reloaded).toBe(true)
  const written = JSON.parse(readFileSync(sharedPath, 'utf8'))
  expect(written.inbounds[0].users).toEqual([
    { username: sharedLease.connection.username, password: sharedLease.connection.password },
  ])
  expect(written.outbounds[0].type).toBe('anytls')
  expect(written.route.rules.at(-1)).toEqual({ inbound: ['socks-in'], action: 'reject' })
  await sharedRuntime.invalidate('c'.repeat(32))
  const afterDelete = JSON.parse(readFileSync(sharedPath, 'utf8'))
  expect(afterDelete.outbounds).toEqual([])
  await sharedRuntime.close()

  // 3) 共享配置热重载失败时，内存与磁盘配置均应回滚（覆盖新建与更新两种场景）
  let failReload = true
  const flakyReload = createHttp((_req, res) => {
    res.writeHead(failReload ? 500 : 204).end()
  })
  flakyReload.listen(0, '127.0.0.1')
  await once(flakyReload, 'listening')
  const frAddr = flakyReload.address()
  if (!frAddr || typeof frAddr === 'string') throw Error('flaky reload 监听失败')
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        flakyReload.close(() => resolve())
      }),
  )
  const rollbackPath = join(dir, 'rollback-shared.json')
  const rollbackCfg = settings({
    ROUTER_DATA_DIR: join(dir, 'rollback-data'),
    ROUTER_TRUSTED_PROXIES: '203.0.113.30:443',
    ROUTER_PROXY_CORE_MODE: 'external',
    ROUTER_PROXY_EXTERNAL_CONFIG_PATH: rollbackPath,
    ROUTER_PROXY_EXTERNAL_ENGINE: 'sing-box',
    ROUTER_PROXY_EXTERNAL_SOCKS_HOST: '127.0.0.1',
    ROUTER_PROXY_EXTERNAL_SOCKS_PORT: String(mockSocks.port),
    ROUTER_PROXY_EXTERNAL_RELOAD_URL: `http://127.0.0.1:${frAddr.port}/reload`,
  })
  const rollbackRuntime = createEgressRuntime(rollbackCfg)
  await expect(
    rollbackRuntime.acquire({
      id: '1'.repeat(32),
      owner: 'd'.repeat(32),
      protocol: 'anytls',
      backend: 'external',
      spec: anytlsSpec,
    }),
  ).rejects.toThrow(/回滚/)
  expect(existsSync(rollbackPath)).toBe(false)

  failReload = false
  await rollbackRuntime.acquire({
    id: '1'.repeat(32),
    owner: 'd'.repeat(32),
    protocol: 'anytls',
    backend: 'external',
    spec: anytlsSpec,
  })
  const goodDisk = readFileSync(rollbackPath, 'utf8')
  failReload = true
  await expect(
    rollbackRuntime.acquire({
      id: '2'.repeat(32),
      owner: 'd'.repeat(32),
      protocol: 'anytls',
      backend: 'external',
      spec: { ...anytlsSpec, password: 'bad-update-password' },
    }),
  ).rejects.toThrow(/回滚/)
  expect(readFileSync(rollbackPath, 'utf8')).toBe(goodDisk)
  await rollbackRuntime.close()
})

test('老数据库无 protocol/backend/summary 列数据迁移兼容性', async () => {
  const dir = tempDir()
  const cfg = settings({
    ROUTER_DATA_DIR: dir,
    ROUTER_TRUSTED_PROXIES: '127.0.0.1:1080',
  })
  const db = new Store(cfg)
  const userId = 'e'.repeat(32)
  const lineId = 'f'.repeat(32)
  db.run(
    'INSERT INTO users(id,email,password,admin,invite,joined) VALUES(?,?,?,?,?,?)',
    userId,
    'legacy@example.org',
    'salt.hash',
    1,
    'inv',
    Date.now(),
  )
  // 模拟老版本仅含 host/port/username/password/address 的 sealed JSON
  db.run(
    'INSERT INTO lines(id,owner,name,host,port,note,sealed,exitIp,checkedAt,latency,healthy,priority) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
    lineId,
    userId,
    'Legacy-SOCKS5',
    '127.0.0.1',
    1080,
    '',
    db.seal(
      'line:' + userId + ':' + lineId,
      JSON.stringify({
        host: '127.0.0.1',
        port: 1080,
        username: '',
        password: '',
        address: '127.0.0.1',
      }),
    ),
    '203.0.113.1',
    Date.now(),
    10,
    1,
    1,
  )
  const row = db.one<LineRow>('SELECT * FROM lines WHERE id=?', lineId)!
  const loaded = storedLine(db, row)
  expect(loaded.protocol).toBe('socks5')
  expect(loaded.backend).toBe('auto')
  expect(loaded.spec).toEqual({
    protocol: 'socks5',
    host: '127.0.0.1',
    port: 1080,
    username: '',
    password: '',
    address: '127.0.0.1',
  })
  db.close()
})

test('回归修复：双租约删除不泄漏进程、env 白名单不继承密钥、syncExternal 仅同步 external 线路', async () => {
  const dir = tempDir()
  const sharedPath = join(dir, 'filtered-shared.json')
  const reloadCalls: number[] = []
  const reloadServer = createHttp((_req, res) => {
    reloadCalls.push(1)
    res.writeHead(204).end()
  })
  reloadServer.listen(0, '127.0.0.1')
  await once(reloadServer, 'listening')
  const rlAddr = reloadServer.address()
  if (!rlAddr || typeof rlAddr === 'string') throw Error('reload 监听失败')
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        reloadServer.close(() => resolve())
      }),
  )

  const envDump = join(dir, 'child-env.json')
  const pidDump = join(dir, 'child-pid.txt')
  const fakeBin = writeCoreScript(
    dir,
    `
import { writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
let raw = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (c) => { raw += c })
process.stdin.on('end', () => {
  const cfg = JSON.parse(raw)
  const inbound = cfg.inbounds[0]
  const user = inbound.users[0]
  writeFileSync(${JSON.stringify(envDump)}, JSON.stringify(process.env))
  writeFileSync(${JSON.stringify(pidDump)}, String(process.pid))
  const server = createServer((socket) => {
    socket.on('error', () => socket.destroy())
    socket.once('data', () => {
      socket.write(Buffer.from([5, 2]))
      socket.once('data', (auth) => {
        const ulen = auth[1]
        const u = auth.subarray(2, 2 + ulen).toString('utf8')
        const plen = auth[2 + ulen]
        const p = auth.subarray(3 + ulen, 3 + ulen + plen).toString('utf8')
        socket.write(Buffer.from([1, u === user.username && p === user.password ? 0 : 1]))
      })
    })
  })
  server.listen(inbound.listen_port, '127.0.0.1')
  process.on('SIGTERM', () => server.close(() => process.exit(0)))
})
`,
  )

  const prevSecret = process.env.ROUTER_MASTER_KEY
  process.env.ROUTER_MASTER_KEY = 'SHOULD-NOT-LEAK-TO-CORE-PROCESS'
  try {
    const cfg = settings({
      ROUTER_DATA_DIR: join(dir, 'data'),
      ROUTER_TRUSTED_PROXIES: '203.0.113.10:443,203.0.113.20:443',
      ROUTER_PROXY_CORE_MODE: 'auto',
      ROUTER_PROXY_CORE_TYPE: 'sing-box',
      ROUTER_PROXY_CORE_BIN: fakeBin,
      ROUTER_PROXY_EXTERNAL_CONFIG_PATH: sharedPath,
      ROUTER_PROXY_EXTERNAL_ENGINE: 'sing-box',
      ROUTER_PROXY_EXTERNAL_SOCKS_HOST: '127.0.0.1',
      ROUTER_PROXY_EXTERNAL_SOCKS_PORT: '10899',
      ROUTER_PROXY_EXTERNAL_RELOAD_URL: `http://127.0.0.1:${rlAddr.port}/reload`,
    })
    const rt = createEgressRuntime(cfg)
    cleanups.push(() => rt.close())
    const hyLocal = {
      protocol: 'hysteria2' as const,
      backend: 'local' as const,
      host: 'local.example.test',
      address: '203.0.113.10',
      port: 443,
      password: 'LOCAL-ONLY-SECRET-PASSWORD',
      tls: { sni: 'local.example.test' },
    }
    const hyExt = {
      protocol: 'hysteria2' as const,
      backend: 'external' as const,
      host: 'ext.example.test',
      address: '203.0.113.20',
      port: 443,
      password: 'EXTERNAL-SECRET-PASSWORD',
      tls: { sni: 'ext.example.test' },
    }

    // 1) syncExternal 绝不能把 local 线路的密码写进外置配置文件
    await rt.syncExternal?.([
      { id: '1'.repeat(32), owner: 'u', protocol: 'hysteria2', backend: 'local', spec: hyLocal },
      { id: '2'.repeat(32), owner: 'u', protocol: 'hysteria2', backend: 'external', spec: hyExt },
    ])
    const sharedText = readFileSync(sharedPath, 'utf8')
    expect(sharedText).not.toContain('LOCAL-ONLY-SECRET-PASSWORD')
    expect(sharedText).toContain('EXTERNAL-SECRET-PASSWORD')
    expect(reloadCalls.length).toBeGreaterThanOrEqual(1)

    // 2) 子进程不得继承 ROUTER_MASTER_KEY；双租约释放后进程必须真正退出
    const l1 = await rt.acquire({
      id: '1'.repeat(32),
      owner: 'u',
      protocol: 'hysteria2',
      backend: 'local',
      spec: hyLocal,
    })
    const l2 = await rt.acquire({
      id: '1'.repeat(32),
      owner: 'u',
      protocol: 'hysteria2',
      backend: 'local',
      spec: hyLocal,
    })
    const childEnv = JSON.parse(readFileSync(envDump, 'utf8')) as Record<string, string>
    expect(childEnv.ROUTER_MASTER_KEY).toBeUndefined()
    const childPid = Number(readFileSync(pidDump, 'utf8').trim())

    await rt.invalidate('1'.repeat(32))
    l1.release()
    l2.release()
    // 等待 SIGTERM 退出
    let exited = false
    for (let i = 0; i < 40; i++) {
      try {
        process.kill(childPid, 0)
        await new Promise((r) => setTimeout(r, 50))
      } catch {
        exited = true
        break
      }
    }
    expect(exited).toBe(true)
  } finally {
    if (prevSecret === undefined) delete process.env.ROUTER_MASTER_KEY
    else process.env.ROUTER_MASTER_KEY = prevSecret
  }
})
