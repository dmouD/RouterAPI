import type { Managed, QuotaWindow } from './quota.ts'
import type { PlanPoolOrder } from './workspace.ts'

// 借鉴 yetone/magpie（internal/routes/strategies.go 与 internal/gateway/affinity.go）的号池调度规则：
// - 以三层健康分档（充裕 / 速率窗口偏低 / 近乎耗尽）保护短窗口不轻易撞 429，同时保留快重置周额度的消耗机会；
// - 支持 Smart（最快重置优先）、Pace（每小时剩余额度防浪费 + 10% 带宽防抖）、LeastUsed（余量最充裕）；
// - 对未知额度或已过重置时间的窗口不做零值或满额猜测；
// - 结合会话亲和（空闲 60 分钟失效）与近期 Token 1 小时半衰期负载。
export const LOW_SHARE = 90
export const USED_SHARE = 98
export const AFFINITY_TTL_MS = 60 * 60_000
export const TOKEN_HALF_LIFE_MS = 60 * 60_000
const HOUR_MS = 60 * 60_000
const FRESH_WEEK_HOURS = 168
const MIN_PACE_HOURS = 0.25

export type PlanSeatInput = {
  id: string
  management?: Managed
  recentTokens?: number
}

export type SeatQuota = {
  known: boolean
  used: number
  weekLow: boolean
  soon: number[]
  pace: number
  hasCredits: boolean
  tier: 0 | 1 | 2
}

function isBudgetWindow(w: QuotaWindow): boolean {
  if (w.minutes !== null) return w.minutes >= 1440
  return w.kind === 'secondary'
}

function windowSpanMinutes(w: QuotaWindow): number {
  if (w.minutes !== null && w.minutes > 0) return w.minutes
  return w.kind === 'secondary' ? FRESH_WEEK_HOURS * 60 : 300
}

function parsePositiveCredits(balance: string | null | undefined, unlimited: boolean): boolean {
  if (unlimited) return true
  if (!balance) return false
  const n = Number(balance)
  return Number.isFinite(n) && n > 0
}

export function decayTokens(
  prevTokens: number,
  prevAt: number,
  now: number,
  addTokens = 0,
): number {
  const elapsed = Math.max(0, now - prevAt)
  const decayed = prevTokens > 0 ? prevTokens * 0.5 ** (elapsed / TOKEN_HALF_LIFE_MS) : 0
  return decayed + Math.max(0, addTokens)
}

export function inspectSeatQuota(management: Managed | undefined, now: number): SeatQuota {
  const fallback: SeatQuota = {
    known: false,
    used: 0,
    weekLow: false,
    soon: [],
    pace: 100 / FRESH_WEEK_HOURS,
    hasCredits: false,
    tier: 0,
  }
  if (!management || !management.nextAt || !management.checkedAt) return fallback
  const main =
    management.snapshot.buckets.find((b) => b.id === 'codex') ?? management.snapshot.buckets[0]
  if (!main) return fallback
  const hasCredits = parsePositiveCredits(main.balance, main.unlimited)
  // 已过重置时间的窗口处于待同步状态，不把旧百分比当作当前余量。
  const active = main.windows.filter((w) => w.resetsAt === null || w.resetsAt > now)
  if (!active.length) return { ...fallback, hasCredits }

  let used = 0
  let rateCapUsed = 0
  let budgetUsed = 0
  for (const w of active) {
    const share = Math.max(0, Math.min(100, 100 - w.remaining))
    if (share > used) used = share
    if (isBudgetWindow(w)) {
      if (share > budgetUsed) budgetUsed = share
    } else if (share > rateCapUsed) {
      rateCapUsed = share
    }
  }

  // Magpie WeekLow 规则：仅周窗口达到 90%~<98% 且短速率窗口仍充裕时，不降档，避免临近周重置时额度被白白浪费。
  const weekLow = budgetUsed >= LOW_SHARE && budgetUsed < USED_SHARE && rateCapUsed < LOW_SHARE
  const tier: 0 | 1 | 2 = used >= USED_SHARE ? 2 : used >= LOW_SHARE && !weekLow ? 1 : 0

  const bySpanDesc = [...active].sort((a, b) => windowSpanMinutes(b) - windowSpanMinutes(a))
  const soon = bySpanDesc.map((w) =>
    w.resetsAt !== null && w.resetsAt > now ? w.resetsAt : now + windowSpanMinutes(w) * 60_000,
  )

  const paceWindow = bySpanDesc[0]
  const remaining = Math.max(0, Math.min(100, paceWindow.remaining))
  const hoursLeft =
    paceWindow.resetsAt !== null && paceWindow.resetsAt > now
      ? Math.max(MIN_PACE_HOURS, (paceWindow.resetsAt - now) / HOUR_MS)
      : windowSpanMinutes(paceWindow) / 60
  const pace = remaining / hoursLeft

  return { known: true, used, weekLow, soon, pace, hasCredits, tier }
}

function spentRank(q: SeatQuota): number {
  if (q.used < 100 && q.hasCredits) return 0
  if (q.used < 100) return 1
  if (q.hasCredits) return 2
  return 3
}

