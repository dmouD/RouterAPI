import { connect } from 'node:net'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  adminDiagnosticSchema,
  adminCacheSchema,
  adminMonitorSchema,
  adminRequestsSchema,
  diagnosticRetentionMs,
} from '../../src/lib/workspace'
import { AdminMonitor } from '../../server/admin-monitor'
import { client, provision } from './client'
import { fixture } from './fixture'

let app: Awaited<ReturnType<typeof fixture>>
let owner: Awaited<ReturnType<typeof provision>>
const endpoint = '/v1/responses'
const channel = 'default-api'
const model = 'test-model'
const monitorPath = '/api/admin/monitor'
const detailPath = '/api/admin/diagnostic'

beforeEach(async () => {
  app = await fixture()
  owner = await provision(app)
}, 20000)

afterEach(async () => {
  await app.close()
})

function send(
  body: object = {},
  value: string = owner.key.value,
  extra: Record<string, string> = {},
  path = endpoint,
) {
  return fetch(app.base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + value, ...extra },
    body: JSON.stringify({ model, input: 'fixture-only-private-input', ...body }),
  })
}
function traceId(res: Response) {
  const requestId = res.headers.get('x-routerapi-request-id')
  expect(requestId).toMatch(/^[a-f0-9]{32}$/)
  return requestId
}
async function detail(res: Response) {
  return adminDiagnosticSchema.parse(await owner.call(detailPath, { requestId: traceId(res) }))
}
async function monitor(upstreamId?: string) {
  return adminMonitorSchema.parse(await owner.call(monitorPath, { upstreamId, range: '5m' }))
}
it('入口拒绝也有独立请求编号，未鉴权不认领用户，不信任外部编号、路径或模型字符串', async () => {
  const before = (await owner.state()).history.length
  const injected = 'f'.repeat(32)
  const unauth = await send({}, 'rejected', { 'x-routerapi-request-id': injected })
  expect(unauth.status).toBe(401)
  expect(traceId(unauth)).not.toBe(injected)
  expect(await detail(unauth)).toMatchObject({
    status: 401,
    reason: 'invalid_key',
    attemptCount: 0,
    userId: null,
    email: null,
    keyPrefix: null,
    scope: null,
    model: null,
    input: null,
  })
  const request = await send({ model: 'unknown-private-field' })
  expect(request.status).toBe(400)
  expect(await detail(request)).toMatchObject({ reason: 'model_missing', model: null })
  const bad = await send({ model: 'invalid model' })
  expect(await detail(bad)).toMatchObject({ status: 400, reason: 'invalid_request', attempts: [] })
  const hidden = await send({}, owner.key.value, {}, '/v1/unknown-private-path?test=unsupported')
  expect(await detail(hidden)).toMatchObject({
    endpoint: 'other',
    status: 404,
    reason: 'invalid_request',
  })
  const key = await owner.call('/api/keys/create', { name: '受限', models: ['other-model'] })
  const denied = await send({}, key.value)
  expect(await detail(denied)).toMatchObject({
    reason: 'model_denied',
    status: 403,
    attemptCount: 0,
  })
  expect(new Set([unauth, request, bad, hidden, denied].map(traceId)).size).toBe(5)
  const data = await monitor()
  expect(data.totals).toMatchObject({
    requests: 4,
    successes: 0,
    tokens: 0,
    metered: 0,
    ttftMs: null,
  })
  expect(data.upstreams.every((item) => item.health === 'none')).toBe(true)
  expect(await owner.call('/api/admin/diagnostics', { view: 'inference' })).toMatchObject({
    total: data.totals.requests,
  })
  expect((await owner.state()).history).toHaveLength(before)
  expect(JSON.stringify(await owner.call('/api/admin/diagnostics', {}))).not.toContain(
    'unknown-private',
  )
}, 15000)

