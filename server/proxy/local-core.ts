import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, connect } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import type { Writable } from 'node:stream'
import { Problem, requireThat } from '../config.ts'
import { digest, random } from '../store.ts'
import { renderSingleCoreConfig } from './render.ts'
import {
  registerManagedLease,
  type CoreEngine,
  type EgressLease,
  type LocalSocksConnection,
  type ResolvedProxySpec,
} from './types.ts'

export type LocalCoreOptions = {
  type: CoreEngine
  bin: string
  idleMs: number
  allowInsecure: boolean
  maxProcesses?: number
  startTimeoutMs?: number
}

type ManagedProcess = {
  lineId: string
  fingerprint: string
  generation: number
  connection: LocalSocksConnection
  child: ChildProcessByStdio<Writable, null, null>
  homeDir: string
  exited: Promise<void>
  retired: boolean
  stopping: boolean
  isExited: boolean
  refs: number
  lastUsed: number
}

function safeCoreEnv(homeDir: string): NodeJS.ProcessEnv {
  const safePath = (process.env.PATH ?? '').split(delimiter).filter(isAbsolute).join(delimiter)
  return {
    PATH: safePath,
    HOME: homeDir,
    XDG_CONFIG_HOME: homeDir,
    XDG_CACHE_HOME: homeDir,
    XDG_DATA_HOME: homeDir,
    LANG: 'C.UTF-8',
    ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}),
  }
}

async function allocateLoopbackPort(): Promise<number> {
  const probe = createServer()
  probe.listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const address = probe.address()
  if (!address || typeof address === 'string') {
    probe.close()
    throw new Problem(503, '无法为本地代理核心分配端口')
  }
  const port = address.port
  await new Promise<void>((resolve) => probe.close(() => resolve()))
  return port
}

// 用带一次性随机账密的 RFC 1929 SOCKS5 握手验证端口确实属于本次启动的核心进程。
async function verifySocksReady(
  port: number,
  username: string,
  password: string,
  timeoutMs = 500,
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const socket = connect({ host: '127.0.0.1', port })
    let stage: 'greet' | 'auth' = 'greet'
    const done = (ok: boolean) => {
      clearTimeout(timer)
      socket.destroy()
      resolve(ok)
    }
    const timer = setTimeout(() => done(false), timeoutMs)
    socket.once('error', () => done(false))
    socket.once('connect', () => socket.write(Buffer.from([5, 1, 2])))
    socket.on('data', (chunk) => {
      if (stage === 'greet') {
        if (chunk.length < 2 || chunk[0] !== 5 || chunk[1] !== 2) return done(false)
        stage = 'auth'
        const u = Buffer.from(username, 'utf8')
        const p = Buffer.from(password, 'utf8')
        socket.write(Buffer.concat([Buffer.from([1, u.length]), u, Buffer.from([p.length]), p]))
        return
      }
      done(chunk.length >= 2 && chunk[0] === 1 && chunk[1] === 0)
    })
  })
}

async function waitForReady(proc: ManagedProcess, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (proc.isExited || proc.stopping) {
      throw new Problem(502, '本地代理核心启动失败，请检查内核版本及节点配置')
    }
    const ok = await verifySocksReady(
      proc.connection.port,
      proc.connection.username,
      proc.connection.password,
      300,
    )
    if (ok) {
      if (proc.isExited || proc.stopping) {
        throw new Problem(502, '本地代理核心已提前退出')
      }
      return
    }
    await delay(50)
  }
  throw new Problem(504, '本地代理核心启动超时')
}

async function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) throw new Problem(499, '客户端已断开')
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Problem(499, '客户端已断开'))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

function cleanupHome(dir: string) {
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    /* 忽略临时目录清理错误 */
  }
}

export class LocalCoreProvider {
  private readonly options: LocalCoreOptions
  private readonly processes = new Map<string, ManagedProcess>()
  private readonly live = new Set<ManagedProcess>()
  private readonly starting = new Map<
    string,
    { fingerprint: string; generation: number; task: Promise<ManagedProcess> }
  >()
  private readonly probes = new Set<Promise<unknown>>()
  private readonly generations = new Map<string, number>()
  private reservedStarts = 0
  private closed = false

  constructor(options: LocalCoreOptions) {
    this.options = options
  }

  get engine(): CoreEngine {
    return this.options.type
  }

  private nextGeneration(lineId: string) {
    const next = (this.generations.get(lineId) ?? 0) + 1
    this.generations.set(lineId, next)
    return next
  }

