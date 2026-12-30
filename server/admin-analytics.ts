import { z } from 'zod'
import {
  adminOverviewSchema,
  adminRanges,
  adminRequestsSchema,
  adminUsageSchema,
  type AdminMetrics,
  type AdminOverviewData,
  type AdminRequestsData,
  type AdminUsageData,
} from '../src/lib/admin-analytics.ts'
import {
  adminCacheReported,
  adminPage,
  adminPageSize,
  adminUserId,
  maskEmail,
} from './admin-common.ts'
import { hour, requireThat } from './config.ts'
import { diagnosticRetentionMs } from '../src/lib/diagnostic-events.ts'
import type { Store } from './store.ts'

const overviewQuery = z.strictObject({})
const usageQuery = z.strictObject({
  userId: adminUserId.optional(),
  range: z.enum(adminRanges).default('24h'),
  scope: z.enum(['api', 'chatgpt']).optional(),
})
const requestsQuery = usageQuery.extend({
  page: adminPage,
  model: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9._:/-]{1,200}$/)
    .optional(),
  status: z.union([z.int().min(100).max(599), z.enum(['success', 'failed'])]).optional(),
})

// 与 isPlanTask 相同，按发生时的请求类别区分套餐，不能从用户当前的密钥、渠道反推。
const plan = "(task GLOB 'ChatGPT *')"
const success = '(status BETWEEN 200 AND 299)'
const metrics = `
  count(*) AS requests,
  count(*) FILTER (WHERE ${success}) AS successes,
  coalesce(sum(input), 0) AS input, coalesce(sum(output), 0) AS output,
  coalesce(sum(cached) FILTER (WHERE ${adminCacheReported}), 0) AS cached,
  coalesce(sum(input) FILTER (WHERE ${adminCacheReported}), 0) AS cacheInput,
  round(avg(duration)) AS averageMs,
  sum(cost) FILTER (WHERE NOT ${plan}) AS knownCost,
  count(*) FILTER (WHERE NOT ${plan} AND cost IS NULL) AS unpricedRequests,
  count(*) FILTER (WHERE ${plan}) AS planRequests`

function masked<T extends { email: string }>(row: T) {
  return { ...row, email: maskEmail(row.email) }
}

function midnight(now: number) {
  return new Date(now).setHours(0, 0, 0, 0)
}

export function adminOverview(
  db: Store,
  input: unknown,
  inFlight: number,
  showLeaders: boolean,
): AdminOverviewData {
  overviewQuery.parse(input)
  const now = Date.now()
  const start = midnight(now)
  const counts = db.one<
    Pick<AdminOverviewData, 'totalUsers' | 'newUsers' | 'apiAccounts' | 'planAccounts'>
  >(
    `SELECT count(*) AS totalUsers, count(*) FILTER (WHERE joined BETWEEN ? AND ?) AS newUsers,
      (SELECT count(*) FROM accounts) AS apiAccounts,
      (SELECT count(*) FROM chatgpt_profiles) AS planAccounts FROM users`,
    start,
    now,
  )!
  const { activeUsers, ...today } = db.one<AdminMetrics & { activeUsers: number }>(
    `SELECT count(DISTINCT owner) AS activeUsers, ${metrics} FROM usage WHERE time BETWEEN ? AND ?`,
    start,
    now,
  )!
  const topUsers = !showLeaders
    ? []
    : db
        .all<AdminOverviewData['topUsers'][number]>(
          `SELECT owner AS userId, email, requests, tokens FROM (
      SELECT owner, count(*) AS requests, sum(input + output) AS tokens FROM usage
      WHERE time BETWEEN ? AND ? GROUP BY owner ORDER BY tokens DESC, owner LIMIT 5
    ) JOIN users ON users.id=owner ORDER BY tokens DESC, owner`,
          start,
          now,
        )
        .map(masked)

  // 近 24 小时的滑动窗口与「今日」不同，空时段也占一格。恰好在 now 的记录归入最后一格。
  const since = now - 24 * hour
  const trend = Array.from({ length: 24 }, (_, i) => ({
    time: since + i * hour,
    requests: 0,
    tokens: 0,
    failures: 0,
  }))
  for (const row of db.all<{ bucket: number; requests: number; tokens: number; failures: number }>(
    `SELECT min(23, CAST((time - ?) / ? AS INTEGER)) AS bucket,
      count(*) AS requests, sum(input + output) AS tokens, count(*) FILTER (WHERE NOT ${success}) AS failures
      FROM usage WHERE time BETWEEN ? AND ? GROUP BY bucket`,
    since,
    hour,
    since,
    now,
  )) {
    trend[row.bucket] = {
      time: trend[row.bucket].time,
      requests: row.requests,
      tokens: row.tokens,
      failures: row.failures,
    }
  }
  return adminOverviewSchema.parse({
    now,
    ...counts,
    activeUsers,
    inFlight,
    today,
    trend,
    topUsers,
  })
}

type Query = z.infer<typeof usageQuery> & Pick<z.infer<typeof requestsQuery>, 'status' | 'model'>