it('别名、会话绑定与用量按调用时记录，重启可查，过期联动消失且不会删掉历史计量', async () => {
  const { call, key, accountId } = owner
  await call('/api/admin/save-model', {
    upstreamId: 'default',
    target: model,
    name: 'writer',
    enabled: true,
    confirm: true,
  })
  const session = { 'session-id': 'demo-session-private' }
  const first = await send({ model: 'writer' }, key.value, session)
  await first.text()
  const second = await send({ model: 'writer', stream: true }, key.value, session)
  expect(await second.text()).toContain('response.completed')
  expect(await detail(first)).toMatchObject({
    ttft: null,
    status: 200,
    reason: 'ok',
    attempts: [{ health: true, ttft: null }],
  })
  const row = await detail(second)
  expect(row).toMatchObject({
    model: 'writer',
    targetModel: model,
    channelId: channel,
    upstreamId: 'default',
    source: 'gateway',
    stream: true,
    scope: 'api',
    input: 12,
    output: 5,
    cached: 3,
    cacheInput: 12,
    keyPrefix: key.id.slice(0, 8),
    attemptCount: 1,
    attempts: [
      { accountPrefix: accountId.slice(0, 8), status: 200, reason: 'ok', health: true, model },
    ],
  })
  expect(row.attempts[0].outlet).toBe('primary')
  expect(row.steps.find((s) => s.stage === 'channel')?.routing).toEqual({
    protocol: 'responses',
    order: 'round_robin',
    channels: 1,
    accounts: 1,
    priority: 100,
    weight: 1,
  })
  expect(row.ttft).toBeGreaterThanOrEqual(0)
  expect(row.ttft).toBeLessThanOrEqual(row.duration)
  expect(row.steps.map((s) => s.stage)).toEqual([
    'accepted',
    'authenticated',
    'validated',
    'permitted',
    'candidates',
    'channel',
    'mapped',
    'bound',
    'connected',
    'headers',
    'output',
    'metered',
    'completed',
  ])
  expect(row.steps.find((s) => s.stage === 'output')?.ms).toBe(row.ttft)
  expect(row.steps.map((s) => s.ms)).toEqual(row.steps.map((s) => s.ms).sort((a, b) => a - b))
  const summary = await monitor()
  expect(summary.totals).toMatchObject({
    requests: 2,
    successes: 2,
    streams: 1,
    ttftMs: row.ttft,
    tokens: 34,
    cacheInput: 24,
    cached: 6,
  })
  expect(summary.peak).toBe(1)
  const cache = adminCacheSchema.parse(
    await call('/api/admin/cache', { scope: 'api', range: '5m' }),
  )
  expect(cache).toMatchObject({
    active: 1,
    totals: {
      requests: 2,
      tracked: 2,
      created: 1,
      reused: 1,
      opportunities: 1,
      accountChanges: 0,
      reported: 2,
      cacheInput: 24,
      cached: 6,
    },
    models: [{ model: 'writer', inputs: 2 }],
    reasons: [],
  })
  expect(cache.trend.reduce((sum, row) => sum + row.requests, 0)).toBe(2)
  expect(JSON.stringify(cache)).not.toContain('demo-session-private')
  expect((await call('/api/admin/cache', { scope: 'chatgpt' })).totals.requests).toBe(0)
  expect((await monitor('default')).models[0]).toMatchObject({ model, requests: 2 })
  const logs = async () => adminRequestsSchema.parse(await call('/api/admin/requests', {})).items
  expect((await logs()).map((x) => x.diagnosticId)).toEqual([row.id, traceId(first), null])
  await app.restart()
  expect(await call('/api/admin/cache', {})).toMatchObject({ active: 0, totals: cache.totals })
  expect(await detail(second)).toEqual(row)
  const db = new DatabaseSync(join(app.dir, 'workspace.db'))
  try {
    const raw = JSON.stringify([
      db.prepare('SELECT * FROM gateway_requests').all(),
      db.prepare('SELECT * FROM gateway_attempts').all(),
    ])
    for (const value of [
      'fixture-only-private-input',
      '你好',
      'demo-session-private',
      'fixture-main',
      'member@example.com',
      key.value,
      key.id,
      accountId,
      owner.line.password,
    ])
      expect(raw.includes(value)).toBe(false)
    db.prepare('UPDATE gateway_requests SET time=? WHERE id=?').run(
      Date.now() - diagnosticRetentionMs - 5000,
      row.id,
    )
    await call(detailPath, { requestId: row.id }, 404)
    expect((await logs()).some((log) => log.diagnosticId === row.id)).toBe(false)
    await app.tick()
    expect(
      db.prepare('SELECT 1 FROM gateway_attempts WHERE requestId=?').get(row.id),
    ).toBeUndefined()
    expect((await logs()).length).toBe(3)
  } finally {
    db.close()
  }
}, 20000)

