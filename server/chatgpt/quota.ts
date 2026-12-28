import { z } from 'zod'
import type { Quota, QuotaWindow } from '../../src/lib/quota.ts'
import { Problem, requireThat } from '../config.ts'
import { CodexError, type CodexClient } from './codex.ts'

const rateWindow = z
  .object({
    usedPercent: z.number().nonnegative(),
    windowDurationMins: z.number().int().positive().nullish().catch(null),
    resetsAt: z.number().int().positive().max(8640000000000).nullish().catch(null),
  })
  .nullish()
  .catch(null)
const bucketId = z.string().regex(/^[a-z0-9_.:-]{1,80}$/i)
const rateBucket = z.object({
  limitId: bucketId.nullish().catch(null),
  primary: rateWindow,
  secondary: rateWindow,
  credits: z
    .object({
      unlimited: z.boolean().catch(false),
      balance: z
        .string()
        .regex(/^\d{1,18}(?:\.\d{1,8})?$/)
        .nullish()
        .catch(null),
    })
    .nullish()
    .catch(null),
})
const rateLimits = z.object({
  rateLimits: rateBucket.nullish(),
  rateLimitsByLimitId: z.record(z.string(), rateBucket).nullish(),
  rateLimitResetCredits: z
    .object({ availableCount: z.number().int().nonnegative() })
    .nullish()
    .catch(null),
})
const missingIdentity = '未读到 Codex 的 ChatGPT 登录身份，请重新进行管理授权'
const emptyAccount = z.object({ account: z.null().optional() })
const account = z.object({
  account: z.object({
    type: z.literal('chatgpt'),
    email: z.string().trim().min(1).max(320),
    planType: z
      .enum([
        'free',
        'go',
        'plus',
        'pro',
        'prolite',
        'team',
        'business',
        'enterprise',
        'edu',
        'self_serve_business_usage_based',
        'enterprise_cbp_usage_based',
        'unknown',
      ])
      .catch('unknown'),
  }),
})

export type CodexAccount = z.infer<typeof account>['account']

export async function readAccount(client: CodexClient): Promise<CodexAccount | null> {
  const raw = await client.call('account/read', { refreshToken: false })
  const read = account.safeParse(raw)
  if (read.success) return read.data.account
  if (emptyAccount.safeParse(raw).success) return null
  throw new Problem(409, missingIdentity)
}

export function matchAccount(current: CodexAccount | null, email: string) {
  requireThat(current, 409, missingIdentity)
  requireThat(
    email && current.email.toLowerCase() === email.trim().toLowerCase(),
    409,
    '管理授权与主授权邮箱不一致，已停止查询。请使用同一账号和工作区重新授权',
  )
  return current.planType
}

export async function verifyAccount(client: CodexClient, email: string) {
  return matchAccount(await readAccount(client), email)
}

// 仅按 Codex 公开的窗口和百分比显示。缺失值不会变成 0% 或满额。
export function parseQuota(raw: unknown, plan: string): Quota {
  const parsed = rateLimits.safeParse(raw)
  if (!parsed.success) throw new CodexError(502, '无法识别 Codex 额度响应', 'quota_schema_invalid')
  const { rateLimits: main, rateLimitsByLimitId: all, rateLimitResetCredits } = parsed.data
  const entries = new Map<string, z.infer<typeof rateBucket>>()
  if (main) entries.set(main.limitId ?? 'codex', main)
  for (const [key, bucket] of Object.entries(all ?? {})) {
    const id = bucket.limitId ?? bucketId.safeParse(key).data
    // 同一响应的分组数据可能只给窗口，点数仍在主条目中。仅合并相同的限额组。
    if (id) {
      const prior = entries.get(id)
      entries.set(id, { ...prior, ...bucket, credits: bucket.credits ?? prior?.credits })
    }
  }
  if (!entries.size && !rateLimitResetCredits) {
    throw new CodexError(502, 'Codex 暂未返回额度数据', 'quota_empty')
  }
  const buckets: Quota['buckets'] = []
  for (const [id, bucket] of entries) {
    const windows: QuotaWindow[] = []
    for (const kind of ['primary', 'secondary'] as const) {
      const w = bucket[kind]
      if (!w) continue
      windows.push({
        kind,
        remaining: Math.max(0, Math.round((100 - w.usedPercent) * 100) / 100),
        minutes: w.windowDurationMins ?? null,
        resetsAt: w.resetsAt ? w.resetsAt * 1000 : null,
      })
    }
    buckets.push({
      id,
      windows,
      balance: bucket.credits?.balance ?? null,
      unlimited: bucket.credits?.unlimited ?? false,
    })
  }
  return { plan, buckets, resetCredits: rateLimitResetCredits?.availableCount ?? null }
}

export async function readQuota(client: CodexClient, plan: string) {
  return parseQuota(await client.call('account/rateLimits/read'), plan)
}
