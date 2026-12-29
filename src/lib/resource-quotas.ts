import * as z from 'zod/mini'
import { adminRoles } from './admin-permissions.ts'

export const resourceKinds = ['accounts', 'profiles', 'lines', 'channels', 'keys'] as const
export type ResourceKind = (typeof resourceKinds)[number]
export const resourceLabels: Record<ResourceKind, string> = {
  accounts: 'API Key 账号',
  profiles: 'ChatGPT 账号',
  lines: 'ISP 线路',
  channels: '渠道',
  keys: '工作空间密钥',
}
export const quotaFilters = ['all', 'custom', 'near', 'full', 'over'] as const

const count = z.int().check(z.nonnegative())
const cap = z.nullable(z.int().check(z.nonnegative(), z.lte(1_000_000)))
const channels = z.int().check(z.gte(2), z.lte(64))
export const resourceOverridesSchema = z
  .strictObject({
    accounts: cap,
    profiles: cap,
    lines: cap,
    channels: z.nullable(channels),
    keys: cap,
    stackRewards: z.boolean(),
  })
  .check(z.refine((value) => value.accounts !== null || value.stackRewards))
export type ResourceOverrides = z.infer<typeof resourceOverridesSchema>
export const defaultResourceOverrides: ResourceOverrides = {
  accounts: null,
  profiles: null,
  lines: null,
  channels: null,
  keys: null,
  stackRewards: true,
}

export const resourceLimitsSchema = z.object({
  accounts: count,
  profiles: z.nullable(count),
  lines: count,
  channels,
  keys: z.nullable(count),
  stackRewards: z.boolean(),
  reward: count,
})
export type ResourceLimits = z.infer<typeof resourceLimitsSchema>

// 配额配置中的 null 表示沿用默认值，生效值中的 null 表示不限制。生效上限为 0 时禁止新增。
export function resolveResourceLimits(
  overrides: ResourceOverrides,
  reward: number,
): ResourceLimits {
  return {
    accounts: (overrides.accounts ?? 10) + (overrides.stackRewards ? reward : 0),
    profiles: overrides.profiles,
    lines: overrides.lines ?? 10,
    channels: overrides.channels ?? 64,
    keys: overrides.keys,
    stackRewards: overrides.stackRewards,
    reward,
  }
}

export const resourceUsageSchema = z.object({
  accounts: count,
  profiles: count,
  lines: count,
  channels: count,
  keys: count,
})
export type ResourceUsage = z.infer<typeof resourceUsageSchema>
export const resourceQuotaSchema = z.object({
  id: z.string(),
  email: z.string(),
  role: z.enum(adminRoles),
  editable: z.boolean(),
  used: resourceUsageSchema,
  limits: resourceLimitsSchema,
  overrides: resourceOverridesSchema,
  revision: count,
  custom: z.boolean(),
})
export type ResourceQuota = z.infer<typeof resourceQuotaSchema>
export const resourceQuotasSchema = z.object({
  items: z.array(resourceQuotaSchema),
  counts: z.object({ all: count, custom: count, near: count, full: count, over: count }),
  page: count,
  pageSize: count,
  total: count,
})
