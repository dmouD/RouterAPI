import { z } from 'zod'
import {
  adminActions,
  adminAuditSchema,
  adminInvitationsSchema,
  canAdmin,
  invitationViews,
  type AdminPermission,
} from '../src/lib/workspace.ts'
import {
  adminPage,
  adminPageSize,
  adminUserId,
  maskEmail,
  readAuditDetails,
  recordAdminAction,
} from './admin-common.ts'
import { adminOverview, adminRequests, adminUsage } from './admin-analytics.ts'
import {
  adminAlerts,
  alertSummary,
  changeAlert,
  changeAlertEmail,
  saveAlertRule,
} from './admin-alerts.ts'
import { adminDiagnostics, adminDiagnostic } from './admin-diagnostics.ts'
import type { ChannelTraffic } from './channel-routing.ts'
import { adminUserDetail, listAdminUsers } from './admin-users.ts'
import {
  adminAccess,
  administrator,
  administrators,
  changeAdministrator,
} from './admin-permissions.ts'
import {
  getResourceQuota,
  listResourceQuotas,
  resetResourceQuota,
  updateResourceQuota,
} from './resource-quotas.ts'
import type { User } from './auth.ts'
import { Problem, requireThat } from './config.ts'
import type { Store } from './store.ts'
import type { Resources } from './resources.ts'
import {
  adminUpstreams,
  saveUpstream,
  deleteUpstream,
  checkUpstream,
  adminModels,
  changeModel,
} from './admin-catalog.ts'

const invitationsInput = z.strictObject({
  view: z.enum(invitationViews).default('invited'),
  page: adminPage,
})
const trafficInput = z.strictObject({})
const auditInput = z.strictObject({
  action: z.enum(adminActions).optional(),
  page: adminPage,
})
const noteInput = z.union([
  z.strictObject({
    userId: adminUserId,
    previous: z.int().positive().nullable(),
    content: z.string().trim().min(1).max(300),
  }),
  z.strictObject({ userId: adminUserId, previous: z.int().positive(), remove: z.literal(true) }),
])

function readNote(db: Store, actor: string, target: string) {
  const row = db.one<{ sealed: string; updated: number }>(
    'SELECT sealed,updated FROM admin_notes WHERE actor=? AND target=?',
    actor,
    target,
  )
  return row
    ? { content: db.open(`admin-note:${actor}:${target}`, row.sealed), updated: row.updated }
    : null
}

function updateNote(db: Store, actor: string, input: unknown) {
  const change = noteInput.parse(input)
  const { userId, previous } = change
  return db.atomic(() => {
    requireThat(db.one('SELECT 1 FROM users WHERE id=?', userId), 404, '未找到该用户')
    const current = db.one<{ updated: number }>(
      'SELECT updated FROM admin_notes WHERE actor=? AND target=?',
      actor,
      userId,
    )
    requireThat((current?.updated ?? null) === previous, 409, '备注已变更，请刷新用户详情后再试')
    if ('remove' in change) {
      db.run('DELETE FROM admin_notes WHERE actor=? AND target=?', actor, userId)
      recordAdminAction(db, actor, 'remove-note', userId)
      return { note: null }
    }
    const updated = Math.max(Date.now(), (previous ?? 0) + 1)
    db.run(
      `INSERT INTO admin_notes(actor,target,sealed,updated) VALUES(?,?,?,?)
       ON CONFLICT(actor,target) DO UPDATE SET sealed=excluded.sealed,updated=excluded.updated`,
      actor,
      userId,
      db.seal(`admin-note:${actor}:${userId}`, change.content),
      updated,
    )
    recordAdminAction(db, actor, 'note', userId)
    return { note: { content: change.content, updated } }
  })
}

function member(id: string, email: string) {
  return { id, email: maskEmail(email) }
}