it('缺少诊断表不改变网关响应、计量或发起重放，旧库重启自动建表且不回填', async () => {
  const db = new DatabaseSync(join(app.dir, 'workspace.db'))
  try {
    db.exec('DROP TABLE gateway_attempts; DROP TABLE gateway_requests')
  } finally {
    db.close()
  }
  const before = (await owner.state()).history.length
  const count = app.calls.length
  const report = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const ok = await send()
    expect(ok.status).toBe(200)
    expect(await ok.json()).toMatchObject({ status: 'completed' })
    expect(app.calls).toHaveLength(count + 1)
    await app.tick()
    expect(report.mock.calls).toEqual([
      ['未能写入网关诊断，请检查数据库状态'],
      ['未能清理过期网关诊断，请检查数据库状态'],
    ])
    expect(await owner.call('/api/admin/alerts', { kind: 'system' })).toMatchObject({
      degraded: true,
      items: expect.arrayContaining([
        expect.objectContaining({ subject: '数据库写入', state: 'pending' }),
      ]),
    })
    await owner.call(monitorPath, {}, 503)
  } finally {
    report.mockRestore()
  }
  await app.restart()
  expect((await monitor()).totals.requests).toBe(0)
  expect((await owner.state()).history).toHaveLength(before + 1)
  const old = adminRequestsSchema.parse(await owner.call('/api/admin/requests', {}))
  expect(old.items.every((row) => row.diagnosticId === null)).toBe(true)
  const next = await send()
  expect(await detail(next)).toMatchObject({ status: 200, reason: 'ok' })
  expect((await monitor()).totals.requests).toBe(1)
}, 20000)

it('密钥、渠道并发与上游限流分开，轮询显示实际在途数且不产生请求', async () => {
  const { call } = owner
  await call('/api/channels/edit', { id: channel, name: '默认 API Key', maxConcurrency: 1 })
  const limited = await call('/api/keys/create', { name: '单并发', maxConcurrency: 1 })
  const held = app.hold(endpoint)
  const first = await send({ stream: true }, limited.value)
  const before = app.calls.length
  try {
    expect((await monitor()).inFlight).toBe(1)
    expect((await monitor('default')).inFlight).toBe(1)
    expect((await monitor('chatgpt')).inFlight).toBe(0)
    const keyDenied = await send({}, limited.value)
    const channelDenied = await send()
    expect(await detail(keyDenied)).toMatchObject({
      status: 429,
      reason: 'key_limit',
      attemptCount: 0,
    })
    expect(await detail(channelDenied)).toMatchObject({
      status: 429,
      reason: 'channel_limit',
      attemptCount: 0,
    })
    expect((await monitor('default')).totals.requests).toBe(0)
    expect(app.calls).toHaveLength(before)
  } finally {
    held.release()
  }
  await first.text()
  app.failures.set('fixture-main', 429)
  const rate = await send()
  expect(await detail(rate)).toMatchObject({
    status: 429,
    reason: 'upstream_limit',
    attempts: [{ health: true }],
  })
  const cooldown = await detail(await send())
  expect(cooldown).toMatchObject({ status: 503, reason: 'account_paused', attempts: [] })
  expect(cooldown.steps).toContainEqual(
    expect.objectContaining({ stage: 'skipped', reason: 'account_paused' }),
  )
  expect((await monitor()).totals).toMatchObject({ requests: 5, rateLimited: 3 })
  expect((await monitor('default')).totals).toMatchObject({ requests: 2, rateLimited: 1 })
  expect((await monitor()).inFlight).toBe(0)
}, 15000)

