import { test, expect } from 'vitest'
import { benchmarkNames, type Usage } from '../../src/lib/workspace'
import {
  cacheTotals,
  columns,
  cost,
  distribution,
  exportUsage,
  hour,
  share,
  summary,
  tokens,
  within,
} from '../../src/lib/usage'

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

test('三组智商测试区分套餐用量、普通密钥费用和缺少单价的记录', () => {
  for (const task of benchmarkNames) {
    const plan: Usage = { ...entry, task: `ChatGPT ${task}`, cost: null }
    expect(columns.计费模式(plan)).toBe('ChatGPT 套餐')
    expect(columns.费用(plan)).toBe('—')
    expect(columns.计费模式({ ...entry, task })).toBe('按量估算')
    expect(columns.计费模式({ ...entry, task, cost: null })).toBe('未估算')
  }
})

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

test('按时间范围合计已上报的缓存和输入，明确的零命中计入分母', () => {
  const now = 26 * hour
  const rows = [
    entry,
    { ...entry, time: now, input: 90, cached: 0, cacheReported: true },
    { ...entry, time: now, input: 1000, cached: 0, cacheReported: false },
    { ...entry, time: now, input: 0, cached: 0, cacheReported: true },
  ]
  const week = summary(within(rows, '近 7 天', now))
  expect(week).toMatchObject({ input: 1100, cached: 2, cacheInput: 100 })
  expect(share(week.cached, week.cacheInput)).toBe('2%')
  const day = summary(within(rows, '近 24 小时', now))
  expect(share(day.cached, day.cacheInput)).toBe('0%')
  for (const subset of [[], rows.slice(2)]) {
    const totals = cacheTotals(subset)
    expect(share(totals.cached, totals.cacheInput)).toBe('—')
  }
})

test('明细与 CSV 区分缓存未上报、零命中和零输入', () => {
  const rows = [
    entry,
    { ...entry, cached: 0, cacheReported: false },
    { ...entry, cached: 0, cacheReported: true },
    { ...entry, input: 0, cached: 0, cacheReported: true },
  ]
  expect(rows.map(columns.缓存命中率)).toEqual(['20%', '—', '0%', '—'])
  expect(exportUsage(rows, ['缓存', '缓存命中率'])).toBe(
    '\ufeff"缓存","缓存命中率"\r\n"2","20%"\r\n"—","—"\r\n"0","0%"\r\n"0","—"',
  )
})

test('缓存命中率保留一位小数，避免将部分命中显示为零或全部命中', () => {
  expect(share(1, 3)).toBe('33.3%')
  expect(share(1, 10000)).toBe('<0.1%')
  expect(share(9999, 10000)).toBe('>99.9%')
  expect(share(10, 10)).toBe('100%')
})

test('CSV 仅包含指定列，处理引号、逗号和公式前缀', () => {
  const text = exportUsage([entry, { ...entry, keyName: '=1+1' }], ['API 密钥', 'TOKEN'])
  expect(text).toContain('"cmd,""sample""","110"')
  expect(text).toContain("'=1+1")
  expect(text).not.toContain('gpt-5.5')
})