function compareSpent(a: SeatQuota, b: SeatQuota): number {
  const rankDiff = spentRank(a) - spentRank(b)
  if (rankDiff !== 0) return rankDiff
  return a.used - b.used
}

function truncateHour(ms: number): number {
  return Math.floor(ms / HOUR_MS)
}

function compareSmart(a: SeatQuota, b: SeatQuota): number {
  if (a.tier !== b.tier) return a.tier - b.tier
  if (a.tier === 2) return compareSpent(a, b)
  if (a.tier === 1) return a.used - b.used
  const count = Math.max(a.soon.length, b.soon.length)
  for (let k = 0; k < count; k++) {
    const ha = k < a.soon.length ? truncateHour(a.soon[k]) : 0
    const hb = k < b.soon.length ? truncateHour(b.soon[k]) : 0
    if (ha === hb) continue
    if (ha === 0 || hb === 0) return hb === 0 ? -1 : 1
    return ha - hb
  }
  return 0
}

function orderByPace(quotas: SeatQuota[], tokens: number[]): number[] {
  const tier0: number[] = []
  for (let i = 0; i < quotas.length; i++) {
    if (quotas[i].tier === 0) tier0.push(i)
  }
  tier0.sort((a, b) => quotas[b].pace - quotas[a].pace || a - b)

  // Magpie 10% 带宽分桶：pace 相差在 10% 以内归为同档，减少接近账号间来回切号打碎 Prompt Cache。
  const band = new Array<number>(quotas.length).fill(0)
  let top = 0
  for (let k = 0; k < tier0.length; k++) {
    const idx = tier0[k]
    const p = quotas[idx].pace
    if (k === 0 || p < 0.9 * top) {
      top = p
      if (k > 0) band[idx] = band[tier0[k - 1]] + 1
    } else {
      band[idx] = band[tier0[k - 1]]
    }
  }

  const order = quotas.map((_, i) => i)
  order.sort((a, b) => {
    const qa = quotas[a]
    const qb = quotas[b]
    if (qa.tier !== qb.tier) return qa.tier - qb.tier
    if (qa.tier === 2) return compareSpent(qa, qb) || a - b
    if (qa.tier === 1) return qa.used - qb.used || a - b
    if (band[a] !== band[b]) return band[a] - band[b]
    if (tokens[a] !== tokens[b]) return tokens[a] - tokens[b]
    return a - b
  })
  return order
}

function leastUsedPlace(q: SeatQuota): number {
  // Magpie #4535：未知额度（used=0）不抢在已知且充裕的账号之前，仍排在偏低和耗尽之前。
  if (q.tier === 0 && q.known) return 0
  if (q.tier === 0) return 1
  return q.tier + 1
}

function orderByLeastUsed(quotas: SeatQuota[], tokens: number[]): number[] {
  const order = quotas.map((_, i) => i)
  order.sort((a, b) => {
    const qa = quotas[a]
    const qb = quotas[b]
    const pa = leastUsedPlace(qa)
    const pb = leastUsedPlace(qb)
    if (pa !== pb) return pa - pb
    if (qa.tier === 2 && qb.tier === 2) return compareSpent(qa, qb) || a - b
    if (qa.used !== qb.used) return qa.used - qb.used
    if (tokens[a] !== tokens[b]) return tokens[a] - tokens[b]
    return a - b
  })
  return order
}

/**
 * 按指定调度策略对当前可用账号索引排序，并在允许时应用同会话亲和。
 * 返回值为输入数组 `seats` 的下标排列（首位即首选账号，后续用于无感故障转移）。
 */
export function orderPlanSeats(
  seats: readonly PlanSeatInput[],
  strategy: PlanPoolOrder,
  now: number,
  affinityProfileId?: string,
  cursor = 0,
): number[] {
  if (seats.length <= 1) return seats.map((_, i) => i)
  if (strategy === 'round_robin') {
    const sticky = seats.findIndex((s) => s.id === affinityProfileId)
    const start = sticky < 0 ? cursor : sticky
    return seats.map((_, i) => (start + i) % seats.length)
  }
  const quotas = seats.map((s) => inspectSeatQuota(s.management, now))
  const tokens = seats.map((s) => Math.max(0, s.recentTokens ?? 0))

  let ordered: number[]
  if (strategy === 'smart') {
    ordered = seats.map((_, i) => i).sort((a, b) => compareSmart(quotas[a], quotas[b]) || a - b)
  } else if (strategy === 'pace') {
    ordered = orderByPace(quotas, tokens)
  } else if (strategy === 'least_used') {
    ordered = orderByLeastUsed(quotas, tokens)
  } else {
    ordered = seats.map((_, i) => i)
  }

  // 使用额度排序时，仍未耗尽的会话账号可以优先复用。
  if (affinityProfileId) {
    const pos = ordered.findIndex(
      (idx) => seats[idx].id === affinityProfileId && quotas[idx].tier < 2,
    )
    if (pos > 0) {
      const [sticky] = ordered.splice(pos, 1)
      ordered.unshift(sticky)
    }
  }
  return ordered
}