it('拒绝后改选账号只算一条网关请求，每次真实尝试独立关联原始用量与上游样本', async () => {
  const { call, lineId } = owner
  const { ticket } = await call('/api/accounts/discover', { token: 'fixture-spare', lineId })
  await call('/api/accounts/create', { ticket, name: 'spare', model, confirm: true })
  app.failures.set('fixture-main', 503)
  const response = await send({ prompt_cache_key: 'private-key-alias' })
  expect(response.status).toBe(200)
  const row = await detail(response)
  expect(row).toMatchObject({
    status: 200,
    reason: 'ok',
    attemptCount: 2,
    input: 12,
    output: 5,
    attempts: [
      { seq: 1, status: 503, reason: 'upstream_error', health: true, input: null },
      { seq: 2, status: 200, reason: 'ok', health: true },
    ],
  })
  expect(row.steps.map((s) => s.stage)).toContain('failover')
  expect(row.attempts.map((a) => a.switchReason)).toEqual([null, 'rejected'])
  const path = '/api/admin/diagnostics'
  expect(
    await call(path, { switchReason: 'rejected', source: 'gateway', view: 'inference' }),
  ).toMatchObject({ total: 1, items: [{ id: row.id }] })
  expect((await call(path, { switchReason: 'permission' })).total).toBe(0)
  await call(path, { switchReason: 'wrong' }, 400)
  expect(await call('/api/admin/cache', {})).toMatchObject({
    active: 1,
    totals: {
      requests: 1,
      tracked: 1,
      created: 1,
      reused: 0,
      opportunities: 0,
      accountChanges: 1,
      channelChanges: 0,
    },
    reasons: [{ reason: 'rejected', count: 1 }],
  })
  expect(row.attempts[0].accountPrefix).not.toBe(row.attempts[1].accountPrefix)
  const logs = adminRequestsSchema.parse(await call('/api/admin/requests', {}))
  expect(logs.items.filter((i) => i.diagnosticId === row.id)).toHaveLength(2)
  expect((await monitor()).totals).toMatchObject({ requests: 1, successes: 1, tokens: 17 })
  expect(await monitor('default')).toMatchObject({
    totals: { requests: 2, successes: 1, tokens: 17 },
    peak: 1,
    impact: { failed: 0, recovered: 1, users: 0, channels: 0 },
  })
  const filter = { reason: 'upstream_error', range: '5m', upstreamId: 'default' }
  expect(await call('/api/admin/diagnostics', { ...filter, view: 'inference' })).toMatchObject({
    total: 0,
  })
  expect(await call('/api/admin/diagnostics', { ...filter, view: 'health' })).toMatchObject({
    total: 1,
    items: [{ id: row.id, reason: 'ok', attemptCount: 2 }],
  })
  expect(JSON.stringify(row)).not.toContain('upstream-private-detail')
}, 15000)

it('并发按真实占用记录峰值，默认渠道按所属用户去重，失败影响按最终结果统计', async () => {
  const member = client(app.base)
  await member.call('/api/register', {
    email: 'guest@example.org',
    password: 'test-guest',
    invite: (await owner.state()).invite,
  })
  const checked = await member.call('/api/lines/check', owner.line)
  const line = await member.call('/api/lines/create', {
    name: 'main',
    ticket: checked.ticket,
    note: '',
  })
  const { ticket } = await member.call('/api/accounts/discover', {
    token: 'fixture-guest',
    lineId: line.id,
  })
  await member.call('/api/accounts/create', { name: 'guest', ticket, model, confirm: true })
  const key = await member.call('/api/keys/create', { name: 'guest' })
  const held = app.hold(endpoint)
  const calls = await Promise.all([
    send({ stream: true, input: 'cut' }),
    send({ stream: true, input: 'cut' }, key.value),
  ])
  try {
    expect((await monitor()).inFlight).toBe(2)
    expect((await monitor('default')).inFlight).toBe(2)
  } finally {
    held.release()
  }
  await Promise.all(calls.map((res) => res.text()))
  await (await send({ input: 'invalid' })).text()
  expect(await monitor()).toMatchObject({ peak: 2, inFlight: 0, impact: null })
  expect(await monitor('default')).toMatchObject({
    peak: 2,
    inFlight: 0,
    impact: { users: 2, channels: 2, failed: 3, recovered: 0 },
  })
}, 20000)

