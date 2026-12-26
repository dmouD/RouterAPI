import { requireThat, type Config } from './config.ts'
import type { EgressRuntime } from './proxy/types.ts'
import { storedLine, type LineRow } from './repository.ts'
import type { Store } from './store.ts'
import { checkExit } from './transport.ts'

const batchSize = 8
const concurrency = 4
const superseded = '该出口的检测已取消或更新，请刷新后重试'

export class LineHealth {
  private db: Store
  private config: Config
  private egress: EgressRuntime
  private active = new Map<string, { automatic: boolean; controller: AbortController }>()
  private round?: Promise<void>
  private closed = false

  constructor(db: Store, config: Config, egress: EgressRuntime) {
    this.db = db
    this.config = config
    this.egress = egress
  }

  cancel(id: string) {
    this.active.get(id)?.controller.abort()
  }

  setInterval(line: LineRow, minutes: number) {
    this.db.run(
      'UPDATE lines SET intervalMinutes=? WHERE owner=? AND id=?',
      minutes,
      line.owner,
      line.id,
    )
    if (minutes !== line.intervalMinutes && this.active.get(line.id)?.automatic)
      this.cancel(line.id)
  }

  async check(line: LineRow, automatic = false) {
    requireThat(!this.closed, 503, '线路检测已停止')
    const { id, owner, checkedAt, intervalMinutes } = line
    // 手动复检和授权时的复检优先，旧请求的中断不计为代理故障。
    if (!automatic) this.cancel(id)
    const controller = new AbortController()
    this.active.set(id, { automatic, controller })
    const guard = 'owner=? AND id=? AND checkedAt=? AND intervalMinutes=COALESCE(?,intervalMinutes)'
    const version = [owner, id, checkedAt, automatic ? intervalMinutes : null] as const
    try {
      let check
      let lease
      try {
        lease = await this.egress.acquire(storedLine(this.db, line), {
          signal: controller.signal,
        })
        check = await checkExit(this.config, lease, controller.signal)
      } catch (error) {
        requireThat(!controller.signal.aborted, 409, superseded)
        this.db.run(
          `UPDATE lines SET healthy=0,checkedAt=?,failures=failures+1 WHERE ${guard}`,
          Date.now(),
          ...version,
        )
        throw error
      } finally {
        lease?.release()
      }
      requireThat(!controller.signal.aborted, 409, superseded)
      const changed = this.db.run(
        `UPDATE lines SET
          previousIp=CASE WHEN exitIp<>? THEN exitIp ELSE previousIp END,
          changedAt=CASE WHEN exitIp<>? THEN ? ELSE changedAt END,
          exitIp=?,country=?,checkedAt=?,latency=?,healthy=1,failures=0
          WHERE ${guard}`,
        check.exitIp,
        check.exitIp,
        check.checkedAt,
        check.exitIp,
        check.country,
        check.checkedAt,
        check.latency,
        ...version,
      )
      requireThat(changed, 409, superseded)
      return check
    } finally {
      if (this.active.get(id)?.controller === controller) this.active.delete(id)
    }
  }

  private async run(now: number) {
    const due = this.db.all<Pick<LineRow, 'owner' | 'id' | 'checkedAt' | 'intervalMinutes'>>(
      `SELECT owner,id,checkedAt,intervalMinutes FROM lines
       WHERE intervalMinutes>0 AND checkedAt+intervalMinutes*60000<=?
       ORDER BY checkedAt+intervalMinutes*60000,id LIMIT ?`,
      now,
      batchSize,
    )
    while (due.length && !this.closed) {
      await Promise.allSettled(
        due.splice(0, concurrency).map((row) => {
          if (this.active.has(row.id)) return
          // 排队期间线路可能被删除、改了周期或已被手动复检。
          const line = this.db.one<LineRow>(
            'SELECT * FROM lines WHERE owner=? AND id=? AND checkedAt=? AND intervalMinutes=?',
            row.owner,
            row.id,
            row.checkedAt,
            row.intervalMinutes,
          )
          if (line) return this.check(line, true)
        }),
      )
    }
  }

  async tick(now: number) {
    if (!this.closed && !this.round)
      this.round = this.run(now).finally(() => {
        this.round = undefined
      })
    return this.round
  }

  close() {
    this.closed = true
    for (const { controller } of this.active.values()) controller.abort()
    return this.round
  }
}
