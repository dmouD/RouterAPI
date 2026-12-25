import { expect, it } from 'vitest'
import { selectOutlet } from '../../src/lib/workspace'

const main = { id: 'primary', exitIp: '203.0.113.1', healthy: 1 }
const backup = { id: 'backup', exitIp: '203.0.113.2', healthy: 1 }
const pair = { lineId: main.id, backupLineId: backup.id, backupExitIp: backup.exitIp }

it('线路顺序与默认线路不影响账号策略，只有显式自动切换才从主线转备用', () => {
  const lines = [backup, main]
  expect(selectOutlet(pair, lines)).toBe(main)
  expect(selectOutlet({ ...pair, policy: 'backup' }, lines)).toBe(backup)
  expect(selectOutlet({ ...pair, policy: 'backup' }, [main])).toBeUndefined()
  const failed = [backup, { ...main, healthy: 0 }]
  expect(selectOutlet(pair, failed)).toBeUndefined()
  expect(selectOutlet({ ...pair, policy: 'auto' }, failed)).toBe(backup)
  expect(selectOutlet({ ...pair, policy: 'auto' }, lines)).toBe(main)
})

it('套餐主线和备用必须匹配已确认 IP，缺失备线确认或复用主线时阻断', () => {
  const route = { ...pair, policy: 'auto', exitIp: '203.0.113.3' } as const
  expect(selectOutlet(route, [main, backup])).toBe(backup)
  expect(selectOutlet(route, [main, { ...backup, exitIp: '203.0.113.4' }])).toBeUndefined()
  expect(selectOutlet({ ...route, backupExitIp: undefined }, [main, backup])).toBeUndefined()
  expect(
    selectOutlet({ ...route, backupLineId: main.id, backupExitIp: main.exitIp }, [main]),
  ).toBeUndefined()
  expect(selectOutlet({ ...route, lineId: undefined }, [backup])).toBeUndefined()
})