  private stopProcess(proc: ManagedProcess): Promise<void> {
    proc.retired = true
    if (proc.stopping) return proc.exited
    proc.stopping = true
    if (proc.isExited || proc.child.exitCode !== null || proc.child.signalCode !== null) {
      proc.isExited = true
      this.live.delete(proc)
      cleanupHome(proc.homeDir)
      return proc.exited
    }
    try {
      proc.child.kill('SIGTERM')
    } catch {
      return proc.exited
    }
    const timer = setTimeout(() => {
      try {
        if (!proc.isExited && proc.child.exitCode === null && proc.child.signalCode === null) {
          proc.child.kill('SIGKILL')
        }
      } catch {
        /* 进程已结束 */
      }
    }, 1500)
    timer.unref()
    return proc.exited.finally(() => {
      clearTimeout(timer)
      this.live.delete(proc)
      cleanupHome(proc.homeDir)
    })
  }

  private reserveCapacity() {
    const max = this.options.maxProcesses ?? 16
    if (this.live.size + this.reservedStarts >= max) {
      this.clean()
    }
    requireThat(
      this.live.size + this.reservedStarts < max,
      503,
      '本地代理核心并发进程数已达上限，请稍后重试',
    )
    this.reservedStarts++
  }

  private async launchOnce(
    lineId: string,
    fingerprint: string,
    generation: number,
    spec: Exclude<ResolvedProxySpec, { protocol: 'socks5' }>,
  ): Promise<ManagedProcess> {
    requireThat(!this.closed, 503, '代理运行时正在关闭')
    this.reserveCapacity()
    let reserved = true
    const releaseReservation = () => {
      if (!reserved) return
      reserved = false
      this.reservedStarts = Math.max(0, this.reservedStarts - 1)
    }
    let port: number
    let auth: { username: string; password: string }
    let configText: string
    let homeDir: string
    let child: ChildProcessByStdio<Writable, null, null>
    try {
      port = await allocateLoopbackPort()
      auth = { username: 'ra-' + random().slice(0, 16), password: random() }
      configText = renderSingleCoreConfig(
        this.options.type,
        spec,
        port,
        auth,
        this.options.allowInsecure,
      )
      homeDir = mkdtempSync(join(tmpdir(), 'routerapi-core-'))
      const args = this.options.type === 'sing-box' ? ['run', '-c', 'stdin'] : ['-f', '-']
      try {
        child = spawn(this.options.bin, args, {
          shell: false,
          cwd: homeDir,
          env: safeCoreEnv(homeDir),
          windowsHide: true,
          stdio: ['pipe', 'ignore', 'ignore'],
        })
      } catch {
        cleanupHome(homeDir)
        throw new Problem(503, '无法启动本地代理核心，请检查 ROUTER_PROXY_CORE_BIN 配置')
      }
    } catch (error) {
      releaseReservation()
      throw error
    }
    let resolveExit!: () => void
    const exited = new Promise<void>((resolve) => {
      resolveExit = resolve
    })
    const proc: ManagedProcess = {
      lineId,
      fingerprint,
      generation,
      connection: {
        host: '127.0.0.1',
        address: '127.0.0.1',
        port,
        username: auth.username,
        password: auth.password,
      },
      child,
      homeDir,
      exited,
      retired: false,
      stopping: false,
      isExited: false,
      refs: 0,
      lastUsed: Date.now(),
    }
    const finish = () => {
      if (proc.isExited) return
      proc.isExited = true
      this.live.delete(proc)
      if (this.processes.get(lineId) === proc) this.processes.delete(lineId)
      cleanupHome(homeDir)
      resolveExit()
    }
    child.once('exit', finish)
    child.once('error', finish)
    this.live.add(proc)
    releaseReservation()
    child.stdin.on('error', () => {
      /* 启动失败时可能提前关闭管道，由 waitForReady 捕获 */
    })
    child.stdin.end(configText, 'utf8')
    try {
      await waitForReady(proc, this.options.startTimeoutMs ?? 5000)
      return proc
    } catch (error) {
      await this.stopProcess(proc)
      throw error
    }
  }

  private async launch(
    lineId: string,
    fingerprint: string,
    generation: number,
    spec: Exclude<ResolvedProxySpec, { protocol: 'socks5' }>,
  ): Promise<ManagedProcess> {
    // 端口探测到绑定之间若出现偶发撞端口，有限重试一次。
    try {
      return await this.launchOnce(lineId, fingerprint, generation, spec)
    } catch (error) {
      if (this.closed || (error instanceof Problem && error.status === 503)) throw error
      return await this.launchOnce(lineId, fingerprint, generation, spec)
    }
  }

