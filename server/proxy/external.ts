import { chmod, mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import { Problem, requireThat } from '../config.ts'
import { digest, id, random } from '../store.ts'
import { renderSharedCoreConfig, type SharedRouteEntry } from './render.ts'
import {
  registerManagedLease,
  type CoreEngine,
  type EgressLease,
  type LocalSocksConnection,
  type ResolvedProxySpec,
  type StoredProxyLine,
} from './types.ts'

export type ExternalCoreOptions =
  | {
      mode: 'sidecar'
      url: string
      token: string
      engine: CoreEngine
      allowInsecure: boolean
      allowedSocksHosts?: string[]
    }
  | {
      mode: 'config'
      configPath: string
      socksHost: string
      socksPort: number
      engine: CoreEngine
      allowInsecure: boolean
      reloadUrl?: string
      reloadToken?: string
      allowWatcher?: boolean
    }

const maxControlBytes = 64 * 1024

const sidecarCredential = z.string().refine((v) => Buffer.byteLength(v) <= 255 && !v.includes('\0'))

const sidecarEndpoint = z.object({
  host: z.string().trim().min(1).max(253),
  address: z.ipv4().optional(),
  port: z.number().int().min(1).max(65535),
  username: sidecarCredential.default(''),
  password: sidecarCredential.default(''),
})

function isExtendedSpec(
  spec: ResolvedProxySpec,
): spec is Exclude<ResolvedProxySpec, { protocol: 'socks5' }> {
  return spec.protocol !== 'socks5'
}

async function readBoundedJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) return undefined
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxControlBytes) {
        await reader.cancel().catch(() => {})
        throw new Problem(502, '外置代理控制服务响应过大')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const text = Buffer.concat(chunks).toString('utf8')
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new Problem(502, '外置代理控制服务返回了无效 JSON')
  }
}

export class ExternalCoreProvider {
  private readonly options: ExternalCoreOptions
  private readonly entries = new Map<string, { fingerprint: string; entry: SharedRouteEntry }>()
  private readonly lineQueues = new Map<string, Promise<void>>()
  private configQueue: Promise<void> = Promise.resolve()

  constructor(options: ExternalCoreOptions) {
    if (options.mode === 'config' && !options.reloadUrl && !options.allowWatcher) {
      throw new Problem(
        500,
        '外置共享配置模式必须提供 ROUTER_PROXY_EXTERNAL_RELOAD_URL，或显式设置 ROUTER_PROXY_EXTERNAL_WATCHER=1（若由外部监控器重载）',
      )
    }
    this.options = options
  }

  get mode() {
    return this.options.mode
  }

  get engine(): CoreEngine {
    return this.options.engine
  }

