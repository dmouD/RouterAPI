import { z } from 'zod'
import { canAdmin, type AdminAccess } from '../src/lib/admin-permissions.ts'
import {
  defaultResourceOverrides,
  quotaFilters,
  resolveResourceLimits,
  resourceKinds,
  resourceLabels,
  resourceOverridesSchema,
  resourceQuotaSchema,
  resourceQuotasSchema,
  type ResourceKind,
  type ResourceLimits,
  type ResourceOverrides,
  type ResourceQuota,
  type ResourceUsage,
} from '../src/lib/resource-quotas.ts'
import {
  adminPage,
  adminPageSize,
  adminUserId,
  maskEmail,
  recordAdminAction,
} from './admin-common.ts'
import { adminAccess, adminRoleSql } from './admin-permissions.ts'
import { Problem, requireThat } from './config.ts'
import type { Store } from './store.ts'

const target = z.strictObject({ userId: adminUserId })
const change = target.extend({
  revision: z.int().nonnegative(),
  reason: z.string().trim().min(1).max(200),
})
const update = change.extend({ overrides: resourceOverridesSchema })
const query = z.strictObject({
  page: adminPage,
  search: z.string().trim().max(254).toLowerCase().default(''),
  filter: z.enum(quotaFilters).default('all'),
})

const tables: Record<ResourceKind, string> = {
  accounts: 'accounts',
  profiles: 'chatgpt_profiles',
  lines: 'lines',
  channels: 'channels',
  keys: 'keys',
}
// 每条记录占一个名额，包含已停用的密钥、未入池的套餐账号和默认渠道。
const counts = resourceKinds
  .map((kind) => `(SELECT count(*) FROM ${tables[kind]} WHERE owner=u.id) AS ${kind}`)
  .join(', ')
const settings = `q.accounts AS capAccounts,q.profiles AS capProfiles,q.lines AS capLines,
  q.channels AS capChannels,q.keys AS capKeys,coalesce(q.stackRewards,1) AS stackRewards,
  coalesce(q.revision,0) AS revision,
  (SELECT count(*)*2 FROM users WHERE inviter=u.id AND activated=1) AS reward`
const source = 'FROM users u LEFT JOIN resource_quotas q ON q.owner=u.id'
type Settings = {
  capAccounts: number | null
  capProfiles: number | null
  capLines: number | null
  capChannels: number | null
  capKeys: number | null
  stackRewards: number
  reward: number
  revision: number
}
type QuotaRow = Settings & ResourceUsage & Pick<ResourceQuota, 'id' | 'email' | 'role'>

function overridesOf(row: Settings): ResourceOverrides {
  return {
    accounts: row.capAccounts,
    profiles: row.capProfiles,
    lines: row.capLines,
    channels: row.capChannels,
    keys: row.capKeys,
    stackRewards: !!row.stackRewards,
  }
}

export function resourceLimits(db: Store, owner: string): ResourceLimits {
  const row = db.one<Settings>(`SELECT ${settings} ${source} WHERE u.id=?`, owner)
  requireThat(row, 404, '未找到该用户')
  return resolveResourceLimits(overridesOf(row), row.reward)
}

export function resourceUsage(db: Store, owner: string): ResourceUsage {
  const row = db.one<ResourceUsage>(`SELECT ${counts} FROM users u WHERE u.id=?`, owner)
  requireThat(row, 404, '未找到该用户')
  return row
}

export class ResourceQuotaExceeded extends Problem {
  constructor(kind: ResourceKind, limit: number) {
    super(409, `${resourceLabels[kind]}已达到配额上限（${limit}），请联系管理员调整配额`)
  }
}

// 创建操作在同一写事务内检查与落库。远程校验前可额外预检，最终仍以写入时的配额为准。
export function requireResourceSlot(db: Store, owner: string, kind: ResourceKind) {
  const limit = resourceLimits(db, owner)[kind]
  const used = db.one<{ n: number }>(
    `SELECT count(*) AS n FROM ${tables[kind]} WHERE owner=?`,
    owner,
  )!.n
  if (limit !== null && used >= limit) throw new ResourceQuotaExceeded(kind, limit)
  return used
}

function asQuota(row: QuotaRow, actor: string, access: AdminAccess): ResourceQuota {
  const overrides = overridesOf(row)
  const { id, email, role, revision, accounts, profiles, lines, channels, keys } = row
  return {
    id,
    email: maskEmail(email),
    role,
    editable:
      access.role === 'owner' || (canAdmin(access, 'quotas') && id !== actor && role === 'user'),
    used: { accounts, profiles, lines, channels, keys },
    overrides,
    limits: resolveResourceLimits(overrides, row.reward),
    revision,
    custom: resourceKinds.some((kind) => overrides[kind] !== null),
  }
}

