import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { parentPort, workerData } from 'node:worker_threads'
import { z } from 'zod'
import { monitorRanges, upstreamIdPattern } from '../src/lib/admin-monitor.ts'
import { cacheScopes } from '../src/lib/admin-cache.ts'
import { alertRulesSchema } from '../src/lib/admin-alerts.ts'
import { alertSamples } from './alert-samples.ts'
import { cacheSnapshot } from './cache-stats.ts'
import { snapshot } from './monitor-stats.ts'

const base = { key: z.string(), now: z.int().nonnegative() }
const job = z.discriminatedUnion('kind', [
  z.strictObject({
    ...base,
    kind: z.literal('monitor'),
    range: z.enum(monitorRanges),
    upstreamId: z.string().regex(upstreamIdPattern).optional(),
  }),
  z.strictObject({
    ...base,
    kind: z.literal('cache'),
    range: z.enum(monitorRanges),
    scope: z.enum(cacheScopes),
  }),
  z.strictObject({ ...base, kind: z.literal('alerts'), rules: z.unknown() }),
])
const port = parentPort
if (!port || typeof workerData !== 'string') throw new Error('缺少运行监控参数')
// 不加载 Store，避免建表、读取主密钥或触发迁移。WAL 允许在一个只读快照内完成所有分组。
const conn = new DatabaseSync(workerData, { readOnly: true })
conn.exec('PRAGMA busy_timeout=5000')
const reader = {
  one<T>(sql: string, ...args: SQLInputValue[]) {
    return conn.prepare(sql).get(...args) as T | undefined
  },
  all<T>(sql: string, ...args: SQLInputValue[]) {
    return conn.prepare(sql).all(...args) as T[]
  },
}
port.on('message', (message: unknown) => {
  if (message === null) {
    conn.close()
    port.close()
    return
  }
  const query = job.parse(message)
  const { key, now } = query
  conn.exec('BEGIN')
  try {
    const data =
      query.kind === 'monitor'
        ? snapshot(reader, query.range, query.upstreamId, now)
        : query.kind === 'cache'
          ? cacheSnapshot(reader, query.range, query.scope, now)
          : alertSamples(reader, alertRulesSchema.parse(query.rules), now)
    port.postMessage({ key, data })
  } finally {
    conn.exec('ROLLBACK')
  }
})