  private async sidecarCall(
    method: 'POST' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (this.options.mode !== 'sidecar') throw new Problem(500, '外置模式不匹配')
    const deadline = AbortSignal.timeout(15000)
    const combined = signal ? AbortSignal.any([signal, deadline]) : deadline
    let response: Response
    try {
      response = await fetch(this.options.url + path, {
        method,
        redirect: 'error',
        signal: combined,
        headers: {
          Authorization: 'Bearer ' + this.options.token,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })
    } catch {
      throw new Problem(
        signal?.aborted ? 499 : deadline.aborted ? 504 : 502,
        signal?.aborted
          ? '客户端已断开'
          : deadline.aborted
            ? '外置代理控制服务响应超时'
            : '无法连接外置代理控制服务',
      )
    }
    if (response.status === 204 || response.status === 205) {
      await response.body?.cancel().catch(() => {})
      return undefined
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      throw new Problem(
        response.status >= 400 && response.status < 500 ? 400 : 502,
        '外置代理控制服务拒绝了请求',
      )
    }
    return readBoundedJson(response)
  }

  private parseEndpoint(data: unknown): LocalSocksConnection {
    if (this.options.mode !== 'sidecar') throw new Problem(500, '外置模式不匹配')
    const parsed = sidecarEndpoint.safeParse(data)
    requireThat(parsed.success, 502, '外置代理控制服务返回了无效的出口端点')
    const address =
      parsed.data.address ?? (z.ipv4().safeParse(parsed.data.host).success ? parsed.data.host : '')
    requireThat(address, 502, '外置代理控制服务需要返回合法的 IPv4 出口地址')
    requireThat(
      Boolean(parsed.data.username) === Boolean(parsed.data.password),
      502,
      '外置代理控制服务返回的认证信息不完整',
    )
    const allowedHosts = this.options.allowedSocksHosts
    if (allowedHosts && allowedHosts.length > 0) {
      requireThat(
        allowedHosts.includes(address),
        502,
        '外置代理控制服务返回的出口地址不在许可范围内',
      )
    }
    return {
      host: parsed.data.host,
      address,
      port: parsed.data.port,
      username: parsed.data.username,
      password: parsed.data.password,
    }
  }

  private runSerialized<T>(work: () => Promise<T>): Promise<T> {
    const next = this.configQueue.then(work, work)
    this.configQueue = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  private runForLine<T>(lineId: string, work: () => Promise<T>): Promise<T> {
    const prev = this.lineQueues.get(lineId) ?? Promise.resolve()
    const next = prev.then(work, work)
    const tail = next.then(
      () => undefined,
      () => undefined,
    )
    this.lineQueues.set(lineId, tail)
    void tail.finally(() => {
      if (this.lineQueues.get(lineId) === tail) this.lineQueues.delete(lineId)
    })
    return next
  }

  private async flushConfig(): Promise<void> {
    if (this.options.mode !== 'config') return
    const items = [...this.entries.values()].map((v) => v.entry)
    const content = renderSharedCoreConfig(
      this.options.engine,
      items,
      this.options.socksHost,
      this.options.socksPort,
      this.options.allowInsecure,
    )
    const target = this.options.configPath
    const reloadUrl = this.options.reloadUrl
    const tmp = `${target}.${id().slice(0, 8)}.tmp`
    await mkdir(dirname(target), { recursive: true, mode: 0o700 })
    const previousContent = reloadUrl
      ? await readFile(target).catch((error: NodeJS.ErrnoException) => {
          if (error?.code === 'ENOENT') return null
          throw error
        })
      : null
    const rollbackDisk = async () => {
      if (!reloadUrl) return
      if (previousContent === null) {
        await unlink(target).catch(() => {})
        return
      }
      const restoreTmp = `${target}.${id().slice(0, 8)}.restore.tmp`
      const restoreHandle = await open(restoreTmp, 'wx', 0o600)
      let restored = false
      try {
        await restoreHandle.writeFile(previousContent)
        await restoreHandle.close()
        await chmod(restoreTmp, 0o600)
        await rename(restoreTmp, target)
        restored = true
      } finally {
        await restoreHandle.close().catch(() => {})
        if (!restored) await unlink(restoreTmp).catch(() => {})
      }
    }
    const handle = await open(tmp, 'wx', 0o600)
    let renamed = false
    try {
      await handle.writeFile(content, 'utf8')
      await handle.close()
      await chmod(tmp, 0o600)
      await rename(tmp, target)
      renamed = true
    } finally {
      await handle.close().catch(() => {})
      if (!renamed) await unlink(tmp).catch(() => {})
    }
    if (this.options.reloadUrl) {
      const method = this.options.engine === 'mihomo' ? 'PUT' : 'POST'
      const headers: Record<string, string> = {}
      if (this.options.reloadToken) headers.Authorization = 'Bearer ' + this.options.reloadToken
      let body: string | undefined
      if (this.options.engine === 'mihomo') {
        headers['Content-Type'] = 'application/json'
        body = JSON.stringify({ path: target })
      }
      let res: Response
      try {
        res = await fetch(this.options.reloadUrl, {
          method,
          redirect: 'error',
          headers,
          body,
          signal: AbortSignal.timeout(10000),
        })
      } catch {
        await rollbackDisk().catch(() => {})
        throw new Problem(502, '外置代理热重载失败，已回滚配置')
      }
      await res.body?.cancel().catch(() => {})
      if (!res.ok) {
        await rollbackDisk().catch(() => {})
        throw new Problem(502, '外置代理热重载返回错误状态，已回滚配置')
      }
    }
  }

  async sync(lines: StoredProxyLine[]): Promise<void> {
    if (this.options.mode !== 'config') return
    await this.runSerialized(async () => {
      const previous = new Map(this.entries)
      const activeIds = new Set<string>()
      let changed = false
      for (const line of lines) {
        if (!isExtendedSpec(line.spec)) continue
        activeIds.add(line.id)
        const fingerprint = digest(JSON.stringify(line.spec))
        const existing = this.entries.get(line.id)
        if (existing && existing.fingerprint === fingerprint) continue
        this.entries.set(line.id, {
          fingerprint,
          entry: {
            tag: `line-${line.id}`,
            auth: {
              username: `ra-${line.id.slice(0, 12)}`,
              password: random(),
            },
            spec: line.spec,
          },
        })
        changed = true
      }
      for (const key of this.entries.keys()) {
        if (!key.startsWith('probe-') && !activeIds.has(key)) {
          this.entries.delete(key)
          changed = true
        }
      }
      if (changed) {
        try {
          await this.flushConfig()
        } catch (error) {
          this.entries.clear()
          for (const [k, v] of previous) this.entries.set(k, v)
          throw error
        }
      }
    })
  }

  async acquire(
    lineId: string,
    spec: Exclude<ResolvedProxySpec, { protocol: 'socks5' }>,
    signal?: AbortSignal,
  ): Promise<EgressLease> {
    if (this.options.mode === 'sidecar') {
      return this.runForLine(lineId, async () => {
        const data = await this.sidecarCall('PUT', `/v1/lines/${lineId}`, { spec }, signal)
        const connection = this.parseEndpoint(data)
        return registerManagedLease({
          connection,
          managed: true,
          backend: 'external',
          release: () => {},
        })
      })
    }

    const fingerprint = digest(JSON.stringify(spec))
    const entry = await this.runSerialized(async () => {
      const existing = this.entries.get(lineId)
      if (existing && existing.fingerprint === fingerprint) return existing.entry
      const created: SharedRouteEntry = {
        tag: `line-${lineId}`,
        auth: {
          username: `ra-${lineId.slice(0, 12)}`,
          password: random(),
        },
        spec,
      }
      const previous = existing
      this.entries.set(lineId, { fingerprint, entry: created })
      try {
        await this.flushConfig()
      } catch (error) {
        if (previous) this.entries.set(lineId, previous)
        else this.entries.delete(lineId)
        throw error
      }
      return created
    })
    return registerManagedLease({
      connection: {
        host: this.options.socksHost,
        address: this.options.socksHost,
        port: this.options.socksPort,
        username: entry.auth.username,
        password: entry.auth.password,
      },
      managed: true,
      backend: 'external',
      release: () => {},
    })
  }

  async withProbe<T>(
    spec: Exclude<ResolvedProxySpec, { protocol: 'socks5' }>,
    fn: (lease: EgressLease) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    if (this.options.mode === 'sidecar') {
      const probeId = id()
      // 无论 probe 请求是否超时或响应格式异常，均在 finally 中执行幂等 DELETE 清理。
      try {
        const data = await this.sidecarCall(
          'POST',
          '/v1/lines/probe',
          { id: probeId, spec },
          signal,
        )
        const connection = this.parseEndpoint(data)
        const lease = registerManagedLease({
          connection,
          managed: true,
          backend: 'external',
          release: () => {},
        })
        return await fn(lease)
      } finally {
        await this.sidecarCall('DELETE', `/v1/lines/${probeId}`).catch(() => {})
      }
    }

    const probeKey = 'probe-' + id().slice(0, 16)
    const entry: SharedRouteEntry = {
      tag: probeKey,
      auth: {
        username: 'rp-' + random().slice(0, 16),
        password: random(),
      },
      spec,
    }
    try {
      await this.runSerialized(async () => {
        this.entries.set(probeKey, { fingerprint: digest(JSON.stringify(spec)), entry })
        await this.flushConfig()
      })
      const lease = registerManagedLease({
        connection: {
          host: this.options.socksHost,
          address: this.options.socksHost,
          port: this.options.socksPort,
          username: entry.auth.username,
          password: entry.auth.password,
        },
        managed: true,
        backend: 'external',
        release: () => {},
      })
      return await fn(lease)
    } finally {
      await this.runSerialized(async () => {
        if (!this.entries.delete(probeKey)) return
        await this.flushConfig()
      }).catch(() => {})
    }
  }

  async invalidate(lineId: string): Promise<void> {
    if (this.options.mode === 'sidecar') {
      await this.runForLine(lineId, async () => {
        await this.sidecarCall('DELETE', `/v1/lines/${lineId}`).catch(() => {})
      })
      return
    }
    await this.runSerialized(async () => {
      if (!this.entries.delete(lineId)) return
      await this.flushConfig()
    })
  }

  async waitIdle(): Promise<void> {
    await Promise.allSettled([this.configQueue, ...this.lineQueues.values()])
  }
}
