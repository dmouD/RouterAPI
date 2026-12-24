import { expect, it } from 'vitest'
import { parseQuota } from '../../server/chatgpt/quota'
import { remainingText, windowName } from '../../src/lib/quota'
import { planExample } from '../../src/lib/examples'

it('缺失或异常额度不会被当成零或满额，服务商不返回重置时间时不推算', () => {
  expect(() => parseQuota({}, 'free')).toThrow('暂未返回')
  const record = parseQuota(
    {
      rateLimits: {
        primary: { usedPercent: -1 },
        secondary: { windowDurationMins: 300 },
        credits: { balance: 'private-detail' },
      },
    },
    'go',
  )
  expect(record).toEqual({
    plan: 'go',
    buckets: [{ id: 'codex', windows: [], balance: null, unlimited: false }],
    resetCredits: null,
  })
  const another = parseQuota(
    { rateLimits: { primary: { usedPercent: 100.2 }, secondary: { usedPercent: 0 } } },
    'plus',
  )
  expect(another.buckets[0].windows.map((w) => w.remaining)).toEqual([0, 100])
  expect(another.buckets[0].windows[0].resetsAt).toBeNull()
})

it('额度按标识合并，区分重置时间、其他窗口以及服务端明确返回的零次重置', () => {
  const t = 1700000000
  const { buckets, resetCredits } = parseQuota(
    {
      rateLimits: { limitId: 'codex', primary: { usedPercent: 77 } },
      rateLimitsByLimitId: {
        codex: {
          limitId: 'codex',
          primary: { usedPercent: 12.6, windowDurationMins: 300, resetsAt: t },
        },
        special: {
          primary: { usedPercent: 52, windowDurationMins: 60 },
          secondary: { usedPercent: 88, windowDurationMins: 10080 },
        },
      },
      rateLimitResetCredits: { availableCount: 0 },
    },
    'plus',
  )
  expect(buckets).toHaveLength(2)
  const w = buckets[0].windows[0]
  expect(windowName(w)).toBe('5 小时')
  expect(remainingText(w, t * 1000 - 1)).toBe('87.4%')
  expect(remainingText(w, t * 1000)).toBe('待同步')
  expect(buckets[1].windows.map(windowName)).toEqual(['1 小时', '每周'])
  expect(resetCredits).toBe(0)
})

it('本机示例只使用独立套餐环境变量，切换账号指向和代码保持同步', () => {
  const pin = 'a'.repeat(32)
  for (const client of ['Python', 'Node.js', 'cURL'] as const) {
    const code = planExample(client, 'http://localhost:5173/v1', 'test-model', pin)
    expect(code).toContain('ROUTERAPI_PLAN_KEY')
    expect(code).toContain('test-model')
    expect(code).toContain('X-RouterAPI-Profile')
    expect(code).toContain(pin)
    expect(planExample(client, 'http://localhost:5173/v1', 'test-model', '')).not.toContain(
      'X-RouterAPI-Profile',
    )
  }
})
