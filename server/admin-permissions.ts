import { z } from 'zod'
import {
  adminPermissionLabels,
  adminPermissions,
  administratorSchema,
  administratorsSchema,
  normalizeAdminPermissions,
  type AdminAccess,
  type Administrator,
  type AdminRole,
} from '../src/lib/admin-permissions.ts'
import {
  adminPage,
  adminPageSize,
  adminUserId,
  maskEmail,
  recordAdminAction,
} from './admin-common.ts'
import { requireThat } from './config.ts'
import type { Store } from './store.ts'

// 所有引用均以 u 表示 users，绑定同一次查询的当前时间。过期不依赖清理任务。
export const adminRoleSql = `CASE
  WHEN u.admin=1 AND u.id=(SELECT value FROM meta WHERE name='instance-owner') THEN 'owner'
  WHEN EXISTS (SELECT 1 FROM admin_grants g WHERE g.userId=u.id AND g.permissions IS NOT NULL
    AND (g.expires IS NULL OR g.expires>?)) THEN 'admin'
  ELSE 'user' END`

const permissions = z
  .array(z.enum(adminPermissions))
  .min(1)
  .max(adminPermissions.length)
  .refine(
    (values) =>
      new Set(values).size === values.length &&
      normalizeAdminPermissions(values).length === values.length,
  )
  .transform(normalizeAdminPermissions)

type Grant = { role: AdminRole; permissions: string | null; expires: number | null }

export function adminAccess(db: Store, userId: string): AdminAccess {
  const row = db.one<Grant>(
    `SELECT ${adminRoleSql} AS role, g.permissions, g.expires
     FROM users u LEFT JOIN admin_grants g ON g.userId=u.id WHERE u.id=?`,
    Date.now(),
    userId,
  )
  if (row?.role === 'owner') return { role: 'owner', permissions: adminPermissions, expires: null }
  if (row?.role === 'admin' && row.permissions)
    return {
      role: 'admin',
      permissions: permissions.parse(JSON.parse(row.permissions)),
      expires: row.expires,
    }
  return { role: 'user', permissions: [], expires: null }
}

type Member = Grant & {
  id: string
  email: string
  updated: number | null
  version: number | null
  grantedBy: string | null
}
const selectMember = `SELECT u.id,u.email,${adminRoleSql} AS role,
  g.permissions,g.expires,g.updated,g.version,a.email AS grantedBy
  FROM users u LEFT JOIN admin_grants g ON g.userId=u.id LEFT JOIN users a ON a.id=g.actor`

// 仅供超级管理员查看，保留已到期的授权配置，便于核对和重新授权。
function member(row: Member) {
  return administratorSchema.parse({
    id: row.id,
    email: maskEmail(row.email),
    role: row.role,
    permissions:
      row.role === 'owner'
        ? adminPermissions
        : row.permissions
          ? permissions.parse(JSON.parse(row.permissions))
          : [],
    expires: row.expires,
    updated: row.updated,
    version: row.version ?? 0,
    grantedBy: row.grantedBy ? maskEmail(row.grantedBy) : null,
  })
}

function lookup(db: Store, userId: string) {
  const row = db.one<Member>(selectMember + ' WHERE u.id=?', Date.now(), userId)
  requireThat(row, 404, '未找到该用户')
  return member(row)
}

export function administrator(db: Store, actor: string, input: unknown) {
  const { userId } = z.strictObject({ userId: adminUserId }).parse(input)
  const data = lookup(db, userId)
  recordAdminAction(db, actor, 'administrator', userId)
  return data
}

