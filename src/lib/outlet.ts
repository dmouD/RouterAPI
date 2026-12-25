import { selectOutlet, type OutletBinding, type Line, type RoutePolicy } from './workspace.ts'

export const policyNames = {
  primary: '仅主线路',
  auto: '自动切换',
  backup: '仅备用线路',
} satisfies Record<RoutePolicy, string>

export function describeOutlet(route: OutletBinding, lines: Line[]) {
  const primary = lines.find((l) => l.id === route.lineId)
  const backup = lines.find((l) => l.id === route.backupLineId)
  const current = selectOutlet(route, lines)
  const mainIssue = !primary?.healthy
    ? '主线路不可用，请在「我的 ISP」重新检测。'
    : route.exitIp != null && primary.exitIp !== route.exitIp
      ? '主线路出口 IP 与绑定记录不符，请在「我的号池」重新授权。'
      : ''
  const backupIssue = !route.backupLineId
    ? ''
    : !backup?.healthy
      ? '备用线路不可用，请在「我的 ISP」重新检测。'
      : backup.exitIp !== route.backupExitIp
        ? '备用线路出口 IP 已变化，请在「线路管理」核对后重新保存。'
        : ''
  const warning = mainIssue + backupIssue
  const active = current
    ? (current.id === route.lineId ? '主线路' : '备用线路') +
      ' · ' +
      current.name +
      ' · ' +
      current.exitIp
    : '暂无可用出口'
  return {
    current,
    active,
    issue: current ? '' : warning || '当前策略下没有可用线路，请检查线路设置。',
    notice: current ? warning : '',
    summary: [
      policyNames[route.policy ?? 'primary'],
      '主线路 ' + (primary?.name ?? '未知线路'),
      ...(route.backupLineId ? ['备用线路 ' + (backup?.name ?? '未知线路')] : []),
    ].join(' · '),
  }
}