it('已鉴权的智商测试在调度前失败仍可按用户定位，密钥、渠道和模型拒绝分开', async () => {
  const { call, key } = owner
  const userId = (await owner.state()).user.id
  const job = {
    model,
    task: '字符测试',
    variant: false,
    strength: 'default',
    confirm: true,
    keyId: key.id,
  }
  const restricted = await call('/api/keys/create', {
    name: '限制测试模型',
    models: ['other-model'],
  })
  const before = app.calls.length
  await call('/api/tests/run', { ...job, keyId: restricted.id }, 409)
  await call('/api/tests/run', { ...job, model: 'unknown-test-model' }, 409)
  await call('/api/channels/toggle', { id: channel, enabled: false, confirm: true })
  await call('/api/tests/run', job, 409)
  expect(app.calls).toHaveLength(before)
  const filter = { userId, source: 'benchmark', scope: 'api' }
  expect(await call('/api/admin/diagnostics', filter)).toMatchObject({
    total: 3,
    items: [
      { reason: 'no_channel', attemptCount: 0 },
      { reason: 'model_missing', attemptCount: 0 },
      { reason: 'model_denied', attemptCount: 0 },
    ],
  })
}, 15000)

it('HTTP 200 中的结构化账号拒绝及输出限制仅做诊断，不据报错原文推断，不影响上游健康或重放', async () => {
  const before = app.calls.length
  for (const [input, stream, reason] of [
    ['fixture-auth-envelope', false, 'upstream_auth'],
    ['fixture-failed-json', false, 'upstream_auth'],
    ['fixture-denied-frame', true, 'upstream_auth'],
    ['fixture-failed-frame', true, 'upstream_auth'],
    ['fixture-quota-envelope', false, 'account_quota'],
    ['fixture-length', false, 'output_limit'],
    ['fixture-text-only', true, 'incomplete'],
  ] as const) {
    const res = await send({ input, stream })
    await res.text()
    const row = await detail(res)
    expect(row).toMatchObject({
      reason,
      attemptCount: 1,
      attempts: [{ reason, health: reason === 'incomplete' }],
    })
    expect(JSON.stringify(row)).not.toMatch(/fixture-sensitive-detail|invalid_api_key/)
  }
  expect(app.calls).toHaveLength(before + 7)
  expect((await monitor('default')).totals).toMatchObject({ requests: 1, successes: 0 })
  expect((await monitor()).totals).toMatchObject({ requests: 7, successes: 0 })
}, 15000)

it('上游给出空用量对象时没有样本，明确报告零 Token 时保留实际值', async () => {
  const missing = await detail(await send({ input: 'missing-tokens' }))
  expect(missing).toMatchObject({
    input: null,
    output: null,
    attempts: [{ input: null, output: null }],
  })
  expect((await monitor()).totals).toMatchObject({ requests: 1, metered: 0 })
  const zero = await detail(await send({ input: 'zero-tokens' }))
  expect(zero).toMatchObject({ input: 0, output: 0, attempts: [{ input: 0, output: 0 }] })
  expect((await monitor()).totals).toMatchObject({ requests: 2, metered: 1, tokens: 0 })
}, 15000)

it('首字只统计非空输出，只有完成帧带正文时也可记录，缺少样本保持空值', async () => {
  const blank = await send({ stream: true, input: 'metadata-only' })
  await blank.text()
  const row = await detail(blank)
  expect(row).toMatchObject({ reason: 'ok', ttft: null, attempts: [{ ttft: null }] })
  expect(row.steps.some((step) => step.stage === 'output')).toBe(false)
  expect((await monitor()).totals.ttftMs).toBeNull()
  const single = await send({ stream: true, input: 'completed-only' })
  await single.text()
  const { ttft } = await detail(single)
  expect(ttft).toBeGreaterThanOrEqual(0)
  expect((await monitor()).totals.ttftMs).toBe(ttft)
  app.failures.set('fixture-main', 401)
  expect(await detail(await send())).toMatchObject({
    reason: 'upstream_auth',
    attempts: [{ health: false }],
  })
  expect(await detail(await send())).toMatchObject({ reason: 'grant', attempts: [] })
}, 15000)

