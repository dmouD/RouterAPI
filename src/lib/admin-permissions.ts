import * as z from 'zod/mini'

export const adminRoles = ['owner', 'admin', 'user'] as const
export type AdminRole = (typeof adminRoles)[number]
export const adminRoleLabels: Record<AdminRole, string> = {
  owner: '超级管理员',
  admin: '管理员',
  user: '普通用户',
}

// 实例所有权、委派权限和 SMTP 测试均不能通过勾选获得。
export const adminPermissions = [
  'overview',
  'users',
  'usage',
  'requests',
  'monitor',
  'cache',
  'alerts',
  'diagnostics',
  'notes',
  'quotas',
  'upstreams',
  'models',
  'invitations',
  'cdk',
  'audit',
] as const
export type AdminPermission = (typeof adminPermissions)[number]
export const adminPermissionLabels: Record<AdminPermission, string> = {
  overview: '查看全站概览',
  users: '查看用户信息',
  usage: '查看用量统计',
  requests: '查看请求日志',
  monitor: '查看运行监控',
  cache: '查看缓存分析',
  alerts: '管理异常告警',
  diagnostics: '查看请求诊断',
  notes: '编辑用户备注',
  quotas: '管理资源配额',
  upstreams: '管理上游服务',
  models: '管理模型映射',
  invitations: '查看邀请与 CDK',
  cdk: '签发 CDK',
  audit: '查看操作审计',
}
export const adminPresets = {
  只读管理员: ['overview', 'users', 'usage'],
  运营管理员: ['users', 'notes', 'invitations', 'cdk'],
  额度管理员: ['users', 'usage', 'quotas'],
  配置管理员: ['upstreams', 'models'],
  审计管理员: ['usage', 'requests', 'audit'],
} as const satisfies Record<string, readonly AdminPermission[]>

export function normalizeAdminPermissions(permissions: readonly AdminPermission[]) {
  const selected = new Set(permissions)
  if (selected.has('notes')) selected.add('users')
  if (selected.has('cdk')) selected.add('invitations')
  return adminPermissions.filter((permission) => selected.has(permission))
}

export function adminPresetName(permissions: readonly AdminPermission[]) {
  return (
    Object.entries(adminPresets).find(
      ([, preset]) =>
        preset.length === permissions.length && preset.every((p) => permissions.includes(p)),
    )?.[0] ?? '自定义'
  )
}

export const adminAccessFields = {
  role: z.enum(adminRoles),
  permissions: z.array(z.enum(adminPermissions)),
  expires: z.nullable(z.int()),
}
export type AdminAccess = {
  role: AdminRole
  permissions: readonly AdminPermission[]
  expires: number | null
}

export function canAdmin(
  user: Pick<AdminAccess, 'role' | 'permissions'>,
  permission: AdminPermission | 'owner',
) {
  return (
    user.role === 'owner' ||
    (user.role === 'admin' && permission !== 'owner' && user.permissions.includes(permission))
  )
}

const pagePermissions = new Map<string, AdminPermission | 'owner'>([
  ['/admin', 'overview'],
  ['/admin/users', 'users'],
  ['/admin/administrators', 'owner'],
  ['/admin/quotas', 'quotas'],
  ['/admin/upstreams', 'upstreams'],
  ['/admin/models', 'models'],
  ['/admin/usage', 'usage'],
  ['/admin/requests', 'requests'],
  ['/admin/monitor', 'monitor'],
  ['/admin/cache', 'cache'],
  ['/admin/alerts', 'alerts'],
  ['/admin/diagnostics', 'diagnostics'],
  ['/admin/invitations', 'invitations'],
  ['/admin/audit', 'audit'],
])
export function canOpenAdminPage(user: AdminAccess, pathname: string) {
  const path = pathname.toLowerCase().replace(/\/+$/, '')
  const permission = pagePermissions.get(
    /^\/admin\/users\/[^/]+$/.test(path) ? '/admin/users' : path,
  )
  return !!permission && canAdmin(user, permission)
}

export const administratorSchema = z.object({
  id: z.string(),
  email: z.string(),
  ...adminAccessFields,
  updated: z.nullable(z.int()),
  version: z.int().check(z.nonnegative()),
  grantedBy: z.nullable(z.string()),
})
export type Administrator = z.infer<typeof administratorSchema>
export const administratorsSchema = z.object({
  items: z.array(administratorSchema),
  page: z.int(),
  pageSize: z.int(),
  total: z.int(),
})
