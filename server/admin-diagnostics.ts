import { z } from 'zod'
import {
  adminDiagnosticSchema,
  adminDiagnosticsSchema,
  type AdminDiagnosticData,
  type AdminDiagnosticsData,
} from '../src/lib/admin-diagnostics.ts'
import { switchReasons } from '../src/lib/admin-cache.ts'
import { monitorRanges, monitorWindowMs, upstreamIdPattern } from '../src/lib/admin-monitor.ts'
import {
  diagnosticReasons,
  diagnosticRetentionMs,
  diagnosticStepsSchema,
} from '../src/lib/diagnostic-events.ts'
import { adminPage, adminPageSize, adminUserId, maskEmail } from './admin-common.ts'
import { idField, requireThat } from './config.ts'
import type { Store } from './store.ts'

const detailQuery = z.strictObject({ requestId: idField })
const listQuery = z.strictObject({
  requestId: idField.optional(),
  userId: adminUserId.optional(),
  range: z.enum(monitorRanges).default('24h'),
  scope: z.enum(['api', 'chatgpt']).optional(),
  source: z.enum(['gateway', 'benchmark']).optional(),
  view: z.enum(['inference', 'health']).optional(),
  upstreamId: z.string().regex(upstreamIdPattern).optional(),
  model: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9._:/-]{1,200}$/)
    .optional(),
  status: z.union([z.int().min(100).max(599), z.enum(['success', 'failed'])]).optional(),
  reason: z.enum(diagnosticReasons).optional(),
  switchReason: z.enum(switchReasons).optional(),
  page: adminPage,
})

// 只读请求当时的路由快照。用户邮箱仅用于脱敏展示，未通过鉴权的请求没有关联用户。
const summary = `id, owner AS userId, (SELECT email FROM users WHERE users.id=r.owner) AS email,
  source, scope, stream, model, targetModel, upstreamId, time, duration, ttft, status, reason,
  (SELECT count(*) FROM gateway_attempts WHERE requestId=r.id) AS attemptCount`
const usage = `CASE WHEN metered THEN input END AS input,
  CASE WHEN metered THEN output END AS output,
  CASE WHEN metered AND cacheInput>0 THEN cached END AS cached,
  CASE WHEN metered AND cacheInput>0 THEN cacheInput END AS cacheInput`
type Row = Omit<AdminDiagnosticsData['items'][number], 'stream'> & { stream: number }
type DetailRow = Omit<AdminDiagnosticData, 'steps' | 'attempts' | 'stream'> & {
  stream: number
  steps: string
}
type AttemptRow = Omit<AdminDiagnosticData['attempts'][number], 'health'> & { health: number }
function present<T extends Row>({ stream, email, ...fields }: T) {
  return { ...fields, stream: !!stream, email: email ? maskEmail(email) : null }
}

export function adminDiagnostics(db: Store, input: unknown): AdminDiagnosticsData {
  const query = listQuery.parse(input)
  const { userId, model, status } = query
  const now = Date.now()
  const since = now - monitorWindowMs[query.range]
  const byAttempt = query.view === 'health'
  const filters = ['time BETWEEN ? AND ?']
  const args: (string | number)[] = [byAttempt ? now - diagnosticRetentionMs : since, now]
  if (query.view === 'inference')
    filters.push("endpoint IN ('/v1/responses','/v1/responses/compact')")
  // 健康视图按尝试开始时间和单次结果筛选。同一请求可有多次相同失败，列表只保留一行。
  const matches = byAttempt ? ['health=1', 'time BETWEEN ? AND ?'] : filters
  if (byAttempt) args.push(since, now)
  for (const column of ['upstreamId', 'reason'] as const) {
    const value = query[column]
    if (value) {
      matches.push(column + '=?')
      args.push(value)
    }
  }
  if (byAttempt)
    filters.push(
      'id IN (SELECT requestId FROM gateway_attempts WHERE ' + matches.join(' AND ') + ')',
    )
  if (userId) {
    requireThat(db.one('SELECT 1 FROM users WHERE id=?', userId), 404, '未找到此用户')
    filters.push('owner=?')
    args.push(userId)
  }
  if (query.switchReason) {
    // 切换原因属于转入账号的尝试，最终请求可能已成功。每个请求仍只返回一行。
    filters.push(
      'accountChanges>0 AND EXISTS(SELECT 1 FROM gateway_attempts a WHERE a.requestId=r.id AND a.switchReason=?)',
    )
    args.push(query.switchReason)
  }
  if (query.requestId) {
    filters.push('id=?')
    args.push(query.requestId)
  }
  for (const column of ['scope', 'source'] as const) {
    const value = query[column]
    if (value) {
      filters.push(column + '=?')
      args.push(value)
    }
  }
  if (model) {
    filters.push('(instr(lower(model), ?)>0 OR instr(lower(targetModel), ?)>0)')
    args.push(model.toLowerCase(), model.toLowerCase())
  }
  if (typeof status === 'number') {
    filters.push('status=?')
    args.push(status)
  } else if (status) {
    // 流式请求可能已经写出 200 响应头，仍需以最终结果判定是否成功。
    filters.push(status === 'success' ? "reason='ok'" : "reason<>'ok'")
  }
  const where = filters.join(' AND ')
  const { total } = db.one<{ total: number }>(
    `SELECT count(*) AS total FROM gateway_requests r WHERE ${where}`,
    ...args,
  )!
  const pageSize = adminPageSize
  const page = Math.min(query.page, Math.max(1, Math.ceil(total / pageSize)))
  const items = db
    .all<Row>(
      `SELECT ${summary} FROM gateway_requests r WHERE ${where}
       ORDER BY time DESC, rowid DESC LIMIT ? OFFSET ?`,
      ...args,
      pageSize,
      (page - 1) * pageSize,
    )
    .map(present)
  return adminDiagnosticsSchema.parse({ userId: userId ?? null, items, total, pageSize, page })
}

function readSteps(raw: string) {
  try {
    const result = diagnosticStepsSchema.safeParse(JSON.parse(raw))
    return result.success ? result.data : []
  } catch {
    return []
  }
}

export function adminDiagnostic(db: Store, input: unknown): AdminDiagnosticData {
  const { requestId } = detailQuery.parse(input)
  const now = Date.now()
  const row = db.one<DetailRow>(
    `SELECT ${summary}, endpoint, keyPrefix, channelId, steps, ${usage}
       FROM gateway_requests r WHERE id=? AND time BETWEEN ? AND ?`,
    requestId,
    now - diagnosticRetentionMs,
    now,
  )
  requireThat(row, 404, '没有找到该请求，请核对编号和时间。诊断记录仅保留 7 天。')
  // 按最近一次尝试倒序取样，再按实际顺序展示，保证包含最终结果。
  const attempts = db
    .all<AttemptRow>(
      `SELECT seq, accountPrefix, upstreamId, model, health, outlet, switchReason, time, duration, ttft, status, reason, ${usage}
       FROM gateway_attempts WHERE requestId=? ORDER BY seq DESC LIMIT 50`,
      requestId,
    )
    .reverse()
    .map((item) => ({ ...item, health: !!item.health }))
  return adminDiagnosticSchema.parse({ ...present(row), steps: readSteps(row.steps), attempts })
}
