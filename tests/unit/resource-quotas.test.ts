import { expect, it } from 'vitest'
import {
  defaultResourceOverrides,
  resolveResourceLimits,
  resourceOverridesSchema,
} from '../../src/lib/resource-quotas'

it('资源配额区分沿用默认、固定为零、叠加邀请奖励和不限制', () => {
  const original = resolveResourceLimits(defaultResourceOverrides, 4)
  expect(original).toEqual({
    accounts: 14,
    profiles: null,
    lines: 10,
    channels: 64,
    keys: null,
    reward: 4,
    stackRewards: true,
  })
  const override = { accounts: 0, profiles: 0, lines: 0, keys: 0, channels: 2, stackRewards: false }
  expect(resolveResourceLimits(override, 4)).toEqual({ ...override, reward: 4 })
  expect(resolveResourceLimits({ ...override, stackRewards: true }, 4).accounts).toBe(4)
})

it('默认账号配额总是计入邀请奖励，渠道上限容纳内置渠道，数值只允许范围内的整数', () => {
  for (const valid of [
    { accounts: 0, stackRewards: false },
    { profiles: 1_000_000 },
    { channels: 2 },
    { channels: 64 },
  ]) {
    expect(
      resourceOverridesSchema.safeParse({ ...defaultResourceOverrides, ...valid }).success,
    ).toBe(true)
  }
  for (const invalid of [
    { profiles: 1_000_001 },
    { lines: -1 },
    { keys: '1' },
    { accounts: 0.1 },
    { stackRewards: false },
    { channels: 1 },
    { channels: 65 },
    { extra: 1 },
  ]) {
    expect(
      resourceOverridesSchema.safeParse({ ...defaultResourceOverrides, ...invalid }).success,
    ).toBe(false)
  }
})
