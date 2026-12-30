import type { SwitchReason } from '../src/lib/admin-cache.ts'
import type { DiagnosticReason } from '../src/lib/diagnostic-events.ts'
import { allowsModel, channelAllowsOutlet, type OutletBinding } from '../src/lib/workspace.ts'
import { listChannels } from './channels.ts'
import type { Assignment } from './chatgpt/plan-sessions.ts'
import { directories } from './model-directory.ts'
import { accountById, lineStates, type APIKey } from './repository.ts'
import type { Store } from './store.ts'
import { pausedUpstreams } from './upstreams.ts'

function rejection(reason?: DiagnosticReason): SwitchReason | undefined {
  switch (reason) {
    case 'plan_limit':
      return 'planLimit'
    case 'upstream_limit':
    case 'account_quota':
      return 'rateLimit'
    case 'grant':
    case 'upstream_auth':
      return 'auth'
    case 'outlet':
      return 'outlet'
  }
}

// 只在确实换号后解释上次选择。历史事件不再根据当前账号配置重新归类。
export function explainSwitch(
  db: Store,
  key: APIKey,
  model: string,
  change: Assignment,
  retry?: DiagnosticReason,
): SwitchReason {
  if (retry) return rejection(retry) ?? 'rejected'
  const { previous, manual, decision } = change
  if (!previous) return 'unavailable'
  if (manual) return 'priority'
  if (decision === 'rotated') return 'rotation'
  const { accountId, channelId, outcome } = previous
  if (!key.channelIds.includes(channelId)) return 'permission'
  const { owner, scope } = key
  const channel = listChannels(db, owner, scope).find((c) => c.id === channelId)
  if (!channel?.enabled || pausedUpstreams(db).has(channel.upstreamId)) return 'channel'
  if (!allowsModel(channel.models, model)) return 'model'
  let binding: OutletBinding
  if (scope === 'chatgpt') {
    const seat = db.one<OutletBinding & { paused: number; channelId: string }>(
      `
      SELECT p.channelId,p.paused,b.lineId,b.exitIp,b.backupLineId,b.backupExitIp,b.policy
      FROM chatgpt_pool p LEFT JOIN chatgpt_lines b ON b.owner=p.owner AND b.profileId=p.profileId
      WHERE p.owner=? AND p.profileId=?`,
      owner,
      accountId,
    )
    if (!seat) return 'unavailable'
    if (seat.channelId !== channelId) return 'channel'
    if (seat.paused) return rejection(outcome) ?? 'paused'
    if (
      !db.one(
        'SELECT 1 FROM chatgpt_checks WHERE profileId=? AND model=? AND status=200',
        accountId,
        model,
      )
    )
      return 'model'
    binding = seat
  } else {
    const account = accountById(db, owner, accountId)
    if (account.channelId !== channelId) return 'channel'
    if (account.status === '掉授权') return 'auth'
    if (account.status !== '正常' || account.cooldown > Date.now())
      return rejection(outcome) ?? 'paused'
    if (!directories(db)(channel.upstreamId).visible(account.models).includes(model)) return 'model'
    binding = account
  }
  return channelAllowsOutlet(channel, binding, lineStates(db, owner)) ? 'unavailable' : 'outlet'
}
