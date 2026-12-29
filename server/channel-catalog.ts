import {
  allowsModel,
  catalog,
  channelAllowsOutlet,
  type Channel,
  type OutletBinding,
  type PlanPoolPolicy,
} from '../src/lib/workspace.ts'
import { listChannels, type ChannelRecord } from './channels.ts'
import type { ChannelTraffic } from './channel-routing.ts'
import type { Config } from './config.ts'
import { lineStates, ready } from './repository.ts'
import type { Store } from './store.ts'
import { pausedUpstreams, upstreamOptions } from './upstreams.ts'
import { directories } from './model-directory.ts'

type Seat = OutletBinding & {
  channelId: string
  profileId: string
  membership: string
  paused: number
  model: string | null
}
export type PlanMember = { profileId: string; membership: string; model: string }
export type PlanGroup = {
  channel: ChannelRecord
  policy: PlanPoolPolicy
  accountIds: string[]
  blocked: number
  paused: Pick<Seat, 'profileId' | 'model' | 'paused'>[]
  members: PlanMember[]
}

// 目录、工作空间和实际推理共享同一套入池、质检、线路与渠道熔断规则。
export function planGroups(
  db: Store,
  owner: string,
  channels: ChannelRecord[],
  fallback: PlanPoolPolicy,
): PlanGroup[] {
  const plans = channels.filter((c) => c.scope === 'chatgpt')
  if (!plans.length) return []
  const lines = lineStates(db, owner)
  const seats = db.all<Seat>(
    `SELECT p.channelId,p.profileId,p.membership,p.paused,c.model,
      b.lineId,b.exitIp,b.backupLineId,b.backupExitIp,b.policy
    FROM chatgpt_pool p
    LEFT JOIN chatgpt_checks c ON c.profileId=p.profileId AND c.status=200
    LEFT JOIN chatgpt_lines b ON b.owner=p.owner AND b.profileId=p.profileId
    WHERE p.owner=? ORDER BY p.priority DESC,p.rowid,c.checkedAt DESC`,
    owner,
  )
  return plans.map((channel) => {
    const assigned = seats.filter((s) => s.channelId === channel.id)
    const policy = channel.policy === 'inherit' ? fallback : channel.policy
    const paused = assigned.filter((s) => s.paused)
    const blocked = policy === 'pool_pause' ? (paused[0]?.paused ?? 0) : 0
    const members: PlanMember[] = []
    if (channel.enabled && !blocked) {
      for (const seat of assigned) {
        const { model, profileId, membership } = seat
        if (
          !seat.paused &&
          model &&
          allowsModel(channel.models, model) &&
          channelAllowsOutlet(channel, seat, lines)
        )
          members.push({ profileId, membership, model })
      }
    }
    return {
      channel,
      policy,
      accountIds: [...new Set(assigned.map((s) => s.profileId))],
      blocked,
      paused,
      members,
    }
  })
}

export function apiGroups(
  db: Store,
  owner: string,
  channels: ChannelRecord[],
  directory = directories(db),
  paused = pausedUpstreams(db),
) {
  const lines = lineStates(db, owner)
  const available = ready(db, owner, lines)
  return channels
    .filter((c) => c.scope === 'api' && c.enabled && !paused.has(c.upstreamId))
    .map((channel) => {
      const { visible } = directory(channel.upstreamId)
      const accounts = available
        .filter((a) => a.channelId === channel.id && channelAllowsOutlet(channel, a, lines))
        .map((account) => ({ ...account, models: visible(account.models) }))
      return {
        channel,
        accounts,
        models: catalog(accounts, '').filter((model) => allowsModel(channel.models, model)),
      }
    })
}

export function channelState(
  db: Store,
  config: Config,
  traffic: ChannelTraffic,
  owner: string,
  local: boolean,
  policy: PlanPoolPolicy,
) {
  const channels = listChannels(db, owner, local ? undefined : 'api')
  const paused = pausedUpstreams(db)
  const plans = planGroups(db, owner, channels, policy)
  const api = apiGroups(db, owner, channels, directories(db), paused)
  const accounts = db.all<{ id: string; channelId: string }>(
    'SELECT id,channelId FROM accounts WHERE owner=? ORDER BY rowid',
    owner,
  )
  const stats = db.all<{ channelId: string; requests: number; tokens: number }>(
    `SELECT channelId,count(*) AS requests,sum(input+output) AS tokens
    FROM usage WHERE owner=? AND channelId IS NOT NULL GROUP BY channelId`,
    owner,
  )
  return {
    channels: channels.map((channel): Channel => {
      const plan = plans.find((p) => p.channel.id === channel.id)
      const usage = stats.find((u) => u.channelId === channel.id)
      return {
        ...channel,
        enabled: channel.enabled && !paused.has(channel.upstreamId),
        accountIds:
          plan?.accountIds ?? accounts.filter((a) => a.channelId === channel.id).map((a) => a.id),
        availableModels: plan
          ? [...new Set(plan.members.map((m) => m.model))]
          : (api.find((a) => a.channel.id === channel.id)?.models ?? []),
        inFlight: traffic.count(owner, channel.id),
        requests: usage?.requests ?? 0,
        tokens: usage?.tokens ?? 0,
      }
    }),
    upstreams: upstreamOptions(config, db).map((item) => ({
      id: item.id,
      name: item.name,
      host: new URL(item.url).host,
      ...('protocol' in item ? { protocol: item.protocol, enabled: item.enabled } : {}),
    })),
  }
}
