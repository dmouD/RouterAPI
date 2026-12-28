import { describe, expect, it } from 'vitest'
import {
  decayTokens,
  inspectSeatQuota,
  orderPlanSeats,
  type PlanSeatInput,
} from '../../src/lib/plan-scheduler'
import type { Managed, QuotaWindow } from '../../src/lib/quota'

const HOUR = 60 * 60_000
const NOW = Date.UTC(2026, 11, 28, 12, 0, 0)

function makeManaged(
  windows: QuotaWindow[],
  options: {
    balance?: string | null
    unlimited?: boolean
    nextAt?: number
    checkedAt?: number
  } = {},
): Managed {
  return {
    snapshot: {
      plan: 'plus',
      buckets: [
        {
          id: 'codex',
          windows,
          balance: options.balance ?? null,
          unlimited: options.unlimited ?? false,
        },
      ],
      resetCredits: null,
    },
    checkedAt: options.checkedAt ?? NOW - 60_000,
    nextAt: options.nextAt ?? NOW + 300_000,
    error: '',
  }
}

function weekAndFive(
  fiveRemaining: number,
  fiveHoursLeft: number | null,
  weekRemaining: number,
  weekHoursLeft: number | null,
  options?: { balance?: string | null; unlimited?: boolean },
) {
  return makeManaged(
    [
      {
        kind: 'primary',
        remaining: fiveRemaining,
        minutes: 300,
        resetsAt: fiveHoursLeft === null ? null : NOW + fiveHoursLeft * HOUR,
      },
      {
        kind: 'secondary',
        remaining: weekRemaining,
        minutes: 10080,
        resetsAt: weekHoursLeft === null ? null : NOW + weekHoursLeft * HOUR,
      },
    ],
    options,
  )
}