function selection(db: Store, { userId, range, scope, status, model }: Query) {
  const now = Date.now()
  const start = {
    today: midnight(now),
    '24h': now - 24 * hour,
    '7d': now - 7 * 24 * hour,
    '30d': now - 30 * 24 * hour,
    all: 0,
  }[range]
  const filters = ['time BETWEEN ? AND ?']
  const args: (string | number)[] = [start, now]
  let email: string | null = null
  if (userId) {
    const target = db.one<{ email: string }>('SELECT email FROM users WHERE id=?', userId)
    requireThat(target, 404, '未找到此用户')
    email = maskEmail(target.email)
    filters.push('owner=?')
    args.push(userId)
  }
  if (scope) filters.push(scope === 'chatgpt' ? plan : 'NOT ' + plan)
  if (model) {
    filters.push('instr(lower(model), ?) > 0')
    args.push(model.toLowerCase())
  }
  if (typeof status === 'number') {
    filters.push('status=?')
    args.push(status)
  } else if (status) filters.push(status === 'success' ? success : 'NOT ' + success)
  return { target: { userId: userId ?? null, email }, where: filters.join(' AND '), args }
}

export function adminUsage(db: Store, input: unknown): AdminUsageData {
  const { target, where, args } = selection(db, usageQuery.parse(input))
  const totals = db.one<AdminMetrics>(`SELECT ${metrics} FROM usage WHERE ${where}`, ...args)!
  const models = db.all<AdminUsageData['models'][number]>(
    `SELECT model, ${metrics} FROM usage WHERE ${where}
      GROUP BY model ORDER BY sum(input + output) DESC, requests DESC, model LIMIT 10`,
    ...args,
  )
  // 渠道 ID 仅在用户内唯一，历史数据也不关联当前名称或账号。
  const channels = db
    .all<AdminUsageData['channels'][number]>(
      `SELECT owner AS userId, (SELECT email FROM users WHERE users.id=usage.owner) AS email, channelId, ${metrics}
      FROM usage WHERE ${where} GROUP BY owner, channelId
      ORDER BY sum(input + output) DESC, requests DESC, owner, channelId LIMIT 10`,
      ...args,
    )
    .map(masked)
  // 工作空间密钥使用 32 位十六进制 ID。排除质检和本机对话等固定来源，
  // 仅按用户查看，保留已删除密钥的历史用量。分组用完整 ID，查询结果只含短编号。
  const keys = target.userId
    ? db.all<AdminUsageData['keys'][number]>(
        `SELECT substr(keyId, 1, 8) AS keyPrefix, ${metrics} FROM usage WHERE ${where}
          AND length(keyId)=32 AND instr(keyId,char(0))=0 AND keyId NOT GLOB '*[^0-9a-f]*'
          GROUP BY keyId ORDER BY requests DESC, keyId LIMIT 10`,
        ...args,
      )
    : []
  const statuses = db.all<AdminUsageData['statuses'][number]>(
    `SELECT status, count(*) AS requests FROM usage WHERE ${where}
      GROUP BY status ORDER BY requests DESC, status LIMIT 10`,
    ...args,
  )
  return adminUsageSchema.parse({ ...target, totals, models, channels, keys, statuses })
}

export function adminRequests(db: Store, input: unknown, diagnostics = false): AdminRequestsData {
  const query = requestsQuery.parse(input)
  const { target, where, args } = selection(db, query)
  const { total } = db.one<{ total: number }>(
    `SELECT count(*) AS total FROM usage WHERE ${where}`,
    ...args,
  )!
  const pageSize = adminPageSize
  const page = Math.min(query.page, Math.max(1, Math.ceil(total / pageSize)))
  // 只为另有诊断权限的调用者关联仍在保留期内的请求，旧记录不反推当时的上游。
  const link = diagnostics
    ? `,(SELECT a.requestId FROM gateway_attempts a
    JOIN gateway_requests r ON r.id=a.requestId
    WHERE a.usageId=usage.id AND r.owner=usage.owner AND r.time>=?) AS diagnosticId`
    : ''
  type Item = AdminRequestsData['items'][number]
  const items = db
    .all<Omit<Item, 'stream'> & { stream: number }>(
      `SELECT id, owner AS userId, (SELECT email FROM users WHERE users.id=usage.owner) AS email,
      channelId, model, CASE WHEN ${plan} THEN 'chatgpt' ELSE 'api' END AS scope,
      time, duration, status, input, output, stream,
      CASE WHEN ${adminCacheReported} THEN cached END AS cached,
      CASE WHEN NOT ${plan} THEN cost END AS cost${link}
      FROM usage WHERE ${where} ORDER BY time DESC, rowid DESC LIMIT ? OFFSET ?`,
      ...(diagnostics ? [Date.now() - diagnosticRetentionMs] : []),
      ...args,
      pageSize,
      (page - 1) * pageSize,
    )
    .map((row) => ({ ...masked(row), stream: !!row.stream }))
  return adminRequestsSchema.parse({ ...target, page, pageSize, total, items })
}
