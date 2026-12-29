import * as z from 'zod/mini'
import { adminRoles } from './admin-permissions.ts'

const count = z.int().check(z.nonnegative())
const timestamp = z.nullable(count)
const userSummary = {
  id: z.string(),
  email: z.string(),
  admin: z.boolean(),
  role: z.enum(adminRoles),
  joined: count,
  lastLogin: timestamp,
  lastCall: z.optional(timestamp),
  accountCount: count,
  profileCount: count,
  todayRequests: z.optional(count),
  todayTokens: z.optional(count),
  cached: z.optional(count),
  cacheInput: z.optional(count),
}

export const adminUsers = z.object({
  items: z.array(z.object(userSummary)),
  page: count,
  pageSize: count,
  total: count,
})

const scopedResources = z.object({
  api: count,
  activeApi: count,
  plan: count,
  activePlan: count,
})

export const adminNoteSchema = z.object({
  note: z.nullable(z.object({ content: z.string(), updated: count })),
})
export const adminUser = z.object({
  ...userSummary,
  note: z.optional(adminNoteSchema.shape.note),
  totp: z.boolean(),
  sessions: count,
  source: z.enum(['initial', 'invite', 'cdk', 'unknown']),
  inviterId: z.optional(z.nullable(z.string())),
  invited: z.optional(count),
  activated: z.optional(count),
  accounts: z.object({ normal: count, paused: count }),
  profiles: z.object({ pooled: count, paused: count }),
  management: z.object({ linked: count, failed: count, lastSync: timestamp }),
  lines: z.object({ total: count, healthy: count }),
  channels: scopedResources,
  keys: scopedResources,
})

export type AdminUser = z.infer<typeof adminUser>
export type AdminUserSummary = z.infer<typeof adminUsers>['items'][number]
