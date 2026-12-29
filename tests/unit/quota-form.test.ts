import { describe, expect, it } from 'vitest'
import { defaultResourceOverrides, resolveResourceLimits } from '../../src/lib/resource-quotas'
import {
  quotaDraft,
  quotaState,
  readQuotaDraft,
  resourceFull,
  sameOverrides,
} from '../../src/lib/quota-form'

describe('资源配额表单', () => {
  const initial = quotaDraft(defaultResourceOverrides)
  it('空白恢复默认，显式零、最大值和不计邀请的固定名额均可回填', () => {
    const overrides = {
      accounts: 0,
      profiles: null,
      lines: 1_000_000,
      channels: 2,
      keys: 1,
      stackRewards: false,
    }
    expect(readQuotaDraft(quotaDraft(overrides)).limits).toEqual(overrides)
    expect(readQuotaDraft({ ...initial, accounts: '  ', stackRewards: false }).limits).toEqual(
      defaultResourceOverrides,
    )
    expect(sameOverrides(overrides, { ...overrides })).toBe(true)
    expect(sameOverrides(overrides, { ...overrides, stackRewards: true })).toBe(false)
    expect(sameOverrides(overrides, { ...overrides, profiles: 0 })).toBe(false)
  })
  it('拒绝负数、小数、指数、超限和低于内置渠道数的上限', () => {
    for (const raw of ['-', '-1', '1.5', '1e2', '1000001', 'NaN', 'Infinity']) {
      const result = readQuotaDraft({ ...initial, keys: raw })
      expect(result.kind).toBe('keys')
      expect(result.limits).toBeUndefined()
    }
    for (const channels of ['0', '1', '65']) {
      expect(readQuotaDraft({ ...initial, channels }).kind).toBe('channels')
    }
  })
  it('区分不限、预警、已满与超额，按服务端资源总数判断能否新增', () => {
    expect(quotaState(20, null)).toBe('unlimited')
    expect(quotaState(7, 10)).toBe('available')
    expect(quotaState(8, 10)).toBe('near')
    expect(quotaState(10, 10)).toBe('full')
    expect(quotaState(0, 0)).toBe('full')
    expect(quotaState(2, 0)).toBe('over')
    const user = {
      quotas: resolveResourceLimits({ ...defaultResourceOverrides, channels: 2, keys: 0 }, 2),
      resourceUsage: { accounts: 10, profiles: 11, lines: 2, channels: 3, keys: 0 },
    }
    expect(resourceFull(user, 'accounts')).toBe(false)
    expect(resourceFull(user, 'profiles')).toBe(false)
    expect(resourceFull(user, 'channels')).toBe(true)
    expect(resourceFull(user, 'keys')).toBe(true)
  })
})
