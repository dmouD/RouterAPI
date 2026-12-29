import { expect, test } from 'vitest'
import {
  session,
  availableAccounts,
  catalog,
  readySteps,
  type Workspace,
} from '../../src/lib/workspace'
import { poolModels, type PlanProfile } from '../../src/lib/chatgpt'
import { parseLine, validAddress } from '../../src/lib/line'
import {
  baseUrl,
  codexConfig,
  importConfig,
  importLink,
  launchCommand,
  requestCommand,
} from '../../src/lib/examples'

function workspace(): Workspace {
  return {
    views: 0,
    reactions: [],
    user: {
      email: 'user@example.org',
      id: 'example',
      admin: false,
      role: 'user',
      permissions: [],
      expires: null,
      quotas: {
        accounts: 10,
        profiles: null,
        lines: 10,
        channels: 64,
        keys: null,
        stackRewards: true,
        reward: 0,
      },
      resourceUsage: { accounts: 1, profiles: 0, lines: 1, channels: 1, keys: 0 },
      totp: false,
      limit: 10,
      planPolicy: 'pool_pause',
      planOrder: 'round_robin',
    },
    totals: { requests: 0, tokens: 0, todayRequests: 0, todayTokens: 0 },
    invite: 'example',
    guests: [],
    history: [],
    upstreams: [],
    channels: [
      {
        id: 'default-api',
        name: 'API',
        scope: 'api',
        upstreamId: 'default',
        protocol: 'responses',
        enabled: true,
        priority: 100,
        weight: 1,
        maxConcurrency: 0,
        models: [],
        order: 'inherit',
        policy: 'inherit',
        outletPolicy: 'inherit',
        accountIds: ['one'],
        availableModels: ['model-1', 'shared'],
        inFlight: 0,
        requests: 0,
        tokens: 0,
      },
    ],
    keys: [],
    results: [],
    schedule: null,
    lines: [
      {
        id: 'line',
        name: 'primary',
        host: 'example.org',
        port: 1080,
        note: '',
        exitIp: '203.0.113.1',
        checkedAt: 1,
        latency: 10,
        healthy: true,
      },
    ],
    accounts: [
      {
        id: 'one',
        channelId: 'default-api',
        lineId: 'line',
        models: ['model-1', 'shared'],
        plan: 'API',
        status: '正常',
        checkedAt: 1,
        samples: [],
        expires: '',
        probeModel: 'model-1',
        reason: '',
        cooldown: 0,
        name: 'first',
      },
    ],
  }
}

