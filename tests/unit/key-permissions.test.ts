import { expect, test } from 'vitest'
import type { PlanProfile } from '../../src/lib/chatgpt'
import {
  apiProtocols,
  concurrencyIssue,
  guideAccounts,
  modelIssue,
  newKeyDraft,
  planCatalog,
  planMembership,
  readPermissions,
  splitModels,
} from '../../src/lib/key-permissions'
import type { Account, ApiKey, Channel, Line } from '../../src/lib/workspace'

function channel(id: string, overrides: Partial<Channel> = {}): Channel {
  return {
    id,
    name: id,
    scope: 'api',
    upstreamId: overrides.scope === 'chatgpt' ? 'chatgpt' : 'default',
    protocol: overrides.scope === 'chatgpt' ? 'chatgpt' : 'responses',
    enabled: true,
    priority: 100,
    weight: 1,
    maxConcurrency: 0,
    models: [],
    order: 'inherit',
    policy: 'inherit',
    outletPolicy: 'inherit',
    accountIds: [id],
    availableModels: ['shared', 'other'],
    inFlight: 0,
    requests: 0,
    tokens: 0,
    ...overrides,
  }
}

test('密钥模型按中英文分隔符去重，支持供应商前缀，并限制 ID、数量和并发范围', () => {
  const models = splitModels('vendor/Model_1.0:fast，model-2\nmodel-2、model-3,  ')
  expect(models).toEqual(['vendor/Model_1.0:fast', 'model-2', 'model-3'])
  expect(modelIssue([...models, 'a'.repeat(200)])).toBe('')
  expect(modelIssue(['a'.repeat(201)])).toBeTruthy()
  expect(modelIssue(['*'])).toBeTruthy()
  expect(modelIssue(['.invalid'])).toBeTruthy()
  expect(modelIssue(Array.from({ length: 257 }, (_, i) => 'm' + i))).toBeTruthy()
  for (const n of ['0', '15', '1000']) expect(concurrencyIssue(n)).toBe('')
  for (const n of ['', '2.5', '-1', '1e2', '1001']) expect(concurrencyIssue(n)).toBeTruthy()
})

test('按密钥和当前模型展示可能命中的上游协议，排除禁用、未获授权和套餐渠道', () => {
  const channels = [
    channel('a'),
    channel('b', { protocol: 'chat_completions', models: ['shared'] }),
    channel('plan', { scope: 'chatgpt' }),
  ]
  const key = { scope: 'api' as const, channelIds: ['a', 'b'], models: [] }
  expect(apiProtocols(channels, key, 'shared')).toEqual(['responses', 'chat_completions'])
  expect(apiProtocols(channels, key, 'other')).toEqual(['responses'])
  expect(apiProtocols(channels, key, 'missing')).toEqual([])
  expect(apiProtocols(channels, { ...key, models: ['other'] })).toEqual(['responses'])
  expect(apiProtocols(channels, { ...key, channelIds: ['b'] }, 'shared')).toEqual([
    'chat_completions',
  ])
  channels[1].enabled = false
  expect(apiProtocols(channels, undefined, 'shared')).toEqual(['responses'])
})

test('密钥只预选同类可用渠道，禁止自动扩权，允许原密钥保留停用渠道', () => {
  const channels = [
    channel('default-api'),
    channel('second'),
    channel('disabled', { enabled: false }),
    channel('default-chatgpt', { scope: 'chatgpt' }),
  ]
  const draft = newKeyDraft(channels, 'api')
  expect(draft.channelIds).toEqual(['default-api'])
  expect(newKeyDraft(channels, 'api', 'second').channelIds).toEqual(['second'])
  expect(newKeyDraft(channels, 'chatgpt').channelIds).toEqual(['default-chatgpt'])
  for (const id of ['default-chatgpt', 'disabled', 'unknown']) {
    expect(newKeyDraft(channels, 'api', id).channelIds).toEqual([])
    expect(readPermissions({ ...draft, channelIds: [id] }, channels, 'api').issue).toBeTruthy()
  }
  const original: ApiKey = {
    id: 'existing',
    name: '旧密钥',
    scope: 'api',
    active: true,
    hint: '',
    createdAt: 1,
    models: [],
    channelIds: ['disabled'],
    maxConcurrency: 0,
  }
  expect(
    readPermissions(
      {
        channelIds: ['disabled', 'second'],
        modelText: 'one, one',
        concurrency: '5',
      },
      channels,
      'api',
      original,
    ),
  ).toEqual({
    issue: '',
    permissions: { channelIds: ['disabled', 'second'], models: ['one'], maxConcurrency: 5 },
  })
})