it('仅授权运行监控时可看聚合，无法读取请求、用量及上游配置，撤销立即生效', async () => {
  const guest = client(app.base)
  const login = { email: 'monitor-reader@example.org', password: 'demo-reader' }
  await guest.call('/api/register', { ...login, invite: (await owner.state()).invite })
  const userId = (await guest.state()).user.id
  const proof = { userId, password: 'test-member', reason: '检查运行情况' }
  const response = await send()
  await owner.call('/api/admin/save-administrator', {
    ...proof,
    version: 0,
    expires: null,
    permissions: ['monitor'],
  })
  await guest.call('/api/login', login)
  const summary = adminMonitorSchema.parse(await guest.call(monitorPath, {}))
  expect(summary.totals.requests).toBe(1)
  expect(JSON.stringify(summary)).not.toContain(traceId(response))
  for (const path of [
    'requests',
    'usage',
    'upstreams',
    'overview',
    'diagnostic',
    'diagnostics',
    'cache',
    'alerts',
    'alert-summary',
    'alert-rule',
    'alert-action',
    'alert-email',
  ])
    await guest.call('/api/admin/' + path, {}, 403)
  // 在汇总已经完成、结果尚未返回时撤销受托权限。
  const read = AdminMonitor.prototype.read
  const revoke = vi.spyOn(AdminMonitor.prototype, 'read').mockImplementationOnce(async function (
    this: AdminMonitor,
    ...args
  ) {
    const data = await read.apply(this, args)
    await owner.call('/api/admin/revoke-administrator', { ...proof, version: 1 })
    return data
  })
  try {
    await guest.call(monitorPath, {}, 403)
  } finally {
    revoke.mockRestore()
  }
  await guest.call(monitorPath, {}, 401)
  await guest.call('/api/login', login)
  await guest.call(monitorPath, {}, 403)
}, 20000)

it('客户端主动断开不计入上游故障，网络或授权中断与无完成事件分别归因', async () => {
  const cut = await send({ stream: true, input: 'cut' })
  expect(cut.status).toBe(200)
  await cut.text()
  expect(await detail(cut)).toMatchObject({
    reason: 'stream_interrupted',
    status: 502,
    attempts: [{ health: true }],
  })
  const pending = await send({ stream: true, input: 'stall' })
  await pending.body!.cancel()
  await vi.waitFor(async () => expect((await monitor()).inFlight).toBe(0))
  expect(await detail(pending)).toMatchObject({
    reason: 'client_closed',
    status: 499,
    attempts: [{ health: false }],
  })
  app.config.ca = ''
  const failed = await send()
  expect(await detail(failed)).toMatchObject({
    reason: 'network',
    status: 502,
    attempts: [{ health: false }],
  })
  expect((await monitor('default')).totals).toMatchObject({ requests: 1, interrupted: 1 })
}, 15000)

it('客户端上传请求体中途断开时记录为 499 客户端断开，不误记为 400 请求参数错误', async () => {
  const url = new URL(app.base)
  await new Promise<void>((resolve, reject) => {
    const socket = connect(Number(url.port), url.hostname, () => {
      const partial = '{"model":"test-model","input":"half'
      socket.write(
        [
          `POST ${endpoint} HTTP/1.1`,
          `Host: ${url.host}`,
          `Authorization: Bearer ${owner.key.value}`,
          'Content-Type: application/json',
          'Content-Length: 4096',
          '',
          partial,
        ].join('\r\n'),
        () => {
          setTimeout(() => {
            socket.destroy()
            resolve()
          }, 30)
        },
      )
    })
    socket.on('error', reject)
  })
  await vi.waitFor(async () => {
    const list = await owner.call('/api/admin/diagnostics', {
      source: 'gateway',
      view: 'inference',
    })
    expect(list.total).toBe(1)
    expect(list.items[0]).toMatchObject({
      status: 499,
      reason: 'client_closed',
      attemptCount: 0,
    })
  })
}, 15000)
