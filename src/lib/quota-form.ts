import {
  defaultResourceOverrides,
  resourceKinds,
  resourceLabels,
  resourceOverridesSchema,
  type ResourceKind,
  type ResourceLimits,
  type ResourceOverrides,
  type ResourceUsage,
} from './resource-quotas.ts'

export function resourceFull(
  user: { quotas: ResourceLimits; resourceUsage: ResourceUsage },
  kind: ResourceKind,
) {
  const limit = user.quotas[kind]
  return limit !== null && user.resourceUsage[kind] >= limit
}

export function quotaState(used: number, limit: number | null) {
  if (limit === null) return 'unlimited'
  if (used > limit) return 'over'
  if (used === limit) return 'full'
  return used * 5 >= limit * 4 ? 'near' : 'available'
}

export function sameOverrides(a: ResourceOverrides, b: ResourceOverrides) {
  return a.stackRewards === b.stackRewards && resourceKinds.every((kind) => a[kind] === b[kind])
}

export type QuotaDraft = Record<ResourceKind, string> & { stackRewards: boolean }

export function quotaDraft(overrides: ResourceOverrides): QuotaDraft {
  return {
    accounts: String(overrides.accounts ?? ''),
    profiles: String(overrides.profiles ?? ''),
    lines: String(overrides.lines ?? ''),
    channels: String(overrides.channels ?? ''),
    keys: String(overrides.keys ?? ''),
    stackRewards: overrides.stackRewards,
  }
}

// 用文本保存草稿，防止 number 控件把未完成的输入误当成清空配置。
export function readQuotaDraft(draft: QuotaDraft) {
  const limits = { ...defaultResourceOverrides }
  for (const kind of resourceKinds) {
    const raw = draft[kind].trim()
    if (raw === '') continue
    const value = Number(raw)
    if (!/^\d+$/.test(raw) || !resourceOverridesSchema.shape[kind].safeParse(value).success) {
      const range = kind === 'channels' ? '2 至 64' : '0 至 1,000,000'
      return {
        issue: resourceLabels[kind] + '请填写 ' + range + ' 的整数，或留空使用默认值。',
        kind,
      }
    }
    limits[kind] = value
  }
  limits.stackRewards = limits.accounts === null || draft.stackRewards
  return { limits }
}
