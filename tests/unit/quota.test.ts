import { expect, it } from 'vitest'
import { CodexError, rpcDiagnostic } from '../../server/chatgpt/codex'
import { quotaFailureDiagnostic } from '../../server/chatgpt/management'
import { parseQuota } from '../../server/chatgpt/quota'
import { Problem } from '../../server/config'
import { remainingText, windowName } from '../../src/lib/quota'
import {
  planClientFor,
  planClientPath,
  planClients,
  planExample,
  planSwitchConfig,
} from '../../src/lib/examples'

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
      rateLimits: { limitId: 'codex', primary: { usedPercent: 77 }, credits: { balance: '8.25' } },
      rateLimitsByLimitId: {
        codex: {
          limitId: 'codex',
          credits: null,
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
  expect(buckets[0].balance).toBe('8.25')
  expect(buckets[1].balance).toBeNull()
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

it('套餐指南的客户端链接可直接打开，保留早期的编号链接', () => {
  const base = 'https://router.example.org'
  for (const client of planClients) {
    const url = new URL(planClientPath(client), base)
    expect(url.searchParams.get('scope')).toBe('chatgpt')
    expect(planClientFor(url.searchParams.get('client'))).toBe(client)
  }
  expect(planClientPath('CC Switch')).toBe('/guide?scope=chatgpt&client=cc-switch')
  expect(planClientFor('1')).toBe('Python')
  expect(planClientFor('2')).toBe('Node.js')
  expect(planClientFor('unknown')).toBe('cURL')
  expect(planClientFor(null)).toBe('cURL')
})

it('CC Switch 套餐配置仅包含当前部署、模型、传输选项和可选的固定账号', () => {
  const base = 'https://router.example.org:8443/v1'
  const config = planSwitchConfig(base, 'test-model', '')
  expect(config).toContain('model_provider = "custom"')
  expect(config).toContain('[model_providers.custom]')
  expect(config).toContain('model = "test-model"')
  expect(config).toContain('base_url = "' + base + '"')
  expect(config).toContain('wire_api = "responses"')
  expect(config).toContain('supports_websockets = false')
  expect(config).toContain('request_max_retries = 0')
  expect(config).toContain('stream_max_retries = 0')
  expect(config).not.toMatch(/bearer|env_key|api_key|\/responses|http_headers|ccswitch:/i)
  const pin = 'b'.repeat(32)
  expect(planSwitchConfig(base, 'test-model', pin)).toBe(
    config + '\nhttp_headers = { "X-RouterAPI-Profile" = "' + pin + '" }',
  )
  expect(planSwitchConfig(base, '', '')).toContain('model = "MODEL_ID"')
})

it('额度同步诊断仅输出白名单结构码，不泄露上游原始文本或非白名单字段', () => {
  expect(() => parseQuota({}, 'free')).toThrow(CodexError)
  try {
    parseQuota({}, 'free')
  } catch (e) {
    expect(e).toMatchObject({ diagnostic: 'quota_empty' })
  }
  try {
    parseQuota('invalid', 'free')
  } catch (e) {
    expect(e).toMatchObject({ diagnostic: 'quota_schema_invalid' })
  }
  const rpc429 = rpcDiagnostic('account/rateLimits/read', {
    code: -32603,
    message: 'upstream secret-token failed with status 429 Too Many Requests',
  })
  expect(rpc429).toBe('codex_rpc:account/rateLimits/read:-32603:http_429')
  expect(rpc429).not.toContain('secret-token')

  const rpcData = rpcDiagnostic('account/read', {
    code: -32600,
    data: { httpStatusCode: 401, detail: 'raw-detail' },
  })
  expect(rpcData).toBe('codex_rpc:account/read:-32600:http_401')
  expect(rpcData).not.toContain('raw-detail')

  expect(
    quotaFailureDiagnostic(new CodexError(502, 'err', rpc429), {
      proxied: true,
      proxyHits: 1,
      proxyFailures: 0,
    }),
  ).toBe('codex_rpc:account/rateLimits/read:-32603:http_429+bridge_ok')
  expect(
    quotaFailureDiagnostic(
      new CodexError(504, 'timeout', 'codex_timeout:account/rateLimits/read'),
      {
        proxied: true,
        proxyHits: 0,
        proxyFailures: 1,
      },
    ),
  ).toBe('codex_timeout:account/rateLimits/read+bridge_socks5_fail')
  expect(
    quotaFailureDiagnostic(new CodexError(502, 'err', 'unsafe raw text'), {
      proxied: true,
      proxyHits: 0,
      proxyFailures: 0,
    }),
  ).toBe('problem_502+bridge_no_hit')
  expect(quotaFailureDiagnostic(new Error('raw-secret'))).toBe('unexpected_error')
  expect(quotaFailureDiagnostic(new Problem(503, 'raw-internal'))).toBe('problem_503')
})