test('会话只保留白名单字段，拒绝损坏的工作空间', () => {
  expect(session.safeParse({ workspace: {} }).success).toBe(false)
  const data = workspace()
  const result = session.parse({
    first: false,
    provider: 'test',
    workspace: {
      ...data,
      lines: [{ ...data.lines[0], password: 'example' }],
      accounts: [{ ...data.accounts[0], token: 'example' }],
    },
  })
  expect(result.workspace).toEqual(data)
})
test('账号状态、出口可用性、模型去重与就绪状态一致', () => {
  const w = workspace()
  w.accounts.push({ ...w.accounts[0], id: 'two', status: '已暂停', models: ['shared', 'model-2'] })
  expect(readySteps(w)).toEqual([true, true, true, false])
  w.keys.push({
    id: 'key',
    name: 'test',
    scope: 'api',
    active: true,
    hint: 'hint',
    createdAt: 1,
    channelIds: ['default-api'],
    models: ['other'],
    maxConcurrency: 0,
  })
  expect(readySteps(w)[3]).toBe(false)
  w.keys[0].models = ['shared']
  expect(readySteps(w)[3]).toBe(true)
  w.channels[0].enabled = false
  expect(readySteps(w)).toEqual([true, true, false, false])
  w.channels[0].enabled = true
  expect(catalog(w.accounts, 'two')).toEqual([])
  expect(catalog(availableAccounts(w), '')).toEqual(['model-1', 'shared'])
  w.accounts[1].status = '正常'
  expect(catalog(availableAccounts(w), '')).toEqual(['model-1', 'shared', 'model-2'])
  expect(catalog(availableAccounts(w), 'one')).not.toContain('model-2')
  w.lines[0].healthy = false
  expect(availableAccounts(w)).toEqual([])
  expect(readySteps(w)).toEqual([false, true, false, false])
})
test('客户端导入链接编码所选工作空间密钥与目录', () => {
  const base = 'https://site.example/v1'
  const key = 'test+#&=key'
  const cc = new URL(importLink('CC Switch', base, 'model-1', [], key))
  expect(cc.protocol).toBe('ccswitch:')
  expect(cc.host + cc.pathname).toBe('v1/import')
  expect(Object.fromEntries(cc.searchParams)).toMatchObject({
    resource: 'provider',
    apiKey: key,
    app: 'codex',
    model: 'model-1',
    endpoint: base,
  })
  const cockpit = new URL(importLink('Cockpit Tools', base, 'model-1', ['model-1'], key))
  expect(cockpit.protocol).toBe('cockpit-tools:')
  expect(cockpit.searchParams.get('provider')).toBe('codex')
  expect(JSON.parse(cockpit.searchParams.get('payload')!)).toMatchObject({
    OPENAI_API_KEY: key,
    api_base_url: base,
    models: ['model-1'],
  })
})
test('支持两种线路格式，拒绝无效地址或端口', () => {
  const parsed = { host: 'isp.example.com', port: '1080', username: 'sample', password: 'p:ss' }
  expect(parseLine('socks5h://sample:p%3Ass@isp.example.com:1080')).toEqual(parsed)
  expect(parseLine('isp.example.com:1080:sample:p:ss')).toEqual(parsed)
  for (const input of [
    '',
    'a:0',
    'example.com:65536',
    'socks5://bad:0',
    'https://isp.example.com:443',
    'bad host:80',
    '1.2.3.999:80',
  ]) {
    expect(parseLine(input)).toBeNull()
  }
  expect(validAddress('isp.example.com', '65535')).toBe(true)
})
test('部署地址、终端和模型正确映射到所有示例', () => {
  const base = baseUrl('http://localhost:5173/guide')
  expect(base).toBe('http://localhost:5173/v1')
  expect(launchCommand('PowerShell')).toContain('$env:OPENAI_API_KEY')
  expect(launchCommand('Bash / macOS')).toContain('export OPENAI_API_KEY')
  expect(codexConfig(base, 'm')).toContain('model = "m"')
  expect(requestCommand('PowerShell', base, 'm')).toContain('curl.exe "' + base + '/responses"')
  expect(requestCommand('PowerShell', base, 'm')).toContain('$body | curl.exe')
  expect(requestCommand('PowerShell', base, 'm')).toContain('--data-binary "@-"')
  expect(requestCommand('Bash / macOS', base, '')).toContain('"model":"MODEL_ID"')
  expect(JSON.parse(importConfig('Cockpit Tools', base, 'm', ['m']))).toMatchObject({
    models: ['m'],
    api_base_url: base,
    OPENAI_API_KEY: 'YOUR_API_KEY',
  })
  expect(JSON.parse(importConfig('CC Switch', base, 'm', ['m'])).config).toBe(
    codexConfig(base, 'm'),
  )
})

test('套餐号池模型目录按三档异常策略过滤已暂停账号', () => {
  const lines = workspace().lines
  const profiles: PlanProfile[] = [
    {
      id: 'a'.repeat(32),
      email: 'a@example.org',
      label: 'ChatGPT · aaaaaaaa',
      active: true,
      status: 'ready',
      pool: { paused: 429 },
      checks: [{ model: 'gpt-a', checkedAt: 1, status: 200, duration: 100 }],
    },
    {
      id: 'b'.repeat(32),
      email: 'b@example.org',
      label: 'ChatGPT · bbbbbbbb',
      active: false,
      status: 'ready',
      pool: { paused: 0 },
      checks: [{ model: 'gpt-b', checkedAt: 1, status: 200, duration: 100 }],
    },
  ]
  expect(poolModels(profiles, lines, 'pool_pause')).toEqual([])
  expect(poolModels(profiles, lines, 'account_pause')).toEqual(['gpt-b'])
  expect(poolModels(profiles, lines, 'failover')).toEqual(['gpt-b'])
})
