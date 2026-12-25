import { once } from 'node:events'
import { createServer as createTcp, connect, type Server, type Socket } from 'node:net'
import { afterEach, expect, test } from 'vitest'
import { allowedCodexTarget, startSocksBridge, type SocksBridge } from '../../server/chatgpt/bridge'
import type { Connection } from '../../server/transport'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  while (cleanups.length) {
    await cleanups
      .pop()?.()
      .catch(() => {})
  }
})

async function listenTcp(server: Server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('TCP 监听失败')
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
      }),
  )
  return address.port
}

function rawConnect(port: number, requestText: string) {
  return new Promise<{ head: string; body: string; socket: Socket }>((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port })
    socket.on('error', reject)
    socket.on('connect', () => socket.write(requestText))
    let buf = Buffer.alloc(0)
    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk])
      const idx = buf.indexOf('\r\n\r\n')
      if (idx === -1) return
      socket.off('data', onData)
      resolve({
        head: buf.subarray(0, idx).toString('utf8'),
        body: buf.subarray(idx + 4).toString('utf8'),
        socket,
      })
    }
    socket.on('data', onData)
  })
}

test('仅允许 OpenAI 官方域名的 443 端口，拒绝纯 IP、非 443 端口和外部域名', () => {
  for (const host of ['auth.openai.com', 'api.openai.com', 'chatgpt.com', 'ab.chatgpt.com']) {
    expect(allowedCodexTarget(host, 443)).toBe(true)
    expect(allowedCodexTarget(host, 80)).toBe(false)
  }
  for (const bad of [
    '127.0.0.1',
    '1.1.1.1',
    'localhost',
    'openai.com.evil.test',
    'chatgpt.com.evil.test',
    'evil.test',
    'not valid',
  ]) {
    expect(allowedCodexTarget(bad, 443)).toBe(false)
  }
})

test('本机 HTTP CONNECT 桥接强制一次性随机认证、白名单和 SOCKS5H 隧道转发，不暴露真实代理凭据', async () => {
  const seenTargets: string[] = []
  const echo = createTcp((socket) => {
    socket.on('data', (chunk) => socket.write(Buffer.concat([Buffer.from('echo:'), chunk])))
  })
  const echoPort = await listenTcp(echo)

  // 模拟带 RFC 1929 用户名密码认证和 ATYP=0x03 远端 DNS 解析的 SOCKS5H 服务
  const socks = createTcp((socket) => {
    socket.on('error', () => socket.destroy())
    socket.once('data', (hello) => {
      if (hello[0] !== 5 || !hello.subarray(2).includes(2)) return socket.destroy()
      socket.write(Buffer.from([5, 2]))
      socket.once('data', (auth) => {
        const ulen = auth[1]
        const user = auth.subarray(2, 2 + ulen).toString('utf8')
        const plen = auth[2 + ulen]
        const pass = auth.subarray(3 + ulen, 3 + ulen + plen).toString('utf8')
        if (user !== 'isp-secret-user' || pass !== 'isp-secret-pass') {
          socket.end(Buffer.from([1, 1]))
          return
        }
        socket.write(Buffer.from([1, 0]))
        socket.once('data', (req) => {
          if (req[0] !== 5 || req[1] !== 1 || req[3] !== 3) return socket.destroy()
          const hostLen = req[4]
          const host = req.subarray(5, 5 + hostLen).toString('ascii')
          const port = req.readUInt16BE(5 + hostLen)
          seenTargets.push(`${host}:${port}`)
          const upstream = connect({ host: '127.0.0.1', port: echoPort }, () => {
            socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]))
            socket.pipe(upstream).pipe(socket)
          })
          upstream.on('error', () => socket.destroy())
          socket.on('close', () => upstream.destroy())
        })
      })
    })
  })
  const socksPort = await listenTcp(socks)

  const line: Connection = {
    host: '127.0.0.1',
    address: '127.0.0.1',
    port: socksPort,
    username: 'isp-secret-user',
    password: 'isp-secret-pass',
  }

  // 未列入 trustedProxies 的内网代理地址拒绝启动
  await expect(startSocksBridge({ trustedProxies: [] }, line)).rejects.toMatchObject({
    status: 403,
  })

  const bridge: SocksBridge = await startSocksBridge(
    { trustedProxies: ['127.0.0.1:' + socksPort] },
    line,
  )
  cleanups.push(() => bridge.close())

  // 桥接 URL 不包含真实 SOCKS5 账号密码
  expect(bridge.url).not.toContain('isp-secret-user')
  expect(bridge.url).not.toContain('isp-secret-pass')
  const parsed = new URL(bridge.url)
  const port = Number(parsed.port)
  const authHeader =
    'Basic ' + Buffer.from(`${parsed.username}:${parsed.password}`, 'utf8').toString('base64')

  // 普通 HTTP 请求（非 CONNECT）拒绝 405
  const plain = await fetch(`http://127.0.0.1:${port}/`, { method: 'GET' })
  expect(plain.status).toBe(405)

  // 无认证或错误认证的 CONNECT 返回 407
  const noAuth = await rawConnect(
    port,
    'CONNECT auth.openai.com:443 HTTP/1.1\r\nHost: auth.openai.com:443\r\n\r\n',
  )
  expect(noAuth.head).toContain('407')
  noAuth.socket.destroy()

  const wrongAuth = await rawConnect(
    port,
    'CONNECT auth.openai.com:443 HTTP/1.1\r\nHost: auth.openai.com:443\r\nProxy-Authorization: Basic d3Jvbmc=\r\n\r\n',
  )
  expect(wrongAuth.head).toContain('407')
  wrongAuth.socket.destroy()

  // 非白名单域名返回 403 且记入 blocked
  const denied = await rawConnect(
    port,
    `CONNECT evil.test:443 HTTP/1.1\r\nHost: evil.test:443\r\nProxy-Authorization: ${authHeader}\r\n\r\n`,
  )
  expect(denied.head).toContain('403')
  expect(bridge.blocked).toContain('evil.test')
  expect(bridge.hits).toBe(0)
  denied.socket.destroy()

  // 合法认证 + 白名单域名通过 SOCKS5H 建立双向隧道
  const ok = await rawConnect(
    port,
    `CONNECT auth.openai.com:443 HTTP/1.1\r\nHost: auth.openai.com:443\r\nProxy-Authorization: ${authHeader}\r\n\r\n`,
  )
  expect(ok.head).toContain('200 Connection Established')
  ok.socket.write('ping-via-socks5h')
  const [reply] = (await once(ok.socket, 'data')) as [Buffer]
  expect(reply.toString('utf8')).toBe('echo:ping-via-socks5h')
  ok.socket.destroy()

  expect(bridge.hits).toBe(1)
  expect(seenTargets).toEqual(['auth.openai.com:443'])
})
