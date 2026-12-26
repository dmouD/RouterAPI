import { timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { connect, isIP, type Socket } from 'node:net'
import { Problem, requireThat, type Config } from '../config.ts'
import { random } from '../store.ts'
import { isAllowedProxy, type Connection, type ProxyTarget } from '../transport.ts'
import { isEgressLease, isManagedLease } from '../proxy/types.ts'

const hostnamePattern = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/

export function allowedCodexTarget(rawHost: string, port: number) {
  if (port !== 443) return false
  const host = rawHost.trim().toLowerCase()
  if (!host || host.length > 253 || isIP(host) !== 0 || !hostnamePattern.test(host)) return false
  return (
    host === 'openai.com' ||
    host.endsWith('.openai.com') ||
    host === 'chatgpt.com' ||
    host.endsWith('.chatgpt.com')
  )
}

function parseAuthority(raw: string | undefined) {
  if (!raw) return null
  const idx = raw.lastIndexOf(':')
  if (idx <= 0 || idx === raw.length - 1) return null
  const host = raw.slice(0, idx)
  const portText = raw.slice(idx + 1)
  if (!/^\d{1,5}$/.test(portText)) return null
  const port = Number(portText)
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null
  return { host, port }
}

class SocketReader {
  private socket: Socket
  private chunks: Buffer[] = []
  private buffered = 0
  private ended = false
  private failed?: Error
  private wake?: () => void

  constructor(socket: Socket) {
    this.socket = socket
    socket.on('data', this.onData)
    socket.on('end', this.onEnd)
    socket.on('error', this.onError)
    socket.on('close', this.onClose)
  }

  private onData = (chunk: Buffer) => {
    this.chunks.push(chunk)
    this.buffered += chunk.length
    this.wake?.()
  }
  private onEnd = () => {
    this.ended = true
    this.wake?.()
  }
  private onClose = () => {
    this.ended = true
    this.wake?.()
  }
  private onError = (error: Error) => {
    this.failed = error
    this.wake?.()
  }

  async readExact(count: number, deadline: number): Promise<Buffer> {
    while (this.buffered < count) {
      if (this.failed) throw this.failed
      if (this.ended) throw new Error('SOCKS5 连接提前关闭')
      const remaining = deadline - Date.now()
      if (remaining <= 0) throw new Error('SOCKS5 握手超时')
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.wake = undefined
          reject(new Error('SOCKS5 握手超时'))
        }, remaining)
        this.wake = () => {
          clearTimeout(timer)
          this.wake = undefined
          resolve()
        }
      })
    }
    const merged = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks)
    const out = merged.subarray(0, count)
    const rest = merged.subarray(count)
    this.chunks = rest.length ? [rest] : []
    this.buffered = rest.length
    return out
  }

  detach() {
    this.socket.off('data', this.onData)
    this.socket.off('end', this.onEnd)
    this.socket.off('error', this.onError)
    this.socket.off('close', this.onClose)
    if (this.buffered > 0) {
      const rest = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks)
      this.chunks = []
      this.buffered = 0
      this.socket.unshift(rest)
    }
  }
}

export async function socks5Connect(
  line: Connection,
  host: string,
  port: number,
  timeoutMs = 15000,
  onSocket?: (socket: Socket) => void,
): Promise<Socket> {
  const hostBytes = Buffer.from(host, 'ascii')
  if (!hostBytes.length || hostBytes.length > 255) throw new Error('目标主机名无效')
  const deadline = Date.now() + timeoutMs
  const socket = connect({ host: line.address, port: line.port })
  onSocket?.(socket)
  const reader = new SocketReader(socket)
  try {
    await new Promise<void>((resolve, reject) => {
      const remaining = Math.max(1, deadline - Date.now())
      const timer = setTimeout(() => reject(new Error('SOCKS5 连接超时')), remaining)
      const onConnect = () => {
        clearTimeout(timer)
        socket.off('error', onError)
        resolve()
      }
      const onError = (err: Error) => {
        clearTimeout(timer)
        socket.off('connect', onConnect)
        reject(err)
      }
      socket.once('connect', onConnect)
      socket.once('error', onError)
    })

    const hasAuth = Boolean(line.username)
    // 配置了账密时仅接受 RFC 1929 认证方式，不接受降级为无认证。
    socket.write(Buffer.from(hasAuth ? [5, 1, 2] : [5, 1, 0]))
    const greeting = await reader.readExact(2, deadline)
    if (greeting[0] !== 5 || greeting[1] !== (hasAuth ? 2 : 0))
      throw new Error('SOCKS5 代理认证协商失败')

    if (hasAuth) {
      const user = Buffer.from(line.username, 'utf8')
      const pass = Buffer.from(line.password, 'utf8')
      socket.write(
        Buffer.concat([Buffer.from([1, user.length]), user, Buffer.from([pass.length]), pass]),
      )
      const authReply = await reader.readExact(2, deadline)
      if (authReply[0] !== 1 || authReply[1] !== 0) throw new Error('SOCKS5 代理身份验证失败')
    }

    const portBuf = Buffer.alloc(2)
    portBuf.writeUInt16BE(port, 0)
    // 使用 ATYP=0x03（域名）在代理端解析 DNS，等价于 socks5h://。
    socket.write(Buffer.concat([Buffer.from([5, 1, 0, 3, hostBytes.length]), hostBytes, portBuf]))
    const head = await reader.readExact(4, deadline)
    if (head[0] !== 5 || head[1] !== 0) throw new Error('SOCKS5 代理拒绝建立隧道')
    const atyp = head[3]
    if (atyp === 1) await reader.readExact(6, deadline)
    else if (atyp === 4) await reader.readExact(18, deadline)
    else if (atyp === 3) {
      const len = (await reader.readExact(1, deadline))[0]
      await reader.readExact(len + 2, deadline)
    } else throw new Error('SOCKS5 代理返回了未知地址类型')

    reader.detach()
    return socket
  } catch (error) {
    reader.detach()
    socket.destroy()
    throw error
  }
}

