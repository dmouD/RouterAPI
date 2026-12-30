import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { parentPort, workerData } from 'node:worker_threads'
import { z } from 'zod'
import { monitorRanges, upstreamIdPattern } from '../src/lib/admin-monitor.ts'
import { snapshot } from './monitor-stats.ts'

const job = z.strictObject({
  key: z.string(),
  range: z.enum(monitorRanges),
  upstreamId: z.string().regex(upstreamIdPattern).optional(),
  now: z.int().nonnegative(),
})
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
  const { key, range, upstreamId, now } = job.parse(message)
  conn.exec('BEGIN')
  try {
    const data = snapshot(reader, range, upstreamId, now)
    port.postMessage({ key, data })
  } finally {
    conn.exec('ROLLBACK')
  }
})