const columns = `u.id,u.email,u.joined,${adminRoleSql} AS role,${settings},${counts}`
const defaults = resolveResourceLimits(defaultResourceOverrides, 0)
const effective = {
  accounts: `(coalesce(capAccounts,${defaults.accounts})+reward*stackRewards)`,
  profiles: 'capProfiles',
  lines: `coalesce(capLines,${defaults.lines})`,
  channels: `coalesce(capChannels,${defaults.channels})`,
  keys: 'capKeys',
}
// 展开固定的资源白名单。不限的两项与 NULL 比较时不会使整行被误判为接近上限。
function matches(condition: (kind: ResourceKind, limit: string) => string) {
  return resourceKinds.map((kind) => `coalesce(${condition(kind, effective[kind])},0)`).join(' OR ')
}
const full = matches((kind, limit) => `${kind}>=${limit}`)
const filters = {
  all: '1',
  custom: 'coalesce(capAccounts,capProfiles,capLines,capChannels,capKeys) IS NOT NULL',
  full,
  over: matches((kind, limit) => `${kind}>${limit}`),
  near: `NOT (${full}) AND (${matches((kind, limit) => `${kind}*5>=${limit}*4`)})`,
}
const countFilters = quotaFilters
  .map((key) => `count(*) FILTER (WHERE ${filters[key]}) AS "${key}"`)
  .join(', ')

export function listResourceQuotas(db: Store, actor: string, input: unknown) {
  const { page: requested, search, filter } = query.parse(input)
  const where = search ? (search.includes('@') ? 'WHERE u.email=?' : 'WHERE instr(u.id,?)>0') : ''
  const from = `FROM (SELECT ${columns} ${source} ${where}) WHERE ${filters[filter]}`
  const args = search ? [search] : []
  // 先按搜索范围汇总一次。五个筛选项复用每位用户的计数，页数与卡片使用相同的条件。
  const totals = db.one<Record<(typeof quotaFilters)[number], number>>(
    `WITH resources AS MATERIALIZED (SELECT ${settings},${counts} ${source} ${where})
      SELECT ${countFilters} FROM resources`,
    ...args,
  )!
  const total = totals[filter]
  const page = Math.min(requested, Math.max(1, Math.ceil(total / adminPageSize)))
  const access = adminAccess(db, actor)
  const rows = db.all<QuotaRow>(
    `SELECT * ${from} ORDER BY joined DESC,id DESC LIMIT ? OFFSET ?`,
    Date.now(),
    ...args,
    adminPageSize,
    (page - 1) * adminPageSize,
  )
  recordAdminAction(db, actor, 'quotas')
  return resourceQuotasSchema.parse({
    items: rows.map((row) => asQuota(row, actor, access)),
    counts: totals,
    page,
    pageSize: adminPageSize,
    total,
  })
}

function quotaFor(db: Store, actor: string, userId: string) {
  const row = db.one<QuotaRow>(`SELECT ${columns} ${source} WHERE u.id=?`, Date.now(), userId)
  requireThat(row, 404, '未找到该用户')
  return resourceQuotaSchema.parse(asQuota(row, actor, adminAccess(db, actor)))
}

export function getResourceQuota(db: Store, actor: string, input: unknown) {
  const { userId } = target.parse(input)
  const quota = quotaFor(db, actor, userId)
  recordAdminAction(db, actor, 'quota', userId)
  return quota
}

function describe(quota: ResourceQuota, kind: ResourceKind) {
  const value = quota.overrides[kind]
  const config =
    value === null
      ? '默认'
      : kind === 'accounts' && quota.overrides.stackRewards
        ? value + '+邀请奖励'
        : String(value)
  return `${config}（生效 ${quota.limits[kind] ?? '不限'}）`
}

function save(
  db: Store,
  actor: string,
  input: z.infer<typeof change>,
  overrides: ResourceOverrides,
) {
  const { userId, revision, reason } = input
  return db.atomic(() => {
    const before = quotaFor(db, actor, userId)
    requireThat(before.editable, 403, '仅超级管理员可修改管理员或自己的资源配额')
    requireThat(before.revision === revision, 409, '资源配额已变更，请刷新后再试')
    const changed = resourceKinds.filter(
      (kind) =>
        before.overrides[kind] !== overrides[kind] ||
        (kind === 'accounts' && before.overrides.stackRewards !== overrides.stackRewards),
    )
    requireThat(changed.length, 409, '配额未发生变化')
    // 恢复默认也保留版本号，防止先修改再重置后，早期打开的窗口覆盖本次操作。
    db.run(
      `INSERT INTO resource_quotas(owner,accounts,profiles,lines,channels,keys,stackRewards,revision)
      VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(owner) DO UPDATE SET accounts=excluded.accounts,profiles=excluded.profiles,
      lines=excluded.lines,channels=excluded.channels,keys=excluded.keys,
      stackRewards=excluded.stackRewards,revision=excluded.revision`,
      userId,
      overrides.accounts,
      overrides.profiles,
      overrides.lines,
      overrides.channels,
      overrides.keys,
      +overrides.stackRewards,
      revision + 1,
    )
    const after = quotaFor(db, actor, userId)
    const differences = changed
      .map((kind) => `${resourceLabels[kind]} ${describe(before, kind)} → ${describe(after, kind)}`)
      .join('\n')
    recordAdminAction(
      db,
      actor,
      after.custom ? 'update-quota' : 'reset-quota',
      userId,
      `${differences}\n调整原因　${reason}`,
    )
    return after
  })
}

export function updateResourceQuota(db: Store, actor: string, input: unknown) {
  const values = update.parse(input)
  return save(db, actor, values, values.overrides)
}

export function resetResourceQuota(db: Store, actor: string, input: unknown) {
  return save(db, actor, change.parse(input), defaultResourceOverrides)
}
