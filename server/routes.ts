import { z } from 'zod'
import { routePolicies, type OutletBinding } from '../src/lib/workspace.ts'
import { idField, requireThat } from './config.ts'
import { lineById } from './repository.ts'
import type { Store } from './store.ts'

const route = z.strictObject({
  id: idField,
  lineId: idField,
  backupLineId: idField.nullable(),
  backupExitIp: z.union([z.ipv4(), z.ipv6()]).nullable(),
  policy: z.enum(routePolicies),
  confirm: z.literal(true),
})

// 探测在事务外进行。保存时重新核对原授权、原配置、出口和登录会话。
export async function setRoute(
  db: Store,
  owner: string,
  kind: 'api' | 'chatgpt',
  body: unknown,
  recheck: (id: string) => Promise<unknown>,
  active: () => boolean,
) {
  const { id, lineId, backupLineId, backupExitIp, policy } = route.parse(body)
  requireThat(backupLineId !== lineId, 400, '主线路和备用线路不能相同')
  requireThat(
    backupLineId ? backupExitIp : !backupExitIp && policy === 'primary',
    400,
    '请配置备用线路并确认出口 IP，或选择仅主线路',
  )
  const personal = kind === 'chatgpt'
  const read = () => {
    const row = db.one<OutletBinding & { sealed: string; lockedUntil: number }>(
      personal
        ? `SELECT p.sealed,p.lockedUntil,b.lineId,b.backupLineId,b.backupExitIp,b.policy
           FROM chatgpt_profiles p LEFT JOIN chatgpt_lines b ON b.owner=p.owner AND b.profileId=p.id
           WHERE p.owner=? AND p.id=?`
        : 'SELECT sealed,0 AS lockedUntil,lineId,backupLineId,backupExitIp,policy FROM accounts WHERE owner=? AND id=?',
      owner,
      id,
    )
    requireThat(row, 404, '未找到此账号')
    requireThat(row.lockedUntil <= Date.now(), 409, '账号正在更新，请稍后重试')
    requireThat(!personal || row.lineId === lineId, 409, '请通过重新授权绑定或更换 ChatGPT 主线路')
    return row
  }
  const before = read()
  const changePrimary = lineId !== before.lineId
  lineById(db, owner, lineId, changePrimary)
  const checkBackup = () => {
    if (backupLineId) {
      const backup = lineById(db, owner, backupLineId)
      requireThat(backup.exitIp === backupExitIp, 409, '备用线路出口 IP 已变化，请重新核对并确认')
    }
  }
  checkBackup()
  if (changePrimary) await recheck(lineId)
  if (backupLineId) await recheck(backupLineId)
  requireThat(active(), 401, '登录已过期，请重新登录')
  return db.atomic(() => {
    const current = read()
    requireThat(
      before.sealed === current.sealed &&
        before.lineId === current.lineId &&
        before.backupLineId === current.backupLineId &&
        before.backupExitIp === current.backupExitIp &&
        before.policy === current.policy,
      409,
      '账号或线路配置已改变，请刷新后重试',
    )
    lineById(db, owner, lineId, changePrimary)
    checkBackup()
    db.run(
      personal
        ? 'UPDATE chatgpt_lines SET lineId=?,backupLineId=?,backupExitIp=?,policy=? WHERE owner=? AND profileId=?'
        : 'UPDATE accounts SET lineId=?,backupLineId=?,backupExitIp=?,policy=? WHERE owner=? AND id=?',
      lineId,
      backupLineId,
      backupExitIp,
      policy,
      owner,
      id,
    )
    return {}
  })
}