export function administrators(db: Store, actor: string, input: unknown) {
  const { page: requested } = z.strictObject({ page: adminPage }).parse(input)
  const { total } = db.one<{ total: number }>(
    'SELECT count(*)+1 AS total FROM admin_grants WHERE permissions IS NOT NULL',
  )!
  const page = Math.min(requested, Math.ceil(total / adminPageSize))
  const rows = db.all<Member>(
    selectMember +
      ` WHERE u.id=? OR g.permissions IS NOT NULL
      ORDER BY u.id=? DESC,g.updated DESC,u.id LIMIT ? OFFSET ?`,
    Date.now(),
    actor,
    actor,
    adminPageSize,
    (page - 1) * adminPageSize,
  )
  recordAdminAction(db, actor, 'administrators')
  return administratorsSchema.parse({
    items: rows.map(member),
    page,
    pageSize: adminPageSize,
    total,
  })
}

const changeFields = {
  userId: adminUserId,
  version: z.int().nonnegative(),
  reason: z.string().trim().min(1).max(200),
  password: z.string().min(1).max(256),
  otp: z.string().max(6).default(''),
}
const revokeInput = z.strictObject(changeFields)
const grantInput = z.strictObject({
  ...changeFields,
  permissions,
  expires: z.int().positive().max(253402300799999).nullable(),
})

function describe(value: Administrator) {
  if (!value.permissions.length) return '普通用户'
  const scope = value.permissions.map((p) => adminPermissionLabels[p]).join('、')
  const until = value.expires === null ? '永久' : '截至 ' + new Date(value.expires).toISOString()
  return scope + '（' + (value.role === 'user' ? '已到期，' : '') + until + '）'
}

export async function changeAdministrator(
  db: Store,
  actor: string,
  input: unknown,
  revoke: boolean,
  verify: (password: string, otp: string) => Promise<void>,
) {
  const grant = revoke ? null : grantInput.parse(input)
  const change = grant ?? revokeInput.parse(input)
  const { userId, version, reason } = change
  requireThat(userId !== actor, 403, '不能更改超级管理员自己的权限')
  await verify(change.password, change.otp)
  return db.atomic(() => {
    requireThat(adminAccess(db, actor).role === 'owner', 403, '仅超级管理员可修改管理权限')
    const previous = lookup(db, userId)
    requireThat(previous.role !== 'owner', 403, '不能更改超级管理员的权限')
    requireThat(previous.version === version, 409, '权限已变更，请刷新后重新确认')
    const now = Date.now()
    if (grant) {
      requireThat(grant.expires === null || grant.expires > now, 400, '请选择未来的授权到期时间')
      requireThat(
        previous.expires !== grant.expires ||
          JSON.stringify(previous.permissions) !== JSON.stringify(grant.permissions),
        409,
        '权限和有效期未改变',
      )
    } else {
      requireThat(previous.permissions.length, 409, '该用户没有可撤销的授权')
    }
    // 撤销时保留递增版本，旧弹窗不能覆盖其后发生的授权。
    db.run(
      `INSERT INTO admin_grants(userId,actor,permissions,expires,updated,version)
      VALUES (?,?,?,?,?,?) ON CONFLICT(userId) DO UPDATE SET actor=excluded.actor,
      permissions=excluded.permissions,expires=excluded.expires,updated=excluded.updated,
      version=excluded.version`,
      userId,
      actor,
      grant ? JSON.stringify(grant.permissions) : null,
      grant?.expires ?? null,
      now,
      version + 1,
    )
    // 续授已经到期的角色也必须重新订阅，避免重启或重新授权恢复旧收件人。
    if (previous.role !== 'admin' || !grant?.permissions.includes('alerts'))
      db.run('DELETE FROM alert_subscriptions WHERE userId=?', userId)
    db.run('DELETE FROM sessions WHERE owner=?', userId)
    const next = lookup(db, userId)
    const action = revoke
      ? 'revoke-admin'
      : previous.role === 'admin'
        ? 'edit-admin'
        : 'grant-admin'
    recordAdminAction(
      db,
      actor,
      action,
      userId,
      describe(previous) + ' → ' + describe(next) + '\n操作原因　' + reason,
    )
    return next
  })
}