  private async ensure(
    lineId: string,
    spec: Exclude<ResolvedProxySpec, { protocol: 'socks5' }>,
  ): Promise<ManagedProcess> {
    requireThat(!this.closed, 503, '代理运行时正在关闭')
    const fingerprint = digest(JSON.stringify({ engine: this.options.type, spec }))
    const existing = this.processes.get(lineId)
    if (
      existing &&
      !existing.retired &&
      !existing.stopping &&
      !existing.isExited &&
      existing.fingerprint === fingerprint
    ) {
      return existing
    }
    if (existing) {
      this.processes.delete(lineId)
      existing.retired = true
      if (existing.refs === 0) void this.stopProcess(existing)
    }

    const inflight = this.starting.get(lineId)
    if (
      inflight &&
      inflight.fingerprint === fingerprint &&
      inflight.generation === (this.generations.get(lineId) ?? 0)
    ) {
      return inflight.task
    }

    const generation = this.nextGeneration(lineId)
    // 共享冷启动任务绝不绑定单个调用者的 AbortSignal，防止一个取消中止其余等待者。
    const task = this.launch(lineId, fingerprint, generation, spec).then(async (proc) => {
      if (this.closed || (this.generations.get(lineId) ?? 0) !== generation) {
        await this.stopProcess(proc)
        throw new Problem(
          this.closed ? 503 : 409,
          this.closed ? '代理运行时正在关闭' : '线路已更新或删除',
        )
      }
      this.processes.set(lineId, proc)
      return proc
    })
    this.starting.set(lineId, { fingerprint, generation, task })
    try {
      return await task
    } finally {
      if (this.starting.get(lineId)?.task === task) this.starting.delete(lineId)
    }
  }

  private leaseOf(proc: ManagedProcess): EgressLease {
    proc.refs++
    proc.lastUsed = Date.now()
    let released = false
    const lease: EgressLease = {
      connection: proc.connection,
      managed: true,
      backend: 'local',
      release: () => {
        if (released) return
        released = true
        proc.refs = Math.max(0, proc.refs - 1)
        proc.lastUsed = Date.now()
        if (proc.refs === 0 && (proc.retired || this.processes.get(proc.lineId) !== proc)) {
          void this.stopProcess(proc)
        }
      },
    }
    return registerManagedLease(lease)
  }

  async acquire(
    lineId: string,
    spec: Exclude<ResolvedProxySpec, { protocol: 'socks5' }>,
    signal?: AbortSignal,
  ): Promise<EgressLease> {
    const proc = await raceAbort(this.ensure(lineId, spec), signal)
    if (this.closed || proc.retired || proc.isExited) {
      throw new Problem(503, '本地代理核心已回收，请重试')
    }
    return this.leaseOf(proc)
  }

  async withProbe<T>(
    spec: Exclude<ResolvedProxySpec, { protocol: 'socks5' }>,
    fn: (lease: EgressLease) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    requireThat(!this.closed, 503, '代理运行时正在关闭')
    const probeTask = (async () => {
      const generation = this.nextGeneration('probe')
      const launchTask = this.launch('probe', digest(JSON.stringify(spec)), generation, spec)
      let proc: ManagedProcess
      try {
        proc = await raceAbort(launchTask, signal)
      } catch (error) {
        // 取消时回收后台仍在启动的探针进程，避免泄漏。
        void launchTask.then((late) => this.stopProcess(late)).catch(() => {})
        throw error
      }
      const lease = registerManagedLease({
        connection: proc.connection,
        managed: true,
        backend: 'local',
        release: () => {},
      })
      try {
        return await fn(lease)
      } finally {
        await this.stopProcess(proc)
      }
    })()
    this.probes.add(probeTask)
    try {
      return await probeTask
    } finally {
      this.probes.delete(probeTask)
    }
  }

  async invalidate(lineId: string): Promise<void> {
    this.nextGeneration(lineId)
    const inflight = this.starting.get(lineId)
    this.starting.delete(lineId)
    const proc = this.processes.get(lineId)
    this.processes.delete(lineId)
    if (proc) {
      proc.retired = true
      if (proc.refs === 0) await this.stopProcess(proc)
    }
    if (inflight) {
      await inflight.task.then((late) => this.stopProcess(late)).catch(() => {})
    }
  }

  clean(): void {
    const now = Date.now()
    for (const proc of [...this.live]) {
      const idle = proc.refs === 0 && now - proc.lastUsed >= this.options.idleMs
      const deadOrRetired = proc.refs === 0 && (proc.isExited || proc.retired)
      if (deadOrRetired || idle) {
        if (this.processes.get(proc.lineId) === proc) this.processes.delete(proc.lineId)
        void this.stopProcess(proc)
      }
    }
  }

  async close(): Promise<void> {
    this.closed = true
    const pendingStarts = [...this.starting.values()].map((s) => s.task)
    this.starting.clear()
    this.processes.clear()
    const procs = [...this.live]
    await Promise.allSettled([
      ...procs.map((p) => this.stopProcess(p)),
      ...pendingStarts.map((t) => t.then((p) => this.stopProcess(p)).catch(() => {})),
      ...this.probes,
    ])
    // 确保关闭过程中迟到创建的任何存活进程都被彻底回收。
    await Promise.allSettled([...this.live].map((p) => this.stopProcess(p)))
  }
}
