import { expect, test } from 'vitest'
import { exceeds } from '../../server/alert-events'
import type { Signal } from '../../server/alert-samples'
import {
  alertFields,
  alertKinds,
  alertRuleSchema,
  alertRulesSchema,
  defaultAlertRule,
  type AlertKind,
} from '../../src/lib/admin-alerts'

test('规则必须七种各一份，所有可编辑字段的边界与服务端校验一致', () => {
  const rules = alertKinds.map(defaultAlertRule)
  expect(alertRulesSchema.parse(rules)).toEqual(rules)
  expect(alertRulesSchema.safeParse([...rules.slice(0, -1), rules[0]]).success).toBe(false)
  for (const rule of rules) {
    for (const { min, max, key } of alertFields(rule.kind)) {
      for (const v of [min, max])
        expect(alertRuleSchema.safeParse({ ...rule, [key]: v }).success).toBe(true)
      for (const v of [min - 1, max + 1, min + 0.5, '1', null])
        expect(alertRuleSchema.safeParse({ ...rule, [key]: v }).success).toBe(false)
    }
  }
})

test('阈值按单位和判定方向区分，未报告的数据不触发告警', () => {
  function check(kind: AlertKind, value: number | null, subject = '') {
    const signal: Signal = { kind, value, subject, samples: 20, baseline: null }
    return exceeds(defaultAlertRule(kind), signal)
  }
  for (const kind of alertKinds) expect(check(kind, null)).toBe(false)
  expect(check('upstream', 20)).toBe(false)
  expect(check('upstream', 20.01)).toBe(true)
  expect(check('latency', 10)).toBe(false)
  expect(check('latency', 10.001)).toBe(true)
  expect(check('cache', 30 - Number.EPSILON * 20)).toBe(true)
  expect(check('cache', 29.9)).toBe(false)
  expect(check('concurrency', 90)).toBe(true)
  expect(check('concurrency', 89.99)).toBe(false)
  expect(check('plan', 1)).toBe(false)
  expect(check('isp', 2)).toBe(true)
  expect(check('system', 511.99, 'disk')).toBe(true)
  expect(check('system', 512, 'disk')).toBe(false)
  expect(check('system', 1, 'writes')).toBe(true)
  expect(check('system', 0, 'writes')).toBe(false)
})
