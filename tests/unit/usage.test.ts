import { test, expect } from 'vitest'
import type { Usage } from '../../src/lib/workspace'
import { cost, distribution, exportUsage, hour, summary, tokens, within } from '../../src/lib/usage'

const entry: Usage = {
  id: '1',
  accountName: 'main',
  ip: '127.0.0.1',
  endpoint: '/v1/responses',
  status: 200,
  cached: 2,
  cost: 0.0001,
  stream: true,
  task: '鹈鹕测试',
  model: 'gpt-5.5',
  keyId: 'local',
  keyName: 'cmd,"sample"',
  time: hour,
  input: 10,
  output: 100,
  duration: 800,
  strength: 'medium',
  variant: false,
}
const history = [entry, { ...entry, time: hour * 25, duration: 1000 }]

test('范围边界、汇总和模型分布使用相同记录', () => {
  expect(within(history, '近 24 小时', hour * 25)).toHaveLength(2)
  expect(within(history, '近 24 小时', hour * 25 + 1)).toHaveLength(1)
  expect(summary(history)).toMatchObject({
    tokens: 220,
    cached: 4,
    requests: 2,
    duration: 900,
    cost: 2 * cost(entry),
  })
  expect(summary([...history, { ...entry, cost: null }]).cost).toBeNull()
  expect(summary([]).duration).toBe(0)
  expect(distribution(history, (h) => h.model, tokens)).toEqual([['gpt-5.5', 220]])
})

test('CSV 仅包含指定列，处理引号、逗号和公式前缀', () => {
  const text = exportUsage([entry, { ...entry, keyName: '=1+1' }], ['API 密钥', 'TOKEN'])
  expect(text).toContain('"cmd,""sample""","110"')
  expect(text).toContain("'=1+1")
  expect(text).not.toContain('gpt-5.5')
})