describe('Magpie 风格套餐号池调度算法', () => {
  it('Smart：按最快周重置优先，仅周窗口偏低且 5 小时充裕时不降档，5 小时 ≥ 90% 或耗尽降档', () => {
    const seats: PlanSeatInput[] = [
      // a: 周窗口 70h 后重置，余量充裕
      { id: 'a', management: weekAndFive(80, 3, 70, 70) },
      // b: 仅周窗口已用 92%（剩 8%），但 5 小时充裕（剩 80%），且 5h 后重置 -> WeekLow 留在 Tier 0 最优先
      { id: 'b', management: weekAndFive(80, 4, 8, 5) },
      // c: 5 小时窗口已用 92%（剩 8%）-> 降档到 Tier 1
      { id: 'c', management: weekAndFive(8, 1, 80, 2) },
      // d: 100% 耗尽且无点数 -> Tier 2 垫底
      { id: 'd', management: weekAndFive(0, 2, 0, 1) },
      // e: 100% 耗尽但有可用点数 -> Tier 2 中排在无点数 d 之前
      { id: 'e', management: weekAndFive(0, 2, 0, 1, { balance: '12.5' }) },
      // f: 无管理快照（未知额度）-> Tier 0，但排在已知重置时间账号之后
      { id: 'f' },
    ]
    const ids = orderPlanSeats(seats, 'smart', NOW).map((i) => seats[i].id)
    expect(ids).toEqual(['b', 'a', 'f', 'c', 'e', 'd'])
  })

  it('Smart：已过重置时间的过期窗口视为待同步未知，不误当 0% 或耗尽', () => {
    const stale = makeManaged([
      { kind: 'primary', remaining: 0, minutes: 300, resetsAt: NOW - 1000 },
      { kind: 'secondary', remaining: 0, minutes: 10080, resetsAt: NOW - 1000 },
    ])
    const q = inspectSeatQuota(stale, NOW)
    expect(q.known).toBe(false)
    expect(q.tier).toBe(0)
  })

  it('Pace：按每小时剩余周额度降序，90%/2h 优于 3%/1h，且 10% 带宽内按近期 Token 与原顺序防抖', () => {
    const seats: PlanSeatInput[] = [
      // lowLeft: 剩 3% / 1h = 3.0 %/h
      { id: 'lowLeft', management: weekAndFive(80, 3, 3, 1), recentTokens: 0 },
      // highWaste: 剩 90% / 2h = 45.0 %/h（最可能浪费）
      { id: 'highWaste', management: weekAndFive(80, 3, 90, 2), recentTokens: 5000 },
      // nearHigh: 剩 85% / 2h = 42.5 %/h（在 highWaste 的 10% 带宽内：42.5 >= 40.5），但近期 Token 更低
      { id: 'nearHigh', management: weekAndFive(80, 3, 85, 2), recentTokens: 1000 },
      // fresh: 未开始的整周 100% / 168h ≈ 0.595 %/h
      { id: 'fresh', management: weekAndFive(100, null, 100, null), recentTokens: 0 },
    ]
    const ids = orderPlanSeats(seats, 'pace', NOW).map((i) => seats[i].id)
    expect(ids).toEqual(['nearHigh', 'highWaste', 'lowLeft', 'fresh'])
  })

  it('LeastUsed：余量最充裕优先，未知额度不抢在已知充裕账号之前，同比例按近期 Token 排序', () => {
    const seats: PlanSeatInput[] = [
      // unknown: 未同步额度 -> Place 1（不能当成 0% 抢占已知充裕账号）
      { id: 'unknown', recentTokens: 0 },
      // used40Heavy: 已用 40%，近期 Token 高
      { id: 'used40Heavy', management: weekAndFive(60, 3, 70, 48), recentTokens: 9000 },
      // used40Light: 已用 40%，近期 Token 低
      { id: 'used40Light', management: weekAndFive(60, 3, 70, 48), recentTokens: 1000 },
      // used15: 已用 15%（最充裕）
      { id: 'used15', management: weekAndFive(85, 3, 90, 48), recentTokens: 5000 },
      // nearCap: 5 小时已用 95% -> Place 2（排在未知额度之后）
      { id: 'nearCap', management: weekAndFive(5, 2, 80, 48), recentTokens: 0 },
    ]
    const ids = orderPlanSeats(seats, 'least_used', NOW).map((i) => seats[i].id)
    expect(ids).toEqual(['used15', 'used40Light', 'used40Heavy', 'unknown', 'nearCap'])
  })

  it('智能调度优先复用同会话账号，接近耗尽时释放', () => {
    const seats: PlanSeatInput[] = [
      { id: 'a', management: weekAndFive(90, 3, 90, 10) },
      { id: 'b', management: weekAndFive(80, 3, 80, 80) },
      { id: 'spent', management: weekAndFive(1, 2, 1, 2) },
    ]
    // Smart 本应先选 a（10h 后重置），但会话亲和将未耗尽的 b 提到首位
    expect(orderPlanSeats(seats, 'smart', NOW, 'b').map((i) => seats[i].id)).toEqual([
      'b',
      'a',
      'spent',
    ])
    // 亲和账号已耗尽（tier=2）时释放亲和，恢复正常策略顺序
    expect(orderPlanSeats(seats, 'smart', NOW, 'spent').map((i) => seats[i].id)).toEqual([
      'a',
      'b',
      'spent',
    ])
  })

  it('轮询从会话账号开始，绑定失效或新会话才按游标选择，后备顺序循环且不重复', () => {
    const seats = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
    expect(orderPlanSeats(seats, 'round_robin', NOW, 'b', 2)).toEqual([1, 2, 0])
    expect(orderPlanSeats(seats, 'round_robin', NOW, 'removed', 2)).toEqual([2, 0, 1])
    expect(orderPlanSeats(seats, 'round_robin', NOW, undefined, 0)).toEqual([0, 1, 2])
  })

  it('近期 Token 按 1 小时半衰期平滑衰减', () => {
    expect(decayTokens(1000, NOW, NOW + HOUR)).toBeCloseTo(500, 5)
    expect(decayTokens(1000, NOW, NOW + 2 * HOUR, 250)).toBeCloseTo(500, 5)
    expect(decayTokens(1000, NOW, NOW - 1000, 100)).toBeCloseTo(1100, 5)
  })
})