function invitations(db: Store, input: unknown) {
  const { view, page: requested } = invitationsInput.parse(input)
  const counts = db.one<{ invited: number; unused: number; used: number }>(`
    SELECT (SELECT count(*) FROM users WHERE inviter IS NOT NULL) AS invited,
      count(*) FILTER(WHERE usedBy IS NULL) AS unused, count(usedBy) AS used FROM codes`)!
  const page = Math.min(requested, Math.max(1, Math.ceil(counts[view] / adminPageSize)))
  const query =
    view === 'invited'
      ? `SELECT s.id AS source,s.email AS sourceEmail,m.joined AS created,
          m.id,m.email,m.joined,m.activated
         FROM users m JOIN users s ON s.id=m.inviter
         ORDER BY m.joined DESC,m.id DESC`
      : `SELECT s.id AS source,s.email AS sourceEmail,c.created,m.id,m.email,m.joined,m.activated
         FROM codes c JOIN users s ON s.id=c.creator LEFT JOIN users m ON m.id=c.usedBy
         WHERE c.usedBy IS ${view === 'unused' ? '' : 'NOT'} NULL
         ORDER BY c.created DESC,c.rowid DESC`
  const rows = db.all<{
    source: string
    sourceEmail: string
    created: number
    id: string | null
    email: string | null
    joined: number | null
    activated: number | null
  }>(query + ' LIMIT ? OFFSET ?', adminPageSize, (page - 1) * adminPageSize)
  return adminInvitationsSchema.parse({
    page,
    pageSize: adminPageSize,
    total: counts[view],
    counts,
    items: rows.map((row) => ({
      source: member(row.source, row.sourceEmail),
      created: row.created,
      member:
        row.id && row.email
          ? { ...member(row.id, row.email), joined: row.joined, activated: !!row.activated }
          : null,
    })),
  })
}

function audit(db: Store, input: unknown) {
  const { action, page: requested } = auditInput.parse(input)
  const where = action ? ' WHERE a.action=?' : ''
  const args = action ? [action] : []
  const { total } = db.one<{ total: number }>(
    'SELECT count(*) AS total FROM admin_audit a' + where,
    ...args,
  )!
  const page = Math.min(requested, Math.max(1, Math.ceil(total / adminPageSize)))
  const rows = db.all<{
    id: number
    actor: string
    actorEmail: string
    action: string
    target: string | null
    targetEmail: string | null
    time: number
    details: string | null
  }>(
    `SELECT a.id,a.actor,u.email AS actorEmail,a.action,a.target,t.email AS targetEmail,a.time,a.details
      FROM admin_audit a JOIN users u ON u.id=a.actor LEFT JOIN users t ON t.id=a.target
      ${where} ORDER BY a.id DESC LIMIT ? OFFSET ?`,
    ...args,
    adminPageSize,
    (page - 1) * adminPageSize,
  )
  return adminAuditSchema.parse({
    page,
    pageSize: adminPageSize,
    total,
    items: rows.map((row) => ({
      id: row.id,
      actor: member(row.actor, row.actorEmail),
      action: row.action,
      target: row.target && row.targetEmail ? member(row.target, row.targetEmail) : null,
      time: row.time,
      details: readAuditDetails(db, row),
    })),
  })
}

