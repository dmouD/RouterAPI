import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { mkdir, rm, lstat } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { z } from 'zod'
import { idField, Problem, requireThat, type Config } from '../config.ts'
import type { ProxyTarget } from '../transport.ts'
import { startSocksBridge, type SocksBridge } from './bridge.ts'

type Method =
  | 'account/login/start'
  | 'account/login/cancel'
  | 'account/read'
  | 'account/rateLimits/read'
  | 'account/logout'
export interface CodexClient {
  call(method: Method, params?: object): Promise<unknown>
  completed(loginId: string, signal: AbortSignal): Promise<boolean>
  readonly proxied?: boolean
  readonly proxyHits?: number
  readonly blockedHosts?: readonly string[]
  close(): Promise<void>
}
export interface CodexProvider {
  open(slot: string, create: boolean, proxy?: ProxyTarget): Promise<CodexClient>
  clear(slot: string): Promise<void>
}

const unavailable = () =>
  new Problem(503, '无法启动本机 Codex，请检查已安装的 Codex CLI 是否支持 app-server')
const rpcError = () => new Problem(502, 'Codex 未完成管理操作，请检查本机网络和管理授权')
const envelope = z.object({
  id: z.union([z.number(), z.string()]).optional(),
  result: z.unknown().optional(),
  error: z.unknown().optional(),
  method: z.string().optional(),
  params: z.unknown().optional(),
})
const loginNotice = z.object({ loginId: z.string(), success: z.boolean() })
type Pending = {
  resolve: (data: unknown) => void
  reject: (reason: Problem) => void
  timer: NodeJS.Timeout
}

// 固定使用 stdio 和账号管理 RPC。既不打开网络 RPC 端口，也不向浏览器开放通用 RPC 转发。
class CodexProcess implements CodexClient {
  private child: ChildProcessByStdio<Writable, Readable, null>
  private bridge?: SocksBridge
  private pending = new Map<number, Pending>()
  private sequence = 0
  private buffer = ''
  private stopped = false
  private ended: Promise<void>
  private notice?: { loginId: string; success: boolean }
  private notify?: () => void
  constructor(home: string, bridge?: SocksBridge) {
    this.bridge = bridge
    const path = (process.env.PATH ?? '').split(delimiter).filter(isAbsolute).join(delimiter)
    const proxyEnv = bridge
      ? {
          HTTP_PROXY: bridge.url,
          http_proxy: bridge.url,
          HTTPS_PROXY: bridge.url,
          https_proxy: bridge.url,
          ALL_PROXY: bridge.url,
          all_proxy: bridge.url,
          NO_PROXY: '127.0.0.1,localhost,::1',
          no_proxy: '127.0.0.1,localhost,::1',
        }
      : {}
    this.child = spawn(
      'codex',
      [
        'app-server',
        '--listen',
        'stdio://',
        '-c',
        'cli_auth_credentials_store="file"',
        '-c',
        'analytics.enabled=false',
      ],
      {
        shell: false,
        cwd: home,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore'],
        env: {
          PATH: path,
          HOME: home,
          USERPROFILE: home,
          CODEX_HOME: home,
          XDG_CONFIG_HOME: home,
          XDG_CACHE_HOME: home,
          XDG_DATA_HOME: home,
          LANG: 'C.UTF-8',
          ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}),
          ...proxyEnv,
        },
      },
    )
    this.ended = new Promise((resolve) => {
      this.child.once('close', () => {
        this.stop()
        resolve()
      })
    })
    this.child.once('error', () => this.stop(unavailable()))
    this.child.stdin.on('error', () => this.stop())
    this.child.stdout.on('error', () => this.stop())
    this.child.stdout.setEncoding('utf8')
    this.child.stdout.on('data', (chunk: string) => this.receive(chunk))
  }
  private receive(chunk: string) {
    if (this.stopped) return
    this.buffer += chunk
    if (this.buffer.length > 2 * 1024 * 1024) return this.stop()
    try {
      for (let i = this.buffer.indexOf('\n'); i !== -1; i = this.buffer.indexOf('\n')) {
        const line = this.buffer.slice(0, i).trim()
        this.buffer = this.buffer.slice(i + 1)
        if (!line) continue
        const message = envelope.parse(JSON.parse(line))
        if (message.method === 'account/login/completed') {
          const parsed = loginNotice.safeParse(message.params)
          if (parsed.success) {
            this.notice = parsed.data
            this.notify?.()
          }
        } else if (!message.method && typeof message.id === 'number') {
          const pending = this.pending.get(message.id)
          if (!pending) continue
          clearTimeout(pending.timer)
          this.pending.delete(message.id)
          if (message.error || !('result' in message)) pending.reject(rpcError())
          else pending.resolve(message.result)
        }
      }
    } catch {
      this.stop()
    }
  }
  async initialize() {
    await this.request('initialize', {
      clientInfo: { name: 'routerapi', title: 'RouterAPI', version: '0.3.0' },
      capabilities: { experimentalApi: false },
    })
    this.child.stdin.write('{"method":"initialized"}\n')
  }
  private request(method: Method | 'initialize', params?: object) {
    if (this.stopped) return Promise.reject<unknown>(rpcError())
    const id = ++this.sequence
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(
        () => this.stop(new Problem(504, 'Codex 管理操作超时，请稍后重试')),
        method === 'account/logout' || method === 'account/login/cancel' ? 3500 : 20000,
      )
      this.pending.set(id, { resolve, reject, timer })
      this.child.stdin.write(JSON.stringify({ id, method, params }) + '\n')
    })
  }
  call(method: Method, params?: object) {
    return this.request(method, params)
  }
  async completed(loginId: string, signal: AbortSignal) {
    return new Promise<boolean>((resolve) => {
      const check = () => {
        if (!signal.aborted && !this.stopped && this.notice?.loginId !== loginId) return
        signal.removeEventListener('abort', check)
        this.notify = undefined
        resolve(
          !signal.aborted &&
            !this.stopped &&
            this.notice?.loginId === loginId &&
            this.notice.success,
        )
      }
      this.notify = check
      signal.addEventListener('abort', check, { once: true })
      check()
    })
  }
  private stop(error = rpcError()) {
    if (this.stopped) return
    this.stopped = true
    this.notify?.()
    for (const p of this.pending.values()) {
      clearTimeout(p.timer)
      p.reject(error)
    }
    this.pending.clear()
    this.child.stdin.end()
  }
  get proxied() {
    return !!this.bridge
  }
  get proxyHits() {
    return this.bridge?.hits ?? 0
  }
  get blockedHosts() {
    return this.bridge?.blocked ?? []
  }
  async close() {
    this.stop()
    const timer = setTimeout(() => this.child.kill('SIGKILL'), 1800)
    try {
      await this.ended
    } finally {
      clearTimeout(timer)
      await this.bridge?.close().catch(() => {})
    }
  }
}