export interface SocksBridge {
  readonly url: string
  readonly hits: number
  readonly failures: number
  readonly blocked: readonly string[]
  close(): Promise<void>
}

function matchesAuth(header: string | undefined, expected: Buffer) {
  if (!header) return false
  const actual = Buffer.from(header)
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

function writeAndClose(socket: Socket, response: string) {
  if (!socket.destroyed) socket.end(response)
}

// 为单次 Codex 子进程创建短生命周期的本机 HTTP CONNECT -> SOCKS5H 桥接，不向子进程暴露真实代理凭据。
export async function startSocksBridge(
  config: Pick<Config, 'trustedProxies'>,
  targetProxy: ProxyTarget,
): Promise<SocksBridge> {
  const lease = isEgressLease(targetProxy) ? targetProxy : undefined
  const managed = isManagedLease(targetProxy)
  const line: Connection = lease ? lease.connection : (targetProxy as Connection)
  if (!managed) {
    requireThat(isAllowedProxy(config, line.address, line.port), 403, '代理地址未获许可')
  }
  const token = random()
  const expectedAuth = Buffer.from(
    'Basic ' + Buffer.from('routerapi:' + token, 'utf8').toString('base64'),
  )
  const sockets = new Set<Socket>()
  const blocked: string[] = []
  let hits = 0
  let failures = 0
  let closed = false

  const track = (socket: Socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  }

  const server = createServer({ requestTimeout: 20000, headersTimeout: 10000 }, (_req, res) => {
    res.writeHead(405, { Connection: 'close' }).end()
  })
  server.maxConnections = 32

  server.on('connect', (req, clientSocket, head) => {
    const client = clientSocket as Socket
    track(client)
    client.on('error', () => client.destroy())
    if (closed || !['127.0.0.1', '::ffff:127.0.0.1'].includes(client.remoteAddress ?? '')) {
      writeAndClose(client, 'HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return
    }
    if (!matchesAuth(req.headers['proxy-authorization'], expectedAuth)) {
      writeAndClose(
        client,
        'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="routerapi"\r\nConnection: close\r\n\r\n',
      )
      return
    }
    const target = parseAuthority(req.url)
    if (!target || !allowedCodexTarget(target.host, target.port)) {
      if (target && blocked.length < 16) blocked.push(target.host)
      writeAndClose(client, 'HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return
    }
    void socks5Connect(line, target.host, target.port, 15000, track)
      .then((upstream) => {
        if (closed || client.destroyed) {
          upstream.destroy()
          return
        }
        hits++
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        if (head.length) upstream.write(head)
        client.pipe(upstream)
        upstream.pipe(client)
        const teardown = () => {
          if (!client.destroyed) client.destroy()
          if (!upstream.destroyed) upstream.destroy()
        }
        client.once('error', teardown)
        upstream.once('error', teardown)
        client.once('close', () => {
          if (!upstream.destroyed) upstream.destroy()
        })
        upstream.once('close', () => {
          if (!client.destroyed) client.destroy()
        })
      })
      .catch(() => {
        failures++
        writeAndClose(client, 'HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n')
      })
  })

  server.listen(0, '127.0.0.1')
  try {
    await once(server, 'listening')
    const address = server.address()
    requireThat(address && typeof address !== 'string', 503, '无法启动本机代理桥接服务')
    const url = `http://routerapi:${token}@127.0.0.1:${address.port}`
    return {
      url,
      get hits() {
        return hits
      },
      get failures() {
        return failures
      },
      get blocked() {
        return blocked
      },
      async close() {
        if (closed) return
        closed = true
        const done = once(server, 'close')
        server.close()
        server.closeAllConnections()
        for (const socket of sockets) socket.destroy()
        await done
        lease?.release()
      },
    }
  } catch (error) {
    closed = true
    server.close()
    server.closeAllConnections()
    lease?.release()
    if (error instanceof Problem) throw error
    throw new Problem(503, '无法启动本机代理桥接服务')
  }
}