export function adminQuery(
  db: Store,
  user: User,
  path: string,
  input: unknown,
  traffic: ChannelTraffic,
  resources: Resources,
  verify: (password: string, otp: string) => Promise<void>,
) {
  const access = adminAccess(db, user.id)
  requireThat(access.role !== 'user', 403, '仅实例管理员可访问管理后台')
  function check(permission: AdminPermission | 'owner') {
    requireThat(canAdmin(access, permission), 403, '当前账号没有此项管理权限')
  }
  switch (path) {
    case '/api/admin/administrators':
      check('owner')
      return administrators(db, user.id, input)
    case '/api/admin/administrator':
      check('owner')
      return administrator(db, user.id, input)
    case '/api/admin/save-administrator':
    case '/api/admin/revoke-administrator':
      check('owner')
      return changeAdministrator(
        db,
        user.id,
        input,
        path === '/api/admin/revoke-administrator',
        verify,
      )
    case '/api/admin/upstreams':
      check('upstreams')
      return adminUpstreams(resources, user.id, input)
    case '/api/admin/save-upstream':
      check('upstreams')
      return saveUpstream(resources, user.id, input)
    case '/api/admin/delete-upstream':
      check('upstreams')
      return deleteUpstream(resources, user.id, input)
    case '/api/admin/check-upstream':
      check('upstreams')
      return checkUpstream(resources, user.id, input)
    case '/api/admin/models':
      check('models')
      return adminModels(resources, user.id, input)
    case '/api/admin/save-model':
    case '/api/admin/delete-model':
      check('models')
      return changeModel(resources, user.id, input, path === '/api/admin/delete-model')
    case '/api/admin/quotas':
      check('quotas')
      return listResourceQuotas(db, user.id, input)
    case '/api/admin/quota':
      check('quotas')
      return getResourceQuota(db, user.id, input)
    case '/api/admin/update-quota':
      check('quotas')
      return updateResourceQuota(db, user.id, input)
    case '/api/admin/reset-quota':
      check('quotas')
      return resetResourceQuota(db, user.id, input)
    case '/api/admin/traffic':
      check('overview')
      // 可见页面轮询只读取内存计数，不重复扫描用量或写入审计。
      trafficInput.parse(input)
      return { inFlight: traffic.inFlight }
    case '/api/admin/monitor':
      check('monitor')
      return resources.monitor
        .read(input, () => traffic.snapshot())
        .then((data) => {
          // 汇总期间的委派撤销或过期也应生效。
          requireThat(
            canAdmin(adminAccess(db, user.id), 'monitor'),
            403,
            '当前账号没有此项管理权限',
          )
          return data
        })
    case '/api/admin/cache':
      check('cache')
      return resources.monitor
        .readCache(input, (scope) => traffic.activeSessions(scope))
        .then((data) => {
          requireThat(canAdmin(adminAccess(db, user.id), 'cache'), 403, '当前账号没有此项管理权限')
          return data
        })
    case '/api/admin/alerts':
      check('alerts')
      return adminAlerts(resources, user.id, input)
    case '/api/admin/alert-summary':
      check('alerts')
      return alertSummary(db, input)
    case '/api/admin/alert-rule':
      check('alerts')
      return saveAlertRule(db, user.id, input)
    case '/api/admin/alert-action':
      check('alerts')
      return changeAlert(db, user.id, input)
    case '/api/admin/alert-email':
      check('alerts')
      return changeAlertEmail(resources, user.id, input)
    case '/api/admin/diagnostics': {
      check('diagnostics')
      const data = adminDiagnostics(db, input)
      recordAdminAction(db, user.id, 'diagnostics', data.userId)
      return data
    }
    case '/api/admin/diagnostic': {
      check('diagnostics')
      const data = adminDiagnostic(db, input)
      recordAdminAction(db, user.id, 'diagnostic', data.userId)
      return data
    }
    case '/api/admin/overview': {
      check('overview')
      const data = adminOverview(
        db,
        input,
        traffic.inFlight,
        canAdmin(access, 'users') && canAdmin(access, 'usage'),
      )
      recordAdminAction(db, user.id, 'overview')
      return data
    }
    case '/api/admin/users': {
      check('users')
      const data = listAdminUsers(db, input, canAdmin(access, 'usage'))
      recordAdminAction(db, user.id, 'users')
      return data
    }
    case '/api/admin/user': {
      check('users')
      const data = adminUserDetail(
        db,
        input,
        canAdmin(access, 'usage'),
        canAdmin(access, 'invitations'),
      )
      const note = canAdmin(access, 'notes') ? readNote(db, user.id, data.id) : undefined
      recordAdminAction(db, user.id, 'user', data.id)
      return { ...data, note }
    }
    case '/api/admin/note':
      check('notes')
      return updateNote(db, user.id, input)
    case '/api/admin/usage': {
      check('usage')
      const data = adminUsage(db, input)
      recordAdminAction(db, user.id, 'usage', data.userId)
      return data
    }
    case '/api/admin/requests': {
      check('requests')
      const data = adminRequests(db, input, canAdmin(access, 'diagnostics'))
      recordAdminAction(db, user.id, 'requests', data.userId)
      return data
    }
    case '/api/admin/invitations': {
      check('invitations')
      const data = invitations(db, input)
      recordAdminAction(db, user.id, 'invitations')
      return data
    }
    // 翻页不产生额外记录，避免同一次审计查询挤动自己的分页。
    case '/api/admin/audit':
      check('audit')
      return audit(db, input)
    default:
      throw new Problem(404, '未找到管理接口')
  }
}