// 目录名仅由服务端生成。Codex 独立保存并刷新自己的登录，RouterAPI 不读取其凭据文件。
export function localCodex(
  target: Pick<Config, 'directory' | 'trustedProxies'> | string,
): CodexProvider {
  const directory = typeof target === 'string' ? target : target.directory
  const proxyConfig = typeof target === 'string' ? { trustedProxies: [] } : target
  const root = join(directory, 'codex-sessions')
  const path = (slot: string) => join(root, idField.parse(slot))
  async function guard(dir: string) {
    const stat = await lstat(dir)
    requireThat(
      stat.isDirectory() && (process.platform === 'win32' || (stat.mode & 0o077) === 0),
      503,
      'Codex 管理目录必须仅限当前系统用户访问',
    )
  }
  return {
    async open(slot, create, proxy) {
      const home = path(slot)
      try {
        if (create) await mkdir(root, { recursive: true, mode: 0o700 })
        await guard(root)
        if (create) await mkdir(home, { mode: 0o700 })
        await guard(home)
      } catch (e) {
        if (e instanceof Problem) throw e
        throw new Problem(
          create ? 503 : 409,
          create ? '无法创建独立的 Codex 登录目录' : '管理登录已丢失，请重新授权',
        )
      }
      const bridge = proxy ? await startSocksBridge(proxyConfig, proxy) : undefined
      let client: CodexProcess
      try {
        client = new CodexProcess(home, bridge)
      } catch (error) {
        await bridge?.close().catch(() => {})
        throw error instanceof Problem ? error : unavailable()
      }
      try {
        await client.initialize()
        return client
      } catch (error) {
        await client.close()
        throw error instanceof Problem ? error : unavailable()
      }
    },
    async clear(slot) {
      try {
        await guard(root)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
        throw error
      }
      await rm(path(slot), { recursive: true, force: true, maxRetries: 2 })
    },
  }
}
