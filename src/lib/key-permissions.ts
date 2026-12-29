import { poolModels, type PlanProfile } from './chatgpt.ts'
import {
  allowsModel,
  availableAccounts,
  channelAllowsOutlet,
  defaultChannelId,
  keyModels,
  type ApiKey,
  type Channel,
  type KeyScope,
  type PlanPoolOrder,
  type PlanPoolPolicy,
  type Workspace,
} from './workspace.ts'

export const protocolNames: Record<Channel['protocol'], string> = {
  responses: 'Responses',
  chat_completions: 'Chat Completions',
  chatgpt: 'ChatGPT 套餐',
}

export const chatCompatibility =
  '客户端仍调用 /v1/responses。Chat Completions 渠道仅转换文本、普通函数调用和流式输出，不支持 previous_response_id、Compact 或多模态输入。Codex 工具可能无法完整使用，建议选择原生 Responses 渠道。'

export function splitModels(text: string) {
  return [...new Set(text.split(/[\s,，、]+/).filter(Boolean))]
}

export function modelIssue(models: readonly string[]) {
  if (models.length > 256) return '最多允许 256 个模型。'
  if (models.some((id) => !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,199}$/.test(id)))
    return '模型 ID 最长 200 个字符，以英文字母或数字开头，仅可包含英文字母、数字和 . _ : / -。'
  return ''
}

export function concurrencyIssue(value: string) {
  return /^\d+$/.test(value) && Number(value) <= 1000 ? '' : '最大并发数应为 0 到 1000 的整数。'
}

type Access = Pick<ApiKey, 'scope' | 'channelIds' | 'models'>

export type PermissionDraft = { channelIds: string[]; modelText: string; concurrency: string }

export function newKeyDraft(
  channels: Channel[],
  scope: KeyScope,
  initialId = defaultChannelId(scope),
): PermissionDraft {
  const selected = channels.find((c) => c.id === initialId && c.scope === scope && c.enabled)
  return { channelIds: selected ? [selected.id] : [], modelText: '', concurrency: '0' }
}

export function readPermissions(
  draft: PermissionDraft,
  channels: Channel[],
  scope: KeyScope,
  original?: ApiKey,
) {
  const { channelIds } = draft
  const models = splitModels(draft.modelText)
  const invalid = channelIds.some(
    (id) =>
      !channels.some(
        (c) => c.id === id && c.scope === scope && (c.enabled || original?.channelIds.includes(id)),
      ),
  )
  const issue = !channelIds.length
    ? '请至少选择一个可用渠道。'
    : channelIds.length > 64
      ? '每把密钥最多选择 64 个渠道。'
      : invalid
        ? '有渠道已不可用，请重新选择。'
        : modelIssue(models) || concurrencyIssue(draft.concurrency)
  return { permissions: { channelIds, models, maxConcurrency: Number(draft.concurrency) }, issue }
}

export function limitsSummary({
  models,
  maxConcurrency,
}: Pick<ApiKey, 'models' | 'maxConcurrency'>) {
  return (
    (models.length ? models.length + ' 个模型' : '模型不限') +
    ' · ' +
    (maxConcurrency ? '并发上限 ' + maxConcurrency : '并发不限')
  )
}

// 未创建密钥时仍可预览目录。选定密钥后，先在各自渠道内过滤，再合并模型。
function channelModels(channel: Channel, key?: Access) {
  return new Set(
    keyModels([channel], key ?? { scope: channel.scope, channelIds: [channel.id], models: [] }),
  )
}

// 指南的账号筛选仅改变示例目录，实际请求仍可能分配给密钥允许的其他同模型渠道。
export function apiProtocols(channels: readonly Channel[], key?: Access, model?: string) {
  const protocols = new Set<Channel['protocol']>()
  for (const channel of channels) {
    if (channel.scope !== 'api' || !channel.enabled) continue
    if (key && (key.scope !== 'api' || !key.channelIds.includes(channel.id))) continue
    if (model !== undefined) {
      if (!channelModels(channel, key).has(model)) continue
    } else if (key?.models.length && !key.models.some((id) => allowsModel(channel.models, id))) {
      continue
    }
    protocols.add(channel.protocol)
  }
  return [...protocols]
}

export function guideAccounts(
  workspace: Pick<Workspace, 'accounts' | 'channels' | 'lines'>,
  key?: Access,
  now = Date.now(),
) {
  const allowed = new Map(
    workspace.channels
      .filter((channel) => channel.scope === 'api')
      .map((channel) => [channel.id, { channel, models: channelModels(channel, key) }]),
  )
  return availableAccounts(workspace).flatMap((account) => {
    if (account.cooldown > now) return []
    const access = allowed.get(account.channelId)
    if (!access || !channelAllowsOutlet(access.channel, account, workspace.lines)) return []
    const models = (account.gatewayModels ?? account.models).filter((model) =>
      access.models.has(model),
    )
    return models.length ? [{ ...account, models }] : []
  })
}

export function planMembership(channels: Channel[], profile: PlanProfile, order: PlanPoolOrder) {
  const channel = channels.find((c) => c.scope === 'chatgpt' && c.accountIds.includes(profile.id))
  const priority = (channel?.order === 'inherit' ? order : channel?.order) === 'priority'
  // 套餐渠道成员由服务端按优先级排序，全局 rank 无法区分各渠道的主号。
  const first = priority && channel?.accountIds[0] === profile.id
  const poolText = !profile.pool
    ? '未加入套餐号池'
    : profile.pool.paused
      ? first
        ? '调度暂停 · 优先主号'
        : '调度暂停 · 已加入套餐号池'
      : first
        ? '优先主号 · 已加入套餐号池'
        : '已加入套餐号池'
  return { channel, poolText, mayPrioritize: !!profile.pool && priority && !first }
}

export function planCatalog(
  workspace: Pick<Workspace, 'channels' | 'lines'>,
  profiles: PlanProfile[],
  policy: PlanPoolPolicy,
  key?: Access,
) {
  const entries: { profile: PlanProfile; models: string[] }[] = []
  const blocked: Channel[] = []
  let populated = 0
  for (const channel of workspace.channels) {
    if (channel.scope !== 'chatgpt' || !channel.enabled) continue
    if (key && (key.scope !== channel.scope || !key.channelIds.includes(channel.id))) continue
    const members = profiles.filter((p) => p.pool && channel.accountIds.includes(p.id))
    if (!members.length) continue
    populated++
    const effectivePolicy = channel.policy === 'inherit' ? policy : channel.policy
    // 整池熔断只影响本渠道，包括指定账号的请求。
    if (effectivePolicy === 'pool_pause' && members.some((p) => p.pool?.paused)) {
      blocked.push(channel)
      continue
    }
    const allowed = channelModels(channel, key)
    for (const profile of members) {
      if (!channelAllowsOutlet(channel, profile, workspace.lines)) continue
      const models = poolModels([profile], workspace.lines, effectivePolicy).filter((model) =>
        allowed.has(model),
      )
      if (models.length) entries.push({ profile, models })
    }
  }
  return {
    entries,
    models: [...new Set(entries.flatMap((entry) => entry.models))],
    paused: blocked.length > 0 && blocked.length === populated,
    blocked,
  }
}
