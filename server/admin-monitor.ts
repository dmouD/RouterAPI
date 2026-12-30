import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { z } from 'zod'
import {
  adminMonitorSchema,
  monitorRanges,
  monitorSnapshotMs,
  monitorThresholds,
  upstreamIdPattern,
  type AdminMonitorData,
  type MonitorMetrics,
  type MonitorRange,
  type MonitorUpstream,
} from '../src/lib/admin-monitor.ts'
import { adminCacheSchema, cacheScopes, type CacheScope } from '../src/lib/admin-cache.ts'
import type { AlertRule } from '../src/lib/admin-alerts.ts'
import type { CacheSnapshot } from './cache-stats.ts'
import type { AlertSamples } from './alert-samples.ts'
import { Problem, requireThat, type Config } from './config.ts'
import { empty, type MonitorSnapshot } from './monitor-stats.ts'
import type { Store } from './store.ts'
import { upstreamOptions } from './upstreams.ts'

const monitorQuery = z.strictObject({
  range: z.enum(monitorRanges).default('15m'),
  upstreamId: z.string().regex(upstreamIdPattern).optional(),
})

function grade({ requests, successes }: MonitorMetrics): MonitorUpstream['health'] {
  if (!requests) return 'none'
  if (requests < monitorThresholds.samples) return 'low'
  if (successes * 100 >= requests * monitorThresholds.healthy) return 'healthy'
  return successes * 100 >= requests * monitorThresholds.degraded ? 'degraded' : 'unhealthy'
}

type Snapshot = MonitorSnapshot | CacheSnapshot | AlertSamples
type Query =
  | { kind: 'cache'; scope: CacheScope; range: MonitorRange }
  | { kind: 'monitor'; upstreamId?: string; range: MonitorRange }
  | { kind: 'alerts'; rules: AlertRule[] }
type Waiter = { resolve: (data: Snapshot) => void; reject: (reason: unknown) => void }
type Traffic = { inFlight: number; upstreams: Map<string, number> }

// 监控、缓存分析与告警共用一个只读工作线程，避免大窗口排序阻塞网关和流式输出。
// 相同筛选共用未完成的查询。只缓存汇总数据，不缓存权限、配置和当前并发。
export class AdminMonitor {
  private cache = new Map<string, MonitorSnapshot | CacheSnapshot>()
  private pending = new Map<string, Waiter[]>()
  private worker?: Worker
  private closed = false
  private db: Store
  private config: Config

  constructor(db: Store, config: Config) {
    this.db = db
    this.config = config
  }

  private reader() {
    if (this.worker) return this.worker
    const worker = new Worker(new URL('./monitor-worker.ts', import.meta.url), {
      workerData: join(this.config.directory, 'workspace.db'),
      execArgv: ['--experimental-strip-types'],
      env: {},
    })
    worker.on('message', ({ key, data }: { key: string; data: Snapshot }) => {
      const waiting = this.pending.get(key)
      if (!waiting || worker !== this.worker) return
      this.pending.delete(key)
      const attempts =
        'bySource' in data
          ? Array.from(data.bySource.values()).reduce((sum, row) => sum + row.requests, 0)
          : 0
      if (!('signals' in data) && Math.max(data.totals.requests, attempts) >= 1000) {
        const oldest = this.cache.keys().next()
        if (this.cache.size >= 8 && !oldest.done) this.cache.delete(oldest.value)
        this.cache.set(key, data)
      }
      for (const waiter of waiting) waiter.resolve(data)
    })
    const clear = () => {
      if (this.worker !== worker) return
      this.worker = undefined
      for (const waiting of this.pending.values())
        for (const waiter of waiting)
          waiter.reject(new Problem(503, '暂时无法读取运行监控，请稍后重试'))
      this.pending.clear()
    }
    worker.once('error', clear)
    worker.once('exit', clear)
    this.worker = worker
    return worker
  }

  private async history(query: Query, now = Date.now()) {
    requireThat(!this.closed, 503, '实例正在关闭')
    const key = JSON.stringify(query)
    const last = this.cache.get(key)
    if (
      last &&
      query.kind !== 'alerts' &&
      last.now <= now &&
      now - last.now < monitorSnapshotMs[query.range]
    )
      return last
    this.cache.delete(key)
    return new Promise<Snapshot>((resolve, reject) => {
      const waiting = this.pending.get(key)
      if (waiting) {
        waiting.push({ resolve, reject })
        return
      }
      requireThat(this.pending.size < 8, 503, '正在汇总其他时段，请稍后重试')
      this.reader().postMessage({ key, now, ...query })
      this.pending.set(key, [{ resolve, reject }])
    })
  }

  async readCache(input: unknown, active: (scope: CacheScope) => number) {
    const { range, scope } = z
      .strictObject({
        range: z.enum(monitorRanges).default('24h'),
        scope: z.enum(cacheScopes).default('all'),
      })
      .parse(input)
    const result = await this.history({ kind: 'cache', range, scope })
    requireThat('reasons' in result, 503, '暂时无法读取缓存分析')
    return adminCacheSchema.parse({ ...result, range, scope, active: active(scope) })
  }

  async readAlerts(rules: AlertRule[], now: number) {
    const result = await this.history({ kind: 'alerts', rules }, now)
    requireThat('signals' in result, 503, '暂时无法汇总告警数据')
    return result.signals
  }

  async close() {
    this.closed = true
    this.cache.clear()
    const worker = this.worker
    if (!worker) return
    await new Promise<void>((resolve) => {
      worker.once('exit', () => resolve())
      worker.postMessage(null)
    })
  }

  async read(input: unknown, traffic: () => Traffic): Promise<AdminMonitorData> {
    const { range, upstreamId } = monitorQuery.parse(input)
    if (upstreamId && upstreamId !== 'chatgpt')
      requireThat(
        upstreamOptions(this.config, this.db).some((s) => s.id === upstreamId),
        404,
        '未找到此上游',
      )
    const result = await this.history({ kind: 'monitor', range, upstreamId })
    requireThat('bySource' in result, 503, '暂时无法读取运行监控')
    const { bySource, ...data } = result
    const live = traffic()
    const sources = upstreamOptions(this.config, this.db).map((item) => ({
      id: item.id,
      name: item.name,
      enabled: 'enabled' in item ? item.enabled : true,
    }))
    sources.push({ id: 'chatgpt', name: 'ChatGPT 官方套餐', enabled: true })
    if (upstreamId)
      requireThat(
        sources.some((item) => item.id === upstreamId),
        404,
        '未找到此上游',
      )
    return adminMonitorSchema.parse({
      ...data,
      range,
      upstreamId: upstreamId ?? null,
      inFlight: upstreamId ? (live.upstreams.get(upstreamId) ?? 0) : live.inFlight,
      upstreams: sources.map((source) => {
        const summary = bySource.get(source.id) ?? empty
        return {
          ...source,
          ...summary,
          inFlight: live.upstreams.get(source.id) ?? 0,
          health: grade(summary),
        }
      }),
    })
  }
}
