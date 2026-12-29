import { z } from 'zod'
import {
  adminUser,
  adminUsers,
  type AdminUser,
  type AdminUserSummary,
} from '../src/lib/admin-users.ts'
import {
  adminCacheReported,
  adminPage,
  adminPageSize,
  adminUserId,
  maskEmail,
} from './admin-common.ts'
import { hour, requireThat } from './config.ts'
import { adminRoleSql } from './admin-permissions.ts'
import type { Store } from './store.ts'

const filters = z.strictObject({
  page: adminPage,
  query: z.string().trim().max(254).toLowerCase().default(''),
  role: z.enum(['all', 'admin', 'user']).default('all'),
  joined: z.enum(['all', '7d', '30d']).default('all'),
  activity: z.enum(['all', 'today', 'never']).default('all'),
})

type Row = Omit<AdminUserSummary, 'admin'>

function summaries(
  db: Store,
  where: string,
  args: (string | number)[],
  now: number,
  offset: number,
  showUsage: boolean,
) {
  const usageFields = showUsage
    ? `,
       (SELECT max(time) FROM usage WHERE owner=u.id AND time<=?) AS lastCall,
       count(g.time) AS todayRequests,coalesce(sum(input+output),0) AS todayTokens,
       coalesce(sum(cached) FILTER (WHERE ${adminCacheReported}),0) AS cached,
       coalesce(sum(input) FILTER (WHERE ${adminCacheReported}),0) AS cacheInput`
    : ''
  const usageJoin = showUsage
    ? 'LEFT JOIN usage g ON g.owner=u.id AND g.time BETWEEN ? AND ? GROUP BY u.id'
    : ''
  // 先选出当前页，再沿 usage(owner,time) 统计当天请求。最近一次调用独立查询，不受当天范围影响。
  return db
    .all<Row>(
      `WITH chosen AS (
       SELECT id,email,${adminRoleSql} AS role,joined,lastLogin FROM users u ${where}
       ORDER BY joined DESC,id DESC LIMIT ? OFFSET ?
     )
     SELECT u.id,u.email,u.role,u.joined,u.lastLogin,
       (SELECT count(*) FROM accounts WHERE owner=u.id) AS accountCount,
       (SELECT count(*) FROM chatgpt_profiles WHERE owner=u.id) AS profileCount
       ${usageFields}
     FROM chosen u ${usageJoin} ORDER BY u.joined DESC,u.id DESC`,
      now,
      ...args,
      adminPageSize,
      offset,
      ...(showUsage ? [now, new Date(now).setHours(0, 0, 0, 0), now] : []),
    )
    .map((row) => ({ ...row, admin: row.role !== 'user', email: maskEmail(row.email) }))
}

export function listAdminUsers(db: Store, input: unknown, showUsage: boolean) {
  const { page: requested, query, role, joined, activity } = filters.parse(input)
  requireThat(showUsage || activity === 'all', 403, '没有按调用情况筛选用户的权限')
  const now = Date.now()
  const conditions: string[] = []
  const args: (number | string)[] = []
  if (query) {
    // 邮箱只允许精确匹配。ID 允许片段，输入中的 % 和 _ 不作为通配符。
    conditions.push(query.includes('@') ? 'u.email=?' : 'instr(u.id,?)>0')
    args.push(query)
  }
  if (role !== 'all') {
    conditions.push(`(${adminRoleSql}) ${role === 'admin' ? '<>' : '='} 'user'`)
    args.push(now)
  }
  if (joined !== 'all') {
    conditions.push('u.joined BETWEEN ? AND ?')
    args.push(now - (joined === '7d' ? 7 : 30) * 24 * hour, now)
  }
  if (activity === 'today') {
    conditions.push('EXISTS (SELECT 1 FROM usage WHERE owner=u.id AND time BETWEEN ? AND ?)')
    args.push(new Date(now).setHours(0, 0, 0, 0), now)
  } else if (activity === 'never') {
    conditions.push('NOT EXISTS (SELECT 1 FROM usage WHERE owner=u.id AND time<=?)')
    args.push(now)
  }
  const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : ''
  const total = db.one<{ total: number }>(
    'SELECT count(*) AS total FROM users u ' + where,
    ...args,
  )!.total
  const page = Math.min(requested, Math.max(1, Math.ceil(total / adminPageSize)))
  return adminUsers.parse({
    items: summaries(db, where, args, now, (page - 1) * adminPageSize, showUsage),
    page,
    pageSize: adminPageSize,
    total,
  })
}

