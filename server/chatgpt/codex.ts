import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { mkdir, rm, lstat } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { z } from 'zod'
import { idField, Problem, type Config } from '../config.ts'
import type { ProxyTarget } from '../transport.ts'
import { startSocksBridge, type SocksBridge } from './bridge.ts'

type Method =
  | 'account/login/start'
  | 'account/login/cancel'
  | 'account/read'
  | 'account/rateLimits/read'
  | 'account/logout'
export class CodexError extends Problem {
  readonly diagnostic: string
  constructor(status: number, message: string, diagnostic: string) {
    super(status, message)
    this.diagnostic = diagnostic
  }
}

export interface CodexClient {
  call(method: Method, params?: object): Promise<unknown>
  completed(loginId: string, signal: AbortSignal): Promise<boolean>
  readonly proxied?: boolean
  readonly proxyHits?: number
  readonly proxyFailures?: number
  readonly blockedHosts?: readonly string[]
  close(): Promise<void>
}
export interface CodexProvider {
  open(slot: string, create: boolean, proxy?: ProxyTarget): Promise<CodexClient>
  clear(slot: string): Promise<void>
}

const allowedHttpStatuses = new Set([400, 401, 403, 404, 407, 408, 429, 500, 502, 503, 504])
const allowedErrnoCodes = new Set(['ENOENT', 'EACCES', 'EPERM', 'ENOMEM', 'EAGAIN', 'EPIPE'])
const allowedSignals = new Set(['SIGKILL', 'SIGTERM', 'SIGABRT', 'SIGSEGV', 'SIGINT', 'SIGBUS'])

function extractHttpStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined
  const rec = error as Record<string, unknown>
  const data =
    rec.data && typeof rec.data === 'object' ? (rec.data as Record<string, unknown>) : undefined
  for (const candidate of [data?.httpStatusCode, data?.status, data?.statusCode, rec.status]) {
    if (typeof candidate === 'number' && allowedHttpStatuses.has(candidate)) return candidate
  }
  const msg = typeof rec.message === 'string' ? rec.message : ''
  const match = /\b(400|401|403|404|407|408|429|500|502|503|504)\b/.exec(msg)
  return match ? Number(match[1]) : undefined
}

// 仅提取白名单 RPC 方法、整数错误码与 HTTP 状态码，绝不暴露原始上游错误描述。
export function rpcDiagnostic(method: Method | 'initialize', error: unknown): string {
  const parts = ['codex_rpc', method]
  if (error && typeof error === 'object') {
    const code = (error as Record<string, unknown>).code
    if (typeof code === 'number' && Number.isInteger(code) && code >= -99999 && code <= 99999) {
      parts.push(String(code))
    }
    const http = extractHttpStatus(error)
    if (http !== undefined) parts.push('http_' + http)
  }
  return parts.join(':')
}

function spawnDiagnostic(error: unknown): string {
  const code =
    error && typeof error === 'object' ? (error as NodeJS.ErrnoException).code : undefined
  return code && allowedErrnoCodes.has(code) ? 'codex_spawn:' + code : 'codex_spawn'
}

function closeDiagnostic(code: number | null, signal: NodeJS.Signals | null): string {
  if (typeof code === 'number' && Number.isInteger(code) && code >= 0 && code <= 255) {
    return 'codex_exited:code_' + code
  }
  if (signal && allowedSignals.has(signal)) return 'codex_exited:' + signal
  return 'codex_closed'
}

const unavailable = (diagnostic = 'codex_unavailable') =>
  new CodexError(
    503,
    '无法启动本机 Codex，请检查已安装的 Codex CLI 是否支持 app-server',
    diagnostic,
  )
const rpcError = (diagnostic = 'codex_rpc_failed') =>
  new CodexError(502, 'Codex 未完成管理操作，请检查本机网络和管理授权', diagnostic)
const envelope = z.object({
  id: z.union([z.number(), z.string()]).nullish(),
  result: z.unknown().optional(),
  error: z.unknown().optional(),
  method: z.string().optional(),
  params: z.unknown().optional(),
})
const loginNotice = z.object({ loginId: z.string(), success: z.boolean() })
type Pending = {
  method: Method | 'initialize'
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
      this.child.once('close', (code, signal) => {
        this.stop(rpcError(closeDiagnostic(code, signal)))
        resolve()
      })
    })
    this.child.once('error', (error) => this.stop(unavailable(spawnDiagnostic(error))))
    this.child.stdin.on('error', () => this.stop(rpcError('codex_stdin_error')))
    this.child.stdout.on('error', () => this.stop(rpcError('codex_stdout_error')))
    this.child.stdout.setEncoding('utf8')
    this.child.stdout.on('data', (chunk: string) => this.receive(chunk))
  }
  private receive(chunk: string) {
    if (this.stopped) return
    this.buffer += chunk
    if (this.buffer.length > 2 * 1024 * 1024) return this.stop(rpcError('codex_frame_overflow'))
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
          if (message.error) pending.reject(rpcError(rpcDiagnostic(pending.method, message.error)))
          else if (!('result' in message))
            pending.reject(rpcError('codex_empty_result:' + pending.method))
          else pending.resolve(message.result)
        }
      }
    } catch {
      this.stop(rpcError('codex_bad_frame'))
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
    if (this.stopped) return Promise.reject<unknown>(rpcError('codex_closed:' + method))
    const id = ++this.sequence
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(
        () =>
          this.stop(
            new CodexError(504, 'Codex 管理操作超时，请稍后重试', 'codex_timeout:' + method),
          ),
        method === 'account/logout' || method === 'account/login/cancel' ? 3500 : 20000,
      )
      this.pending.set(id, { method, resolve, reject, timer })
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
  private stop(error = rpcError('codex_closed')) {
    if (this.stopped) return
    this.stopped = true
    this.notify?.()
    for (const p of this.pending.values()) {
      clearTimeout(p.timer)
      const reason =
        error instanceof CodexError && !error.diagnostic.includes(p.method)
          ? new CodexError(error.status, error.message, `${error.diagnostic}:${p.method}`)
          : error
      p.reject(reason)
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
  get proxyFailures() {
    return this.bridge?.failures ?? 0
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
    if (!(stat.isDirectory() && (process.platform === 'win32' || (stat.mode & 0o077) === 0))) {
      throw new CodexError(503, 'Codex 管理目录必须仅限当前系统用户访问', 'codex_dir_mode')
    }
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
        throw create
          ? new CodexError(503, '无法创建独立的 Codex 登录目录', 'codex_dir_create')
          : new Problem(409, '管理登录已丢失，请重新授权')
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
