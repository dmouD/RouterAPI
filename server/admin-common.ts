import { z } from 'zod'
import type { AdminAction } from '../src/lib/workspace.ts'
import type { Store } from './store.ts'

export const adminUserId = z.string().regex(/^[a-f0-9]{32}$/)
export const adminPage = z.int().min(1).max(1_000_000).default(1)
export const adminPageSize = 20

// 旧记录只有正数才能确认上游报告了缓存，与个人用量页的统计口径一致。
export const adminCacheReported =
  '(input>0 AND (cacheReported=1 OR (cacheReported IS NULL AND cached>0)))'

export function maskEmail(email: string) {
  const at = email.lastIndexOf('@')
  return at > 0 ? email.slice(0, 1) + '***' + email.slice(at) : '***'
}

function auditContext(actor: string, action: string, target: string | null, time: number) {
  return ['admin-audit', actor, action, target, time].join(':')
}

export function readAuditDetails(
  db: Store,
  row: {
    actor: string
    action: string
    target: string | null
    time: number
    details: string | null
  },
) {
  return row.details
    ? db.open(auditContext(row.actor, row.action, row.target, row.time), row.details)
    : null
}

// 只记录服务端确定的操作与身份。权限和资源配额变更摘要单独加密，不保存请求体或验证信息。
export function recordAdminAction(
  db: Store,
  actor: string,
  action: AdminAction,
  target: string | null = null,
  details?: string,
) {
  const time = Date.now()
  db.run(
    'INSERT INTO admin_audit(actor,action,target,time,details) VALUES(?,?,?,?,?)',
    actor,
    action,
    target,
    time,
    details ? db.seal(auditContext(actor, action, target, time), details) : null,
  )
}