test('指南按账号所属渠道筛选目录，避免同名模型从另一渠道泄入', () => {
  const lines: Line[] = [
    {
      id: 'line',
      name: '测试线路',
      host: 'example.org',
      port: 1080,
      note: '',
      exitIp: '203.0.113.1',
      checkedAt: 1,
      latency: 10,
      healthy: true,
    },
  ]
  const channels = [channel('a', { models: ['shared'] }), channel('b', { models: ['other'] })]
  const accounts = channels.map(({ id }): Account => ({
    id,
    channelId: id,
    lineId: 'line',
    models: ['shared', 'other'],
    status: '正常',
    name: id,
    plan: 'API',
    checkedAt: 1,
    samples: [],
    expires: '',
    probeModel: 'other',
    reason: '',
    cooldown: 0,
  }))
  const workspace = { channels, accounts, lines }
  expect(guideAccounts(workspace).map((a) => a.models)).toEqual([['shared'], ['other']])
  expect(
    guideAccounts(workspace, { scope: 'api', channelIds: ['a', 'b'], models: ['other'] }).map(
      (a) => a.id,
    ),
  ).toEqual(['b'])
  expect(guideAccounts(workspace, { scope: 'api', channelIds: ['a'], models: ['other'] })).toEqual(
    [],
  )
  channels[1].enabled = false
  expect(guideAccounts(workspace).map((a) => a.id)).toEqual(['a'])
  channels[0].outletPolicy = 'backup'
  expect(guideAccounts(workspace)).toEqual([])
  channels[0].outletPolicy = 'primary'
  accounts[0].cooldown = 100
  expect(guideAccounts(workspace, undefined, 99)).toEqual([])
  expect(guideAccounts(workspace, undefined, 100)).toHaveLength(1)
  lines[0].healthy = false
  expect(guideAccounts(workspace)).toEqual([])
})

test('套餐目录按渠道独立熔断，并逐账号核对质检、可用目录、密钥和渠道白名单', () => {
  const channels = [
    channel('a', { scope: 'chatgpt', accountIds: ['paused', 'sibling'] }),
    channel('b', { scope: 'chatgpt', models: ['other'] }),
  ]
  const profiles = ['paused', 'sibling', 'b'].map((id): PlanProfile => ({
    id,
    label: id,
    email: '',
    active: false,
    status: 'ready',
    pool: { paused: id === 'paused' ? 429 : 0 },
    checks: ['shared', 'other', 'hidden'].map((model) => ({
      model,
      checkedAt: 1,
      status: 200,
      duration: 1,
    })),
  }))
  const workspace = { channels, lines: [] }
  const access = { scope: 'chatgpt' as const, channelIds: ['a', 'b'], models: [] }
  const available = planCatalog(workspace, profiles, 'pool_pause', access)
  expect(available.paused).toBe(false)
  expect(available.entries.map((e) => e.profile.id)).toEqual(['b'])
  expect(available.models).toEqual(['other'])
  channels[1].outletPolicy = 'bound'
  expect(planCatalog(workspace, profiles, 'pool_pause', access).models).toEqual([])
  channels[1].outletPolicy = 'inherit'
  channels[1].order = 'priority'
  expect(planMembership(channels, profiles[2], 'round_robin').poolText).toContain('优先主号')
  expect(planMembership(channels, profiles[1], 'priority').mayPrioritize).toBe(true)
  expect(
    planCatalog(workspace, profiles, 'pool_pause', { ...access, channelIds: ['a'] }).paused,
  ).toBe(true)
  expect(
    planCatalog(workspace, profiles, 'pool_pause', { ...access, models: ['shared'] }).models,
  ).toEqual([])
  channels[0].policy = 'account_pause'
  expect(planCatalog(workspace, profiles, 'pool_pause', access).models).toEqual(['shared', 'other'])
  channels[0].policy = 'pool_pause'
  profiles[2].checks = []
  expect(planCatalog(workspace, profiles, 'account_pause', access).models).toEqual([])
})
