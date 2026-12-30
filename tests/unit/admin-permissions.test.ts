import { expect, test } from 'vitest'
import {
  adminPermissions,
  adminPresets,
  adminPresetName,
  canAdmin,
  canOpenAdminPage,
  normalizeAdminPermissions,
  type AdminAccess,
} from '../../src/lib/admin-permissions'

test('预设与自定义权限共用同一份依赖和顺序，不能委派超级管理员能力', () => {
  for (const [name, permissions] of Object.entries(adminPresets)) {
    expect(adminPresetName([...permissions].reverse())).toBe(name)
    expect(normalizeAdminPermissions(permissions)).toEqual(permissions)
  }
  expect(normalizeAdminPermissions(['cdk', 'notes', 'cdk'])).toEqual([
    'users',
    'notes',
    'invitations',
    'cdk',
  ])
  expect(adminPresetName(['quotas'])).toBe('自定义')
  expect(canAdmin({ role: 'admin', permissions: adminPermissions }, 'owner')).toBe(false)
  expect(canAdmin({ role: 'user', permissions: adminPermissions }, 'audit')).toBe(false)
})

test('后台入口覆盖用户详情、大小写和末尾斜线，默认拒绝未声明的管理页', () => {
  const delegate: AdminAccess = { role: 'admin', permissions: ['users', 'quotas'], expires: null }
  const owner: AdminAccess = { role: 'owner', permissions: adminPermissions, expires: null }
  const member: AdminAccess = { role: 'user', permissions: [], expires: null }
  for (const path of ['/admin/users', '/ADMIN/USERS/0123/', '/admin/quotas/']) {
    expect(canOpenAdminPage(member, path)).toBe(false)
    expect(canOpenAdminPage(delegate, path)).toBe(true)
    expect(canOpenAdminPage(owner, path)).toBe(true)
  }
  for (const path of [
    '/admin',
    '/admin/usage',
    '/admin/audit',
    '/admin/requests',
    '/admin/diagnostics',
    '/admin/monitor',
    '/admin/cache',
    '/admin/alerts',
    '/admin/invitations',
    '/admin/administrators',
  ]) {
    expect(canOpenAdminPage(delegate, path)).toBe(false)
    expect(canOpenAdminPage(owner, path)).toBe(true)
  }
  for (const path of ['/admin/users/01/other', '/admin/extra', '/adminusers', '/', '/settings']) {
    expect(canOpenAdminPage(owner, path)).toBe(false)
  }
})