function scopedCounts(db: Store, userId: string, table: 'channels' | 'keys') {
  const flag = table === 'channels' ? 'enabled' : 'active'
  return db.one<AdminUser['channels']>(
    `SELECT count(*) FILTER (WHERE scope='api') AS api,
       count(*) FILTER (WHERE scope='api' AND ${flag}=1) AS activeApi,
       count(*) FILTER (WHERE scope='chatgpt') AS plan,
       count(*) FILTER (WHERE scope='chatgpt' AND ${flag}=1) AS activePlan
     FROM ${table} WHERE owner=?`,
    userId,
  )
}

export function adminUserDetail(
  db: Store,
  input: unknown,
  showUsage: boolean,
  showInvitations: boolean,
) {
  const { userId } = z.strictObject({ userId: adminUserId }).parse(input)
  const now = Date.now()
  const [user] = summaries(db, 'WHERE u.id=?', [userId], now, 0, showUsage)
  requireThat(user, 404, '未找到该用户')
  // 只汇总数据库内的状态，不解密账号、读取密钥或触发上游检查。
  const info = db.one<{
    totp: number
    sessions: number
    source: AdminUser['source']
    inviterId: string | null
    invited: number
    activated: number
  }>(
    `SELECT u.totp IS NOT NULL AS totp, u.inviter AS inviterId,
       CASE WHEN u.inviter IS NOT NULL THEN 'invite'
         WHEN EXISTS (SELECT 1 FROM codes WHERE usedBy=u.id) THEN 'cdk'
         WHEN u.admin AND u.rowid=(SELECT min(rowid) FROM users) THEN 'initial'
         ELSE 'unknown' END AS source,
       (SELECT count(*) FROM sessions WHERE owner=u.id AND expires>?) AS sessions,
       (SELECT count(*) FROM users WHERE inviter=u.id) AS invited,
       (SELECT count(*) FROM users WHERE inviter=u.id AND activated=1) AS activated
     FROM users u WHERE u.id=?`,
    now,
    userId,
  )!
  return adminUser.parse({
    ...user,
    source: info.source,
    sessions: info.sessions,
    ...(showInvitations
      ? { inviterId: info.inviterId, invited: info.invited, activated: info.activated }
      : {}),
    totp: !!info.totp,
    accounts: db.one<AdminUser['accounts']>(
      `SELECT count(*) FILTER (WHERE status='正常' AND cooldown<=?) AS normal,
        count(*) FILTER (WHERE status='已暂停') AS paused
       FROM accounts WHERE owner=?`,
      now,
      userId,
    ),
    profiles: db.one<AdminUser['profiles']>(
      'SELECT count(*) AS pooled,count(*) FILTER (WHERE paused<>0) AS paused FROM chatgpt_pool WHERE owner=?',
      userId,
    ),
    management: db.one<AdminUser['management']>(
      `SELECT count(*) AS linked,count(*) FILTER (WHERE error<>'') AS failed,
        max(checkedAt) FILTER (WHERE checkedAt>0 AND checkedAt<=?) AS lastSync
       FROM chatgpt_management WHERE owner=?`,
      now,
      userId,
    ),
    lines: db.one<AdminUser['lines']>(
      'SELECT count(*) AS total,count(*) FILTER (WHERE healthy=1) AS healthy FROM lines WHERE owner=?',
      userId,
    ),
    channels: scopedCounts(db, userId, 'channels'),
    keys: scopedCounts(db, userId, 'keys'),
  })
}
