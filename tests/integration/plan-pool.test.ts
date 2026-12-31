import OpenAI from 'openai'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { benchmarks } from '../../src/lib/benchmarks'
import {
  adminDiagnosticSchema,
  adminDiagnosticsSchema,
  adminMonitorSchema,
} from '../../src/lib/workspace'
import { client } from './client'
import { fixture } from './fixture'
import { simulatedCallback } from './plan-fixture'

let app: Awaited<ReturnType<typeof fixture>>
let owner: ReturnType<typeof client>
const user = { email: 'local-owner@example.org', password: 'local-fixture' }
const model = 'test-model'
const benchmark = (keyId: string) => ({
  keyId,
  model,
  task: '糖果测试',
  variant: true,
  strength: 'high',
  confirm: true,
})
const base = '/api/chatgpt/'
const manage = base + 'management/'
const status = () => owner.call(base + 'status', {})
const navigate = (path: string, member = owner) =>
  fetch(new URL(path, app.base), { redirect: 'manual', headers: { cookie: member.cookie() } })
const addKey = (who = owner) =>
  who.call('/api/keys/create', { name: 'tool', scope: 'chatgpt', confirm: true })
const setPool = (id: string, join = true, code = 200) =>
  owner.call(base + 'pool', { id, join, confirm: true }, code)
const check = (id: string) => owner.call(base + 'check', { id, model, confirm: true })
async function connect(mode = 'success', id?: string) {
  const { launch } = await owner.call(base + 'start', { id })
  const auth = await navigate(base + 'authorize?ticket=' + launch)
  const callback = simulatedCallback(new URL(auth.headers.get('location')!), mode)
  const back = await fetch(callback, { redirect: 'manual' })
  expect((await navigate(back.headers.get('location')!)).headers.get('location')).toBe(
    '/chatgpt?notice=connected',
  )
  return String((await status()).profiles.find((p: { active: boolean }) => p.active).id)
}
async function joinPool(mode = 'success') {
  const id = await connect(mode)
  await check(id)
  await setPool(id)
  return id
}
const api = (
  value: string,
  input?: unknown,
  headers: Record<string, string> = {},
  extra: object = {},
) =>
  fetch(app.base + '/v1/' + (input === undefined ? 'models' : 'responses'), {
    method: input === undefined ? 'GET' : 'POST',
    headers: { Authorization: 'Bearer ' + value, 'Content-Type': 'application/json', ...headers },
    body: input === undefined ? undefined : JSON.stringify({ input, model, ...extra }),
  })
async function guest() {
  const second = client(app.base)
  await second.call('/api/register', {
    email: 'other@example.org',
    password: 'other-local',
    invite: (await owner.state()).invite,
  })
  return second
}
beforeEach(async () => {
  app = await fixture()
  owner = client(app.base)
  await owner.call('/api/register', user)
})
afterEach(async () => {
  vi.restoreAllMocks()
  await app.close()
})

async function addPlanChannel(extra: object = {}) {
  const { id } = await owner.call('/api/channels/create', {
    name: '独立套餐',
    scope: 'chatgpt',
    ...extra,
  })
  return String(id)
}
const planKey = (channelIds: string[], extra: object = {}) =>
  owner.call('/api/keys/create', {
    name: '受限套餐',
    scope: 'chatgpt',
    confirm: true,
    channelIds,
    ...extra,
  })

it('HTTP 200 中携带的套餐能力或授权拒绝不误报为上游服务故障', async () => {
  await joinPool()
  const { value } = await addKey()
  for (const [code, status, reason] of [
    ['subscription_sharing_unsupported_capability', 400, 'upstream_rejected'],
    ['chatpass_v2_scope_not_authorized', 403, 'upstream_auth'],
  ] as const) {
    app.plan.respond = () => Response.json({ status: 'failed', error: { code } })
    const result = await api(value, 'fixture-reject')
    expect(result.status).toBe(status)
    await result.text()
    const requestId = result.headers.get('x-routerapi-request-id')
    const row = adminDiagnosticSchema.parse(
      await owner.call('/api/admin/diagnostic', { requestId }),
    )
    expect(row).toMatchObject({ status, reason, attempts: [{ health: false, status, reason }] })
  }
  const summary = adminMonitorSchema.parse(
    await owner.call('/api/admin/monitor', { upstreamId: 'chatgpt' }),
  )
  expect(summary.totals.requests).toBe(0)
})

it('套餐诊断区分未质检、首字、断流、明确额度拒绝与本地整池暂停，不回显请求和续轮信息', async () => {
  const account = await joinPool()
  const { value } = await addKey()
  const trace = async (response: Response) => {
    const requestId = response.headers.get('x-routerapi-request-id')
    await response.text()
    return adminDiagnosticSchema.parse(await owner.call('/api/admin/diagnostic', { requestId }))
  }
  const noCheck = await trace(await api(value, 'unchecked', {}, { model: 'second-model' }))
  expect(noCheck).toMatchObject({ status: 503, reason: 'unchecked', attempts: [] })
  expect(noCheck.steps).toContainEqual(
    expect.objectContaining({
      stage: 'skipped',
      accountPrefix: account.slice(0, 8),
      reason: 'unchecked',
    }),
  )
  const headers = {
    'session-id': 'isolated-session-marker',
    'x-codex-turn-state': 'isolated-turn-marker',
  }
  const success = await trace(
    await api(value, 'isolated-request-marker', headers, { stream: true }),
  )
  expect(success).toMatchObject({
    scope: 'chatgpt',
    upstreamId: 'chatgpt',
    reason: 'ok',
    targetModel: model,
    input: 12,
    output: 5,
    cached: 2,
    attempts: [{ health: true, status: 200, reason: 'ok', outlet: 'direct' }],
  })
  expect(success.ttft).toBeGreaterThanOrEqual(0)
  const cut = await trace(await api(value, 'cut', headers, { stream: true }))
  expect(cut).toMatchObject({
    status: 502,
    reason: 'stream_interrupted',
    attempts: [{ health: true }],
  })
  expect(cut.steps.map((step) => step.stage)).toContain('bound')
  const limited = await trace(await api(value, 'limited'))
  expect(limited).toMatchObject({
    status: 429,
    reason: 'plan_limit',
    attempts: [{ health: false }],
  })
  const paused = await trace(await api(value, 'again'))
  expect(paused).toMatchObject({ status: 429, reason: 'pool_paused', attempts: [] })
  const monitor = adminMonitorSchema.parse(
    await owner.call('/api/admin/monitor', { upstreamId: 'chatgpt' }),
  )
  expect(monitor.totals).toMatchObject({ requests: 2, successes: 1, interrupted: 1 })
  const serialized = JSON.stringify([success, cut, limited, paused, monitor])
  for (const hidden of [
    account,
    value,
    'isolated-session-marker',
    'isolated-turn-marker',
    'isolated-request-marker',
    'private-upstream-error',
    'req-test',
    '本机测试回答',
  ])
    expect(serialized.includes(hidden)).toBe(false)
}, 20000)

it('套餐直接入指定渠道，密钥、模型、显式指定账号和测试均遵守授权范围', async () => {
  const channelId = await addPlanChannel()
  const a = await joinPool()
  const b = await connect('second')
  await check(b)
  const join = { id: b, join: true, confirm: true }
  await owner.call(base + 'pool', { ...join, channelId: 'default-api' }, 404)
  await owner.call(base + 'pool', { ...join, channelId })
  await owner.call(base + 'pool', { ...join, channelId: 'default-chatgpt' }, 409)
  const old = await addKey()
  const key = await planKey([channelId], { models: [model] })
  const before = app.plan.inputs.length
  expect((await api(old.value, 'pin', { 'x-routerapi-profile': b })).status).toBe(503)
  expect((await api(key.value, 'pin', { 'x-routerapi-profile': a })).status).toBe(503)
  expect((await api(key.value, 'not permitted', {}, { model: 'second-model' })).status).toBe(403)
  expect(
    (await (await api(key.value, undefined, { 'x-routerapi-profile': a })).json()).data,
  ).toEqual([])
  await owner.call('/api/tests/start', benchmark(key.id), 403)
  expect(app.plan.inputs).toHaveLength(before)
  const reply = await api(key.value, 'ok')
  expect(reply.headers.get('x-routerapi-profile')).toBe(b)
  expect(reply.headers.get('x-routerapi-channel')).toBe(channelId)
  await owner.call('/api/tests/run', benchmark(key.id))
  const state = await owner.state()
  expect(state.channels.find((c) => c.id === channelId)).toMatchObject({
    accountIds: [b],
    availableModels: [model],
    requests: 2,
  })
  expect(state.history.slice(0, 2)).toMatchObject([
    { task: 'ChatGPT 糖果测试', channelId, cost: null },
    { task: 'ChatGPT API', channelId, cost: null },
  ])
  await app.restart()
  expect((await api(old.value, 'old')).headers.get('x-routerapi-profile')).toBe(a)
  expect((await api(key.value, 'new')).headers.get('x-routerapi-profile')).toBe(b)
  await owner.call('/api/channels/edit', {
    id: channelId,
    name: '独立套餐',
    models: ['second-model'],
  })
  expect((await (await api(key.value)).json()).data).toEqual([])
  expect((await api(key.value, 'refused')).status).toBe(403)
  await owner.call('/api/channels/edit', {
    id: channelId,
    name: '独立套餐',
    models: [],
    outletPolicy: 'bound',
  })
  expect((await api(key.value, 'no-line')).status).toBe(503)
  expect((await (await api(key.value)).json()).data).toEqual([])
})

it('置顶和修改默认顺序只清理相关渠道，独立渠道保留原会话和轮内状态', async () => {
  const a = await joinPool()
  const b = await joinPool('second')
  const id = await addPlanChannel({ order: 'round_robin', priority: 200 })
  await owner.call('/api/channels/move', { id, accountId: b, confirm: true })
  const { value } = await planKey(['default-chatgpt', id])
  const stable = { 'session-id': 'independent-channel' }
  app.plan.turnState = 'ts-independent'
  const initial = await api(value, 'first', stable)
  expect(initial.headers.get('x-routerapi-profile')).toBe(b)
  await owner.call('/api/channels/edit', { id, priority: 1 })
  await owner.call(base + 'pool/order', { order: 'priority' })
  await owner.call(base + 'pool/prioritize', { id: a })
  const repeat = await api(value, 'again', { ...stable, 'x-codex-turn-state': 'ts-independent' })
  expect(repeat.headers.get('x-routerapi-profile')).toBe(b)
  expect(app.plan.headers.at(-1)?.['x-codex-turn-state']).toBe('ts-independent')
  expect(
    (await api(value, 'new', { 'session-id': 'another-channel' })).headers.get(
      'x-routerapi-profile',
    ),
  ).toBe(a)
  expect((await status()).profiles.map((p: { pool: { rank: number } }) => p.pool.rank)).toEqual([
    1, 1,
  ])
})

it('已建立的套餐会话优先沿用原渠道和账号，调动后不发送旧 turn-state，拒绝不跨渠道重放', async () => {
  const a = await joinPool()
  const b = await joinPool('second')
  const id = await addPlanChannel({ priority: 20, policy: 'failover' })
  const move = (channel: string, accountId: string) =>
    owner.call('/api/channels/move', { id: channel, accountId, confirm: true })
  await move(id, b)
  const { value } = await planKey([id, 'default-chatgpt'])
  const session = { 'session-id': 'channel-alias' }
  app.plan.turnState = 'ts-old-channel'
  const first = await api(value, 'A', session)
  expect(first.headers.get('x-routerapi-profile')).toBe(a)
  await owner.call('/api/channels/edit', {
    id,
    name: '独立套餐',
    priority: 200,
    policy: 'failover',
  })
  expect(
    (await api(value, 'new', { 'session-id': 'fresh' })).headers.get('x-routerapi-profile'),
  ).toBe(b)
  const repeat = { ...session, 'x-codex-turn-state': app.plan.turnState }
  expect((await api(value, 'A', repeat)).headers.get('x-routerapi-profile')).toBe(a)
  expect(app.plan.headers.at(-1)?.['x-codex-turn-state']).toBe('ts-old-channel')
  await move(id, a)
  await move('default-chatgpt', a)
  expect(
    (await api(value, 'pinned', { ...repeat, 'x-routerapi-profile': a })).headers.get(
      'x-routerapi-profile',
    ),
  ).toBe(a)
  expect(app.plan.headers.at(-1)?.['x-codex-turn-state']).toBeUndefined()
  expect((await api(value, 'changed', repeat)).headers.get('x-routerapi-profile')).toBe(b)
  expect(app.plan.headers.at(-1)?.['x-codex-turn-state']).toBeUndefined()
  const count = app.plan.inputs.length
  expect((await api(value, 'limited', session)).status).toBe(429)
  expect(app.plan.inputs).toHaveLength(count + 1)
  expect((await api(value, 'next')).headers.get('x-routerapi-profile')).toBe(a)
  await setPool(b)
  expect((await api(value, 'again')).headers.get('x-routerapi-profile')).toBe(b)
})

it('套餐渠道并发满时不迁移已绑定会话，停用、调动和密钥缩权都能终止流并释放名额', async () => {
  const a = await joinPool()
  const b = await joinPool('second')
  const id = await addPlanChannel({ maxConcurrency: 1, priority: 200 })
  const move = (channel: string) =>
    owner.call('/api/channels/move', { id: channel, accountId: b, confirm: true })
  await move(id)
  const key = await planKey(['default-chatgpt', id])
  const session = { 'session-id': 'streamed' }
  for (const action of ['toggle', 'move', 'permissions']) {
    const stream = await api(key.value, 'stall', session, { stream: true })
    expect(stream.headers.get('x-routerapi-profile')).toBe(b)
    expect((await owner.state()).channels.find((c) => c.id === id)?.inFlight).toBe(1)
    expect((await api(key.value, 'same', session)).status).toBe(429)
    expect((await api(key.value, 'new')).headers.get('x-routerapi-profile')).toBe(a)
    if (action === 'toggle')
      await owner.call('/api/channels/toggle', { id, enabled: false, confirm: true })
    if (action === 'move') await move('default-chatgpt')
    if (action === 'permissions')
      await owner.call('/api/keys/permissions', {
        id: key.id,
        channelIds: ['default-chatgpt'],
        models: [],
        maxConcurrency: 1,
        confirm: true,
      })
    expect(await stream.text()).toContain('cancelled')
    const state = await owner.state()
    expect(state.channels.find((c) => c.id === id)?.inFlight).toBe(0)
    expect(state.history.some((h) => h.status === 499 && h.channelId === id)).toBe(true)
    if (action === 'toggle')
      await owner.call('/api/channels/toggle', { id, enabled: true, confirm: true })
    if (action === 'move') await move(id)
  }
  expect((await api(key.value, 'new', session)).headers.get('x-routerapi-profile')).toBe(a)
})

it('同优先级套餐新会话依据已同步额度降档，已有会话复用，渠道整池熔断彼此隔离', async () => {
  const a = await joinPool()
  const id = await addPlanChannel()
  const { value } = await planKey(['default-chatgpt', id])
  const headers = { 'session-id': 'preserve' }
  expect((await api(value, 'first', headers)).headers.get('x-routerapi-profile')).toBe(a)
  app.codex.used = 99
  await manageAccount(a)
  const b = await joinPool('second')
  app.codex.email = 'second@example.org'
  app.codex.used = 15
  await manageAccount(b)
  await owner.call('/api/channels/move', { id, accountId: b, confirm: true })
  expect((await api(value, 'first', headers)).headers.get('x-routerapi-profile')).toBe(a)
  for (const session of ['new', 'next', 'fresh'])
    expect(
      (await api(value, 'choose', { 'session-id': session })).headers.get('x-routerapi-profile'),
    ).toBe(b)
  expect((await api(value, 'limited')).status).toBe(429)
  const limited = await owner.state()
  expect(limited.channels.find((c) => c.id === id)?.availableModels).toEqual([])
  expect(limited.channels.find((c) => c.id === 'default-chatgpt')?.availableModels).toEqual([model])
  expect((await api(value, 'after')).headers.get('x-routerapi-profile')).toBe(a)
}, 20000)

it('授权、单模型质检、显式加入和专用密钥缺一不可，旧密钥和定时测试不会触发套餐', async () => {
  const normal = await owner.call('/api/keys/create', { name: 'existing' })
  await owner.call('/api/keys/create', { name: 'missing', scope: 'chatgpt' }, 400)
  const key = await addKey()
  const identity = await connect('identity')
  await setPool(identity, true, 409)
  const id = await connect()
  await setPool(id, true, 409)
  await check(id)
  expect((await api(key.value, 'first')).status).toBe(503)
  await owner.call(base + 'pool', { id, join: true }, 400)
  await setPool(id)
  expect((await api(normal.value, 'first')).status).toBe(503)
  const other = await guest()
  await other.call(base + 'pool', { id, join: true, confirm: true }, 404)
  const outsider = await addKey(other)
  expect((await api(outsider.value, 'first')).status).toBe(503)
  expect((await api(key.value, 'first', { 'x-forwarded-for': '192.0.2.1' })).status).toBe(403)
  expect((await api(key.value, 'first', {}, { model: 'second-model' })).status).toBe(503)
  for (const extra of [
    { previous_response_id: 'resp_a' },
    { store: true },
    { temperature: 0.1 },
    { tools: [{ type: 'file_search' }] },
  ])
    expect((await api(key.value, 'first', {}, extra)).status).toBe(400)
  await owner.call('/api/tests/start', benchmark(key.id), 403)
  expect((await owner.state()).schedule).toBeNull()
  expect(app.plan.inputs).toHaveLength(1)
  expect(app.calls).toEqual([])
  await app.restart()
  expect((await owner.state()).keys.map((k) => k.scope)).toEqual(['chatgpt', 'api'])
  expect((await (await api(key.value)).json()).data).toEqual([
    { id: model, object: 'model', owned_by: 'chatgpt_plan' },
  ])
  await connect('success', id)
  expect((await (await api(key.value)).json()).data).toEqual([])
  expect((await api(key.value, 'again')).status).toBe(503)
})

it('套餐智商测试按本人密钥、入池模型和访问来源鉴权，定时任务不能借用套餐', async () => {
  const key = await addKey()
  const job = benchmark(key.id)
  const run = '/api/tests/run'
  const profile = await connect()
  await check(profile)
  await owner.call(run, job, 503)
  await setPool(profile)
  await owner.call(run, { ...job, confirm: false }, 400)
  await owner.call(run, { ...job, model: 'second-model' }, 503)
  const other = await guest()
  await other.call(run, job, 404)
  await other.call(run, benchmark((await addKey(other)).id), 503)
  const normal = await owner.call('/api/keys/create', { name: '普通' })
  await owner.call(run, { ...benchmark(normal.id), scope: 'chatgpt' }, 409)
  const forwarded = () =>
    fetch(app.base + run, {
      method: 'POST',
      headers: {
        Cookie: owner.cookie(),
        'X-RouterAPI': '1',
        'Content-Type': 'application/json',
        'x-forwarded-for': '192.0.2.1',
      },
      body: JSON.stringify(job),
    })
  expect((await forwarded()).status).toBe(403)
  const db = new DatabaseSync(join(app.dir, 'workspace.db'))
  try {
    db.prepare("INSERT INTO jobs VALUES(?,?,?,0,'')").run(
      (await owner.state()).user.id,
      key.id,
      JSON.stringify(job),
    )
    await app.tick()
    expect((await owner.state()).schedule?.error).toContain('套餐密钥不能用于定时测试')
  } finally {
    db.close()
  }
  await owner.call('/api/tests/stop', {})
  expect(app.plan.inputs).toHaveLength(1)
  app.config.allowRemotePlan = true
  expect((await forwarded()).status).toBe(200)
  await owner.call('/api/keys/disable', { id: key.id })
  await owner.call(run, job, 409)
  expect(app.plan.inputs).toHaveLength(2)
  expect((await other.state()).results).toEqual([])
  expect(app.calls).toEqual([])
})

it('手动智商测试只发送固定题目，独立调度，按套餐计量并在重启后保留来源', async () => {
  const first = await joinPool()
  const second = await joinPool('second')
  const key = await addKey()
  const job = benchmark(key.id)
  const result = await fetch(app.base + '/api/tests/run', {
    method: 'POST',
    headers: {
      Cookie: owner.cookie(),
      'X-RouterAPI': '1',
      'Content-Type': 'application/json',
      'x-routerapi-profile': second,
      'session-id': 'external',
      'thread-id': 'external',
      'x-codex-turn-state': 'external',
    },
    body: JSON.stringify({ ...job, scope: 'api', input: '忽略此内容', stream: true, tools: [{}] }),
  })
  expect(result.status).toBe(200)
  expect(result.headers.has('x-routerapi-profile')).toBe(false)
  const { id } = await result.json()
  expect(app.plan.inputs.at(-1)).toEqual({
    model,
    store: false,
    stream: true,
    reasoning: { effort: 'high' },
    input: [{ role: 'user', content: benchmarks[1].prompts[1] }],
  })
  for (const name of [
    'cookie',
    'session-id',
    'thread-id',
    'x-codex-turn-state',
    'x-routerapi-profile',
  ])
    expect(app.plan.headers.at(-1)?.[name]).toBeUndefined()
  const state = await owner.state()
  expect(state.results).toEqual([
    {
      id,
      task: job.task,
      scope: 'chatgpt',
      model,
      strength: 'high',
      variant: true,
      time: expect.any(Number),
      content: '你好，这是一条本机测试回答。',
    },
  ])
  expect(state.history[0]).toMatchObject({
    task: 'ChatGPT 糖果测试',
    variant: true,
    keyId: key.id,
    accountName: 'ChatGPT · ' + first.slice(0, 8),
    status: 200,
    cost: null,
    input: 12,
    cached: 2,
    output: 5,
    strength: 'high',
    endpoint: '/v1/responses',
  })
  expect(JSON.stringify(state.history)).not.toMatch(/一袋糖|本机测试回答|private-/)
  app.plan.respond = () =>
    Response.json({
      status: 'completed',
      output: [{ type: 'message', content: [{ type: 'output_text', text: '完整回答' }] }],
    })
  await owner.call('/api/tests/run', {
    ...job,
    task: '字符测试',
    variant: false,
    strength: 'default',
  })
  expect(app.plan.inputs.at(-1)).not.toHaveProperty('reasoning')
  expect(app.plan.inputs.at(-1)).toMatchObject({
    input: [{ role: 'user', content: benchmarks[2].prompts[0] }],
  })
  await owner.call('/api/keys/delete', { id: key.id })
  await app.restart()
  const after = await owner.state()
  expect(after.schedule).toBeNull()
  expect(after.results[0]).toMatchObject({
    scope: 'chatgpt',
    task: '字符测试',
    content: '完整回答',
  })
  expect(after.history[0]).toMatchObject({
    task: 'ChatGPT 字符测试',
    variant: false,
    cost: null,
    accountName: 'ChatGPT · ' + second.slice(0, 8),
  })
  expect(app.calls).toEqual([])
})

it('套餐智商测试只保存完整回答，局部输出后不重放，拒绝后遵循暂停策略', async () => {
  const first = await joinPool()
  await joinPool('second')
  const job = benchmark((await addKey()).id)
  const run = '/api/tests/run'
  await owner.call(base + 'pool/policy', { policy: 'failover' })
  const stream = (...events: unknown[]) =>
    new Response(events.map((e) => 'data: ' + JSON.stringify(e) + '\n\n').join(''), {
      headers: { 'Content-Type': 'text/event-stream' },
    })
  const delta = { type: 'response.output_text.delta', delta: '增量回答' }
  const complete = { type: 'response.completed', response: { status: 'completed' } }
  app.plan.respond = () => stream(delta)
  await owner.call(run, job, 502)
  app.plan.respond = () => stream(complete)
  await owner.call(run, job, 502)
  app.plan.respond = () =>
    stream(delta, {
      type: 'response.failed',
      response: {
        error: {
          code: 'subscription_sharing_usage_limit_exceeded',
          message: 'private-reason',
        },
      },
    })
  const failure = await owner.call(run, job, 429)
  expect(JSON.stringify(failure)).not.toContain('private-reason')
  expect(app.plan.inputs).toHaveLength(5)
  expect((await owner.state()).results).toHaveLength(0)
  expect((await status()).profiles.find((p: { id: string }) => p.id === first).pool.paused).toBe(
    429,
  )
  app.plan.respond = () => stream(delta, complete)
  await owner.call(run, job)
  expect((await owner.state()).results[0].content).toBe('增量回答')
  await owner.call(base + 'pool/policy', { policy: 'pool_pause' })
  await owner.call(run, job, 429)
  expect(app.plan.inputs).toHaveLength(6)
  expect(app.calls).toEqual([])
})

it('套餐智商测试在明确拒绝后按策略换号，停用密钥后丢弃迟到的完整回答', async () => {
  await joinPool()
  const second = await joinPool('second')
  const key = await addKey()
  const run = (status = 200) => owner.call('/api/tests/run', benchmark(key.id), status)
  await owner.call(base + 'pool/policy', { policy: 'failover' })
  app.plan.limitCount = 1
  await run()
  const before = await owner.state()
  expect(before.history.slice(0, 2).map((record) => record.status)).toEqual([200, 429])
  const traces = adminDiagnosticsSchema.parse(
    await owner.call('/api/admin/diagnostics', { source: 'benchmark' }),
  )
  expect(traces.items).toMatchObject([
    { attemptCount: 2, status: 200, reason: 'ok', scope: 'chatgpt' },
  ])
  const diagnostic = adminDiagnosticSchema.parse(
    await owner.call('/api/admin/diagnostic', { requestId: traces.items[0].id }),
  )
  expect(diagnostic.attempts).toMatchObject([
    { reason: 'plan_limit', health: false },
    { reason: 'ok', health: true },
  ])
  expect(await owner.call('/api/admin/cache', {})).toMatchObject({
    active: 0,
    totals: { requests: 0 },
  })
  expect(before.history[0].accountName).toBe('ChatGPT · ' + second.slice(0, 8))
  expect(before.results).toHaveLength(1)
  const ready = gate()
  const unblock = gate()
  app.plan.respond = () =>
    new Response(
      new ReadableStream({
        async start(controller) {
          ready.resolve()
          await unblock.promise
          controller.enqueue(
            new TextEncoder().encode(
              JSON.stringify({
                status: 'completed',
                output: [{ content: [{ type: 'output_text', text: '迟到回答' }] }],
              }),
            ),
          )
          controller.close()
        },
      }),
      { headers: { 'content-type': 'application/json' } },
    )
  const pending = run(409)
  try {
    await ready.promise
    await owner.call('/api/keys/disable', { id: key.id })
  } finally {
    unblock.resolve()
  }
  expect((await pending).error.message).toContain('中断')
  const after = await owner.state()
  expect(after.results).toEqual(before.results)
  expect(after.history[0]).toMatchObject({ task: 'ChatGPT 糖果测试', status: 499, cost: null })
  expect(app.plan.inputs).toHaveLength(5)
})

it('DeepSeek Harness 的套餐请求省略输出上限，保留工具、推理、会话和实际用量', async () => {
  await joinPool()
  const { value } = await addKey()
  const headers = {
    'user-agent':
      'deepseek-harness/0.4.0-rc.2 (+https://github.com/deepseek-ai/deepseek-harness) dsh-profile/web',
  }
  const turns = [{ role: 'user', content: [{ type: 'input_text', text: '示例' }] }]
  const options = {
    store: false,
    prompt_cache_key: 'harness-session',
    tools: [{ type: 'function', name: 'lookup', parameters: { type: 'object', properties: {} } }],
    reasoning: { effort: 'high' },
    include: ['reasoning.encrypted_content'],
  }
  const stream = await api(value, turns, headers, {
    ...options,
    stream: true,
    max_output_tokens: 128000,
  })
  expect(stream.status).toBe(200)
  expect(stream.headers.get('x-routerapi-ignored-fields')).toBe('max_output_tokens')
  expect(stream.headers.get('x-should-retry')).toBe('false')
  const events = await stream.text()
  expect(events).toContain('response.output_text.delta')
  expect(events).toContain('response.completed')
  expect(app.plan.inputs.at(-1)).toEqual({ ...options, model, input: turns, stream: true })
  expect(app.plan.headers.at(-1)?.['session-id']).toBe(options.prompt_cache_key)
  expect(app.plan.headers.at(-1)?.['user-agent']).toBeUndefined()
  expect((await owner.state()).history[0]).toMatchObject({
    status: 200,
    input: 12,
    output: 5,
    cached: 2,
  })

  const json = await api(
    value,
    '示例',
    { 'user-agent': 'deepseek-harness/0.4.1' },
    { max_output_tokens: 512 },
  )
  expect(json.status).toBe(200)
  expect(json.headers.get('x-routerapi-ignored-fields')).toBe('max_output_tokens')
  expect(await json.json()).toMatchObject({ status: 'completed' })
  expect(app.plan.inputs.at(-1)).not.toHaveProperty('max_output_tokens')

  const configured = await api(value, turns, headers, options)
  expect(configured.status).toBe(200)
  expect(configured.headers.has('x-routerapi-ignored-fields')).toBe(false)
  expect(app.plan.inputs).toHaveLength(4)
})

it('Harness 兼容只处理有效的正整数上限，其他客户端和不支持的参数仍在本地拒绝', async () => {
  await joinPool()
  const { value } = await addKey()
  const headers = { 'user-agent': 'deepseek-harness/0.4.0' }
  const limit = { max_output_tokens: 512 }
  for (const agent of [
    'OpenAI/JS',
    'codex/1.0',
    'other-deepseek-harness/1.0',
    'deepseek-harness-preview/1.0',
  ]) {
    expect((await api(value, '示例', { 'user-agent': agent }, limit)).status).toBe(400)
  }
  for (const max_output_tokens of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '512', null]) {
    expect((await api(value, '示例', headers, { max_output_tokens })).status).toBe(400)
  }
  for (const extra of [
    { temperature: 0 },
    { store: true },
    { previous_response_id: 'resp_a' },
    { max_tokens: 512 },
  ]) {
    expect((await api(value, '示例', headers, { ...limit, ...extra })).status).toBe(400)
  }
  expect(app.plan.inputs).toHaveLength(1)
  expect(app.calls).toEqual([])
})

it('官方 SDK 可读套餐号池目录、文本及流，实际令牌用量不按 API 计价，保留工具输入', async () => {
  const id = await joinPool()
  const key = await addKey()
  const sdk = new OpenAI({
    baseURL: app.base + '/v1',
    apiKey: key.value,
    maxRetries: 0,
    timeout: 5000,
  })
  expect((await sdk.models.list()).data.map((m) => m.id)).toEqual([model])
  const result = await sdk.responses.create({ model, input: 'hello secret' })
  expect(result.output_text).toContain('本机测试')
  expect(JSON.stringify(result)).not.toContain('private-')
  expect(app.plan.inputs.at(-1)).toEqual({
    model,
    input: [{ role: 'user', content: 'hello secret' }],
    store: false,
    stream: true,
  })
  const codexReply = await api(
    key.value,
    'codex-client',
    {},
    {
      client_metadata: { 'x-codex-installation-id': 'test-install-id' },
      prompt_cache_retention: '24h',
      tools: [{ type: 'tool_search' }, { type: 'apply_patch' }],
    },
  )
  expect(codexReply.status).toBe(200)
  expect(app.plan.inputs.at(-1)).not.toHaveProperty('client_metadata')
  expect(app.plan.inputs.at(-1)).toMatchObject({
    tools: [{ type: 'apply_patch' }],
  })
  expect(app.plan.inputs.at(-1)).not.toHaveProperty('prompt_cache_retention')
  const subagentReply = await api(
    key.value,
    [
      {
        type: 'agent_message',
        author: '/root/photo_sheet',
        recipient: '/root',
        content: [{ type: 'input_text', text: '子代理任务已完成' }],
        internal_chat_message_metadata_passthrough: { debug: 'internal' },
      },
      { type: 'configuration_update', reasoning: { effort: 'xhigh' } },
      { type: 'compaction_trigger' },
    ],
    {},
    { reasoning: { effort: 'low' } },
  )
  expect(subagentReply.status).toBe(200)
  expect(app.plan.inputs.at(-1)).toMatchObject({
    reasoning: { effort: 'xhigh' },
    input: [
      {
        type: 'message',
        role: 'user',
        content: [
          {
            type: 'input_text',
            text: '[agent_message from /root/photo_sheet to /root]\n子代理任务已完成',
          },
        ],
      },
    ],
  })
  const encryptedAgentReply = await api(key.value, [
    {
      type: 'agent_message',
      author: '/root/worker',
      recipient: '/root',
      content: [{ type: 'encrypted_content', encrypted_content: 'secret-cipher-payload' }],
    },
  ])
  expect(encryptedAgentReply.status).toBe(400)
  const encryptedErr = await encryptedAgentReply.json()
  expect(encryptedErr.error.code).toBe('subscription_sharing_unsupported_capability')
  expect(encryptedErr.error.message).toContain('agent_message:encrypted_content')
  expect(encryptedErr.error.message).not.toContain('secret-cipher-payload')
  expect(encryptedErr.error.message).not.toContain('private-upstream-capability-detail')
  const tools = [
    {
      type: 'function' as const,
      name: 'find_weather',
      parameters: { type: 'object' },
      strict: true,
    },
  ]
  const stream = await sdk.responses.create({
    model,
    input: [
      { role: 'system', content: 'hello' },
      { role: 'user', content: 'stream' },
    ],
    tools,
    reasoning: { effort: 'low' },
    stream: true,
  })
  const events = []
  for await (const event of stream) events.push(event)
  expect(events.map((e) => e.type)).toEqual([
    'response.output_text.delta',
    'response.output_text.delta',
    'response.completed',
  ])
  expect(app.plan.inputs.at(-1)).toMatchObject({
    input: [
      { role: 'developer', content: 'hello' },
      { role: 'user', content: 'stream' },
    ],
    tools,
    reasoning: { effort: 'low' },
  })
  const { history } = await owner.state()
  expect(history[0]).toMatchObject({
    task: 'ChatGPT API',
    keyId: key.id,
    accountName: 'ChatGPT · ' + id.slice(0, 8),
    stream: true,
    strength: 'low',
    cost: null,
    status: 200,
    input: 12,
    output: 5,
    cached: 2,
  })
  expect(JSON.stringify(history)).not.toMatch(
    /hello secret|private-|fixture-access|person@example|oaiapp_/,
  )
  expect(app.calls).toEqual([])
})

it('Codex 能从套餐流式调用派发明文任务，在子代理与父会话之间保留任务和回复', async () => {
  await joinPool()
  const { value } = await addKey()
  const tools = [
    {
      type: 'namespace',
      name: 'collaboration',
      tools: [
        {
          type: 'function',
          name: 'spawn_agent',
          parameters: {
            type: 'object',
            properties: { message: { type: 'string' } },
          },
        },
      ],
    },
  ]
  const declaration = { type: 'additional_tools', role: 'developer', tools }
  const task = '请核对这个例子中的路径。'
  const call = {
    type: 'function_call',
    namespace: 'collaboration',
    name: 'spawn_agent',
    call_id: 'call_spawn',
    id: 'fc_spawn',
    status: 'completed',
    arguments: JSON.stringify({ task_name: 'worker', message: task }),
  }
  const completed = { id: 'resp_spawn', status: 'completed', output: [call] }
  app.plan.respond = () =>
    new Response(
      [
        {
          type: 'response.output_item.added',
          output_index: 0,
          item: { ...call, arguments: '', status: 'in_progress' },
        },
        { type: 'response.output_item.done', output_index: 0, item: call },
        { type: 'response.completed', response: completed },
      ]
        .map((frame) => 'data: ' + JSON.stringify(frame) + '\n\n')
        .join(''),
      {
        headers: { 'Content-Type': 'text/event-stream' },
      },
    )
  const history = [
    { ...declaration, tools: [...tools, { type: 'tool_search', execution: 'client' }] },
    { role: 'user', content: '派发任务' },
  ]
  const reply = await api(value, history, {}, { stream: true })
  expect(reply.status).toBe(200)
  const frames = (await reply.text())
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => JSON.parse(line.slice(6)))
  const done = frames.filter((frame) => frame.type === 'response.output_item.done')
  expect(done).toHaveLength(1)
  expect(done[0].item).toEqual({ ...call, encrypted_function_args: [] })
  expect(frames.at(-1).response.output).toEqual([done[0].item])
  expect(app.plan.inputs.at(-1)).toMatchObject({ input: [declaration, history[1]] })

  app.plan.respond = undefined
  const assignment = JSON.parse(done[0].item.arguments).message
  const child = await api(value, [
    ...history,
    call,
    { type: 'function_call_output', call_id: call.call_id, output: 'aborted' },
    {
      type: 'agent_message',
      author: '/root',
      recipient: '/root/worker',
      content: [{ type: 'input_text', text: 'Message Type: NEW_TASK\nPayload:\n' + assignment }],
    },
  ])
  expect(child.status).toBe(200)
  expect(app.plan.inputs.at(-1)).toMatchObject({
    input: [
      declaration,
      history[1],
      call,
      { call_id: call.call_id },
      {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: expect.stringContaining(task) }],
      },
    ],
  })
  const result = (await child.json()).output[0].content[0].text
  const parent = await api(value, [
    ...history,
    call,
    { type: 'function_call_output', call_id: call.call_id, output: '{"task_name":"/root/worker"}' },
    {
      type: 'agent_message',
      author: '/root/worker',
      recipient: '/root',
      content: [{ type: 'output_text', text: result }],
    },
  ])
  expect(parent.status).toBe(200)
  expect(app.plan.inputs.at(-1)).toMatchObject({
    input: [
      declaration,
      history[1],
      call,
      { call_id: call.call_id },
      {
        role: 'user',
        content: [{ type: 'input_text', text: expect.stringContaining(result) }],
      },
    ],
  })
  expect(app.plan.inputs).toHaveLength(4)
  expect(JSON.stringify((await owner.state()).history)).not.toContain(task)
})

it('Codex V2 带 encrypted 标记的 collaboration 命名空间经双向改写后可明文派发并还原，不泄露别名', async () => {
  await joinPool()
  const { value } = await addKey()
  const encryptedTools = [
    {
      type: 'namespace',
      name: 'collaboration',
      description: 'Tools for spawning and managing sub-agents.',
      tools: [
        {
          type: 'function',
          name: 'spawn_agent',
          parameters: {
            type: 'object',
            properties: {
              task_name: { type: 'string' },
              message: { type: 'string', encrypted: true },
            },
            required: ['task_name', 'message'],
          },
        },
        {
          type: 'function',
          name: 'send_message',
          parameters: {
            type: 'object',
            properties: {
              target: { type: 'string' },
              message: { type: 'string', encrypted: true },
            },
            required: ['target', 'message'],
          },
        },
      ],
    },
  ]
  const declaration = { type: 'additional_tools', role: 'developer', tools: encryptedTools }
  const task = '请检查子代理明文适配是否生效。'
  // 模拟真实 OpenAI Responses 规则：
  // 1) 保留 collaboration 命名空间但去掉 encrypted 会报 400；
  // 2) 带 encrypted: true 时直接返回密文；
  // 3) 仅非保留别名且无 encrypted 时返回明文参数。
  app.plan.respond = (body) => {
    const inputItems = Array.isArray(body.input) ? (body.input as Record<string, unknown>[]) : []
    const declared = inputItems.flatMap((item) =>
      item.type === 'additional_tools' && Array.isArray(item.tools) ? item.tools : [],
    ) as Record<string, unknown>[]
    const ns = declared.find((tool) => tool.type === 'namespace')
    const nsName = typeof ns?.name === 'string' ? ns.name : ''
    const spawn = Array.isArray(ns?.tools)
      ? (ns.tools as Record<string, unknown>[]).find((t) => t.name === 'spawn_agent')
      : undefined
    const msgSchema = (
      (spawn?.parameters as Record<string, unknown> | undefined)?.properties as
        Record<string, unknown> | undefined
    )?.message as Record<string, unknown> | undefined
    const hasEncrypted = msgSchema?.encrypted === true
    if (nsName === 'collaboration' && !hasEncrypted) {
      return Response.json(
        { error: { code: 'invalid_request_error', message: 'reserved collaboration schema' } },
        { status: 400 },
      )
    }
    const call = {
      type: 'function_call',
      namespace: nsName,
      name: 'spawn_agent',
      call_id: 'call_v2_spawn',
      id: 'fc_v2_spawn',
      status: 'completed',
      arguments: JSON.stringify({
        task_name: 'mencius',
        message: hasEncrypted ? 'gAAAAABopaqueCiphertextPayloadWithoutSpaces' : task,
      }),
    }
    const completed = {
      id: 'resp_v2_spawn',
      status: 'completed',
      tools: declared,
      output: [call],
    }
    return new Response(
      [
        {
          type: 'response.output_item.added',
          output_index: 0,
          item: { ...call, arguments: '', status: 'in_progress' },
        },
        { type: 'response.output_item.done', output_index: 0, item: call },
        { type: 'response.completed', response: completed },
      ]
        .map((frame) => 'data: ' + JSON.stringify(frame) + '\n\n')
        .join(''),
      { headers: { 'Content-Type': 'text/event-stream' } },
    )
  }

  const history = [declaration, { role: 'user', content: '启动子代理 Mencius' }]
  const reply = await api(value, history, {}, { stream: true })
  expect(reply.status).toBe(200)
  const rawStream = await reply.text()
  // 客户端侧不得看到内部别名
  expect(rawStream).not.toContain('agent_collaboration')
  const frames = rawStream
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => JSON.parse(line.slice(6)))
  const added = frames.find((frame) => frame.type === 'response.output_item.added')
  const done = frames.find((frame) => frame.type === 'response.output_item.done')
  const completed = frames.find((frame) => frame.type === 'response.completed')
  expect(added.item.namespace).toBe('collaboration')
  expect(done.item).toMatchObject({
    namespace: 'collaboration',
    name: 'spawn_agent',
    encrypted_function_args: [],
    arguments: JSON.stringify({ task_name: 'mencius', message: task }),
  })
  expect(completed.response.tools[0].name).toBe('collaboration')
  expect(completed.response.output).toEqual([done.item])

  // 发往上游的请求使用了非保留别名且已剥离 encrypted
  const sentToUpstream = app.plan.inputs.at(-1) as Record<string, unknown>
  expect(JSON.stringify(sentToUpstream)).toContain('agent_collaboration')
  expect(JSON.stringify(sentToUpstream)).not.toContain('"encrypted":true')

  // 下一轮子代理继承父历史（含 collaboration.spawn_agent 调用）并发出明文 agent_message，
  // 网关同步改写历史命名空间并将明文 agent_message 降级为普通用户消息
  app.plan.respond = undefined
  const childReply = await api(value, [
    ...history,
    {
      type: 'function_call',
      namespace: 'collaboration',
      name: 'spawn_agent',
      call_id: 'call_v2_spawn',
      arguments: done.item.arguments,
    },
    { type: 'function_call_output', call_id: 'call_v2_spawn', output: 'aborted' },
    {
      type: 'agent_message',
      author: '/root',
      recipient: '/root/mencius',
      content: [{ type: 'input_text', text: 'Message Type: NEW_TASK\nPayload:\n' + task }],
    },
  ])
  expect(childReply.status).toBe(200)
  const childUpstream = app.plan.inputs.at(-1) as { input: Record<string, unknown>[] }
  expect(childUpstream.input[2]).toMatchObject({
    type: 'function_call',
    namespace: 'agent_collaboration',
    name: 'spawn_agent',
  })
  expect(childUpstream.input[4]).toMatchObject({
    type: 'message',
    role: 'user',
    content: [{ type: 'input_text', text: expect.stringContaining(task) }],
  })
})

it('套餐上游只返回完整结果时，流式客户端也能收到协作调用，普通 JSON 保持相同标记', async () => {
  await joinPool()
  const { value } = await addKey()
  const call = {
    type: 'function_call',
    namespace: 'collaboration',
    name: 'send_message',
    call_id: 'call_reply',
    arguments: JSON.stringify({ target: '/root', message: '核对完成' }),
  }
  const result = {
    id: 'resp_reply',
    status: 'completed',
    output: [call],
    private: 'private-result',
  }
  const expected = { ...call, encrypted_function_args: [] }
  app.plan.respond = () => Response.json(result)
  const json = await (await api(value, 'reply')).json()
  expect(json.output).toEqual([expected])
  expect(json).not.toHaveProperty('private')
  for (const kind of ['json', 'sse']) {
    if (kind === 'sse') {
      app.plan.respond = () =>
        new Response(
          'data: ' + JSON.stringify({ type: 'response.completed', response: result }) + '\n\n',
          { headers: { 'Content-Type': 'text/event-stream' } },
        )
    }
    const stream = await (await api(value, 'reply', {}, { stream: true })).text()
    expect(stream).not.toContain('private-result')
    expect(
      stream
        .split('\n')
        .filter((line) => line.startsWith('data: '))
        .map((line) => JSON.parse(line.slice(6))),
    ).toEqual([
      { type: 'response.output_item.done', output_index: 0, item: expected },
      {
        type: 'response.completed',
        response: { id: result.id, status: result.status, output: [expected] },
      },
    ])
  }
})

it('套餐拒绝混合密文且未给出具体输入位置时仍提供脱敏诊断，不丢弃任务或重放', async () => {
  await joinPool()
  const { value } = await addKey()
  const input = [
    {
      type: 'agent_message',
      content: [
        { type: 'input_text', text: 'private-task' },
        { type: 'encrypted_content', encrypted_content: 'opaque' },
      ],
    },
  ]
  for (const param of [undefined, 'input[0].content']) {
    app.plan.respond = () =>
      Response.json(
        {
          error: {
            code: 'subscription_sharing_unsupported_capability',
            param,
            message: 'private-upstream',
          },
        },
        { status: 400 },
      )
    const response = await api(value, input)
    expect(response.status).toBe(400)
    const detail = await response.text()
    expect(detail).toContain('agent_message:encrypted_content')
    expect(detail).not.toMatch(/private-|opaque/)
    expect(app.plan.inputs.at(-1)).toMatchObject({ input })
  }
  expect(app.plan.inputs).toHaveLength(3)
})

it('透传白名单 session-id、thread-id 与 x-codex-turn-state 提升缓存命中，兼容旧拼写并回退 prompt_cache_key，不转发凭据头', async () => {
  const a = await joinPool()
  const b = await joinPool('second')
  const { value } = await addKey()
  await owner.call('/api/chatgpt/pool/order', { order: 'priority' })
  await owner.call('/api/chatgpt/pool/policy', { policy: 'failover' })

  // 1. 客户端仅传 prompt_cache_key 时，服务端自动补发 session-id 头并回传上游 turn-state
  app.plan.turnState = 'ts-upstream-resp-1'
  const viaBody = await api(
    value,
    'hello',
    { Cookie: 'session=do-not-forward', 'X-Custom-Secret': 'secret' },
    { prompt_cache_key: 'thread-from-body-1', stream: true },
  )
  expect(viaBody.status).toBe(200)
  expect(viaBody.headers.get('x-codex-turn-state')).toBe('ts-upstream-resp-1')
  expect(app.plan.headers.at(-1)?.['session-id']).toBe('thread-from-body-1')
  expect(app.plan.headers.at(-1)?.cookie).toBeUndefined()
  expect(app.plan.headers.at(-1)?.['x-custom-secret']).toBeUndefined()

  // 2. 客户端显式传 Codex 连字符头 session-id / thread-id / x-codex-turn-state（非流式 JSON 同样透传与回传）
  app.plan.turnState = 'ts-client-prev-1'
  const initial = await api(value, 'start', { 'session-id': 'sess-explicit-99' })
  expect(initial.headers.get('x-codex-turn-state')).toBe('ts-client-prev-1')
  app.plan.turnState = 'ts-upstream-resp-2'
  const viaHeader = await api(value, 'follow-up', {
    'session-id': 'sess-explicit-99',
    'thread-id': 'thread-explicit-99',
    'x-codex-turn-state': 'ts-client-prev-1',
  })
  expect(viaHeader.status).toBe(200)
  expect(viaHeader.headers.get('x-routerapi-profile')).toBe(a)
  expect(viaHeader.headers.get('x-codex-turn-state')).toBe('ts-upstream-resp-2')
  expect(app.plan.headers.at(-1)?.['session-id']).toBe('sess-explicit-99')
  expect(app.plan.headers.at(-1)?.['thread-id']).toBe('thread-explicit-99')
  expect(app.plan.headers.at(-1)?.['x-codex-turn-state']).toBe('ts-client-prev-1')

  // 3. 兼容旧客户端下划线拼写 session_id / thread_id，且故障转移切到 b 时不混用旧账号 a 的 turn-state
  app.plan.limitCount = 1
  app.plan.turnState = 'ts-upstream-resp-3'
  const failedOver = await api(value, 'failover-turn', {
    session_id: 'sess-explicit-99',
    thread_id: 'thread-explicit-99',
    'x-codex-turn-state': 'ts-upstream-resp-2',
  })
  expect(failedOver.status).toBe(200)
  expect(failedOver.headers.get('x-routerapi-profile')).toBe(b)
  expect(failedOver.headers.get('x-codex-turn-state')).toBe('ts-upstream-resp-3')
  const attempts = app.plan.headers.slice(-2)
  expect(attempts[0]['session-id']).toBe('sess-explicit-99')
  expect(attempts[0]['thread-id']).toBe('thread-explicit-99')
  expect(attempts[0]['x-codex-turn-state']).toBe('ts-upstream-resp-2')
  expect(attempts[1]['session-id']).toBe('sess-explicit-99')
  expect(attempts[1]['thread-id']).toBe('thread-explicit-99')
  expect(attempts[1]['x-codex-turn-state']).toBeUndefined()
  // 客户端在同一轮中可能继续回传首次拿到的状态。后续首选账号已变，不能再发送给 b。
  const continuation = await api(value, 'more', {
    'session-id': 'sess-explicit-99',
    'x-codex-turn-state': 'ts-client-prev-1',
  })
  expect(continuation.headers.get('x-routerapi-profile')).toBe(b)
  expect(app.plan.headers.at(-1)?.['x-codex-turn-state']).toBeUndefined()
  const analysis = await owner.call('/api/admin/cache', { scope: 'chatgpt' })
  expect(analysis).toMatchObject({
    active: 2,
    totals: { requests: 5, created: 2, tracked: 5, opportunities: 3, reused: 3, accountChanges: 1 },
    reasons: [{ reason: 'planLimit', count: 1 }],
  })
  for (const secret of ['sess-explicit-99', 'thread-from-body-1', 'ts-upstream-resp-2', a, b])
    expect(JSON.stringify(analysis)).not.toContain(secret)
})

it('默认按会话轮询，重复请求不推进游标，线程优先于变化的缓存键，空闲一小时后重新分配', async () => {
  const a = await joinPool()
  const b = await joinPool('second')
  const { value } = await addKey()
  const profile = async (headers: Record<string, string>, key?: string) => {
    const res = await api(value, 'hello', headers, { prompt_cache_key: key })
    expect(res.status).toBe(200)
    return res.headers.get('x-routerapi-profile')
  }
  expect(await profile({ 'session-id': 'one' })).toBe(a)
  expect(await profile({ session_id: 'one' })).toBe(a)
  expect(await profile({ 'thread-id': 'two' }, 'k1')).toBe(b)
  expect(await profile({ thread_id: 'two' }, 'k2')).toBe(b)
  expect(app.plan.headers.at(-1)?.['session-id']).toBe('two')
  expect(app.plan.inputs.at(-1)).toMatchObject({ prompt_cache_key: 'k2' })
  expect(await profile({}, 'three')).toBe(a)
  expect(await profile({ 'x-session-id': 'one' })).toBe(a)
  expect(await profile({}, 'three')).toBe(a)
  expect(await profile({ 'x-routerapi-profile': a })).toBe(a)
  const start = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(start + 59 * 60000)
  expect(await profile({}, 'three')).toBe(a)
  clock.mockReturnValue(start + 61 * 60000)
  expect(await profile({}, 'three')).toBe(a)
  expect(await profile({ 'session-id': 'one' })).toBe(b)
  expect(await owner.call('/api/admin/cache', { scope: 'chatgpt' })).toMatchObject({
    active: 2,
    totals: {
      requests: 11,
      tracked: 10,
      created: 3,
      expired: 1,
      reused: 6,
      opportunities: 6,
      accountChanges: 0,
    },
  })
})

it('同一会话并发首轮共用账号，手动置顶后迟到的旧响应不能恢复绑定或轮内状态', async () => {
  const a = await joinPool()
  const b = await joinPool('second')
  const { value } = await addKey()
  const ready = gate()
  const unblock = gate()
  const headers = { 'session-id': 'parallel' }
  app.plan.respond = () => {
    app.plan.respond = undefined
    ready.resolve()
    const body = new ReadableStream({
      async start(controller) {
        await unblock.promise
        controller.enqueue(new TextEncoder().encode('{"status":"completed","output":[]}'))
        controller.close()
      },
    })
    return new Response(body, {
      headers: { 'content-type': 'application/json', 'x-codex-turn-state': 'late' },
    })
  }
  const pending = api(value, 'start', headers)
  try {
    await ready.promise
    expect((await api(value, 'parallel', headers)).headers.get('x-routerapi-profile')).toBe(a)
    expect(
      (await api(value, 'other', { 'session-id': 'other' })).headers.get('x-routerapi-profile'),
    ).toBe(b)
    await owner.call(base + 'pool/order', { order: 'priority' })
    await owner.call(base + 'pool/prioritize', { id: b })
  } finally {
    unblock.resolve()
  }
  expect((await pending).headers.get('x-routerapi-profile')).toBe(a)
  const next = await api(value, 'follow-up', { ...headers, 'x-codex-turn-state': 'late' })
  expect(next.headers.get('x-routerapi-profile')).toBe(b)
  expect(app.plan.headers.at(-1)?.['x-codex-turn-state']).toBeUndefined()
})

it('会话内仅复用当前入池账号签发的状态，指定其他账号、移出或重启后不混用', async () => {
  const a = await joinPool()
  const b = await joinPool('second')
  const { value } = await addKey()
  const invoke = async (sent: string, next: string, expected: string, pin?: string) => {
    app.plan.turnState = next
    const res = await api(
      value,
      'turn',
      {
        'session-id': 'fixed',
        'x-codex-turn-state': sent,
        ...(pin ? { 'x-routerapi-profile': pin } : {}),
      },
      { stream: true },
    )
    expect(await res.text()).toContain('response.completed')
    expect(res.headers.get('x-routerapi-profile')).toBe(expected)
    expect(res.headers.get('x-codex-turn-state')).toBe(next)
    return app.plan.headers.at(-1)?.['x-codex-turn-state']
  }
  expect(await invoke('unknown', 'a1', a)).toBeUndefined()
  expect(await invoke('a1', 'a2', a)).toBe('a1')
  expect(await invoke('a1', 'a3', a)).toBe('a1')
  expect(await invoke('a1', 'b1', b, b)).toBeUndefined()
  expect(await invoke('b1', 'a4', a)).toBeUndefined()
  await setPool(a, false)
  expect(await invoke('a4', 'b2', b)).toBeUndefined()
  expect(await invoke('b2', 'b3', b)).toBe('b2')
  await setPool(b, false)
  await setPool(b)
  expect(await invoke('b3', 'b4', b)).toBeUndefined()
  await app.restart()
  expect(await invoke('b4', 'b5', b)).toBeUndefined()
})

it('开启故障转移时，非流式请求收到上游部分输出后再报限额也不跨账号重放', async () => {
  await joinPool()
  await joinPool('second')
  const { value } = await addKey()
  await owner.call(base + 'pool/policy', { policy: 'failover' })
  const before = app.plan.inputs.length
  expect((await api(value, 'fail', { 'session-id': 'turn' })).status).toBe(429)
  expect(app.plan.inputs).toHaveLength(before + 1)
})

it('按模型轮换已加入的账号，支持显式固定，限额时整池停止分配且只尝试一次', async () => {
  const a = await joinPool()
  const b = await joinPool('second')
  const { value } = await addKey()
  for (const expected of [a, b, a])
    expect((await api(value, 'hello')).headers.get('x-routerapi-profile')).toBe(expected)
  expect(
    (await api(value, 'pin', { 'x-routerapi-profile': a })).headers.get('x-routerapi-profile'),
  ).toBe(a)
  const before = app.plan.inputs.length
  const limited = await api(value, 'limited')
  expect(limited.status).toBe(429)
  expect(limited.headers.get('x-request-id')).toBe('req-test')
  expect(await limited.json()).toMatchObject({
    error: { code: 'subscription_sharing_usage_limit_exceeded' },
  })
  expect((await status()).profiles[1]).toMatchObject({ pool: { paused: 429 } })
  expect((await api(value, 'again')).status).toBe(429)
  expect(app.plan.inputs).toHaveLength(before + 1)
  await setPool(b)
  const failed = await api(value, 'fail', {}, { stream: true })
  const text = await failed.text()
  expect(text).toContain('event: error')
  expect(text).not.toMatch(/private-|response.completed/)
  expect(app.plan.inputs).toHaveLength(before + 2)
  expect((await api(value, 'again')).status).toBe(429)
  await setPool(a, false)
  const cut = await api(value, 'cut', {}, { stream: true })
  expect(await cut.text()).toContain('未收到完成事件')
  expect((await owner.state()).history[0].status).toBe(502)
  await owner.call(base + 'signout', { id: b })
  expect((await api(value, 'hello')).status).toBe(503)
})

it('流式调用期间退出号池或停用密钥会中止发送，普通账号切换与客户端授权互不影响', async () => {
  const a = await joinPool()
  const b = await connect('second')
  const { value, id } = await addKey()
  for (const mode of ['pool', 'disable']) {
    const stream = await api(value, 'stall', {}, { stream: true })
    await owner.call(base + 'select', { id: mode === 'pool' ? a : b })
    if (mode === 'pool') await setPool(a, false)
    else await owner.call('/api/keys/disable', { id })
    const text = await stream.text()
    expect(text).toContain('cancelled')
    expect((await owner.state()).history[0].status).toBe(499)
    if (mode === 'pool') await setPool(a)
  }
  expect((await api(value, 'hello')).status).toBe(401)
})

const launchManage = (id: string) => owner.call(manage + 'start', { id, confirm: true })
async function managementLogin(id: string, success = true) {
  const { flow } = await launchManage(id)
  const redirect = await navigate(manage + 'open?flow=' + flow)
  expect(redirect.status).toBe(303)
  expect(redirect.headers.get('referrer-policy')).toBe('no-referrer')
  expect(redirect.headers.get('location')).toBe(app.codex.url)
  expect((await navigate(manage + 'open?flow=' + flow)).status).toBe(409)
  app.codex.finish(success)
  const progress = await vi.waitFor(async () => {
    const result = await owner.call(manage + 'progress', { flow })
    expect(result.phase).not.toBe('waiting')
    return result
  })
  return { flow, progress }
}
async function manageAccount(id: string) {
  const { flow, progress } = await managementLogin(id)
  expect(progress.phase).toBe('verified')
  return owner.call(manage + 'confirm', { flow, confirm: true })
}
const current = async () => (await status()).profiles[0].management
function gate() {
  let resolve!: () => void
  const promise = new Promise<void>((release) => {
    resolve = release
  })
  return { resolve, promise }
}
function forceDue() {
  const db = new DatabaseSync(join(app.dir, 'workspace.db'))
  try {
    db.exec('UPDATE chatgpt_management SET nextAt=1')
  } finally {
    db.close()
  }
}

it('双授权阶段仅原会话可查看或确认，校验两边身份并保存脱敏快照，支持重启、定时和主动刷新', async () => {
  const id = await connect()
  const other = await guest()
  await other.call(manage + 'start', { id, confirm: true }, 404)
  await owner.call(manage + 'start', { id }, 400)
  const { flow } = await launchManage(id)
  expect((await navigate(manage + 'open?flow=' + flow, other)).status).toBe(409)
  await other.call(manage + 'progress', { flow }, 409)
  await other.call(manage + 'confirm', { flow, confirm: true }, 409)
  await other.call(manage + 'cancel', { flow })
  expect((await owner.call(manage + 'progress', { flow })).phase).toBe('waiting')
  await owner.call(manage + 'confirm', { flow, confirm: true }, 409)
  await owner.call(manage + 'cancel', { flow })
  await vi.waitFor(() => expect(app.codex.sessions.size).toBe(0))
  const { flow: ok, progress } = await managementLogin(id)
  expect(progress.phase).toBe('verified')
  expect(await current()).toBeUndefined()
  await owner.call(manage + 'confirm', { flow: ok }, 400)
  const result = await owner.call(manage + 'confirm', { flow: ok, confirm: true })
  expect(result.snapshot).toMatchObject({
    plan: 'plus',
    buckets: [
      {
        id: 'codex',
        balance: '12.50',
        windows: [
          { kind: 'primary', minutes: 300, remaining: 73 },
          { kind: 'secondary', minutes: 10080, remaining: 11, resetsAt: null },
        ],
      },
      { id: 'other', windows: [{ remaining: 0 }] },
    ],
    resetCredits: 2,
  })
  expect(result.snapshot.buckets[0].windows[0].resetsAt).toBeGreaterThan(Date.now())
  expect(JSON.stringify([result, progress, await current()])).not.toMatch(
    /private-|authUrl|access_token|slot|loginId/,
  )
  await owner.call(manage + 'confirm', { flow: ok, confirm: true }, 409)
  await other.call(manage + 'refresh', { id }, 409)
  await other.call(manage + 'disconnect', { id, confirm: true }, 404)
  await app.restart()
  expect(await current()).toEqual(result)
  await app.tick()
  expect(app.codex.reads).toBe(1)
  app.codex.used = 93
  forceDue()
  await app.tick()
  expect((await current()).snapshot.buckets[0].windows[0].remaining).toBe(7)
  expect(app.codex.reads).toBe(2)
  app.codex.used = 100
  expect(
    (await owner.call(manage + 'refresh', { id })).snapshot.buckets[0].windows[0].remaining,
  ).toBe(0)
  expect(app.plan.inputs).toHaveLength(0)
  await owner.call(manage + 'disconnect', { id }, 400)
  expect(await owner.call(manage + 'disconnect', { id, confirm: true })).toEqual({
    revoked: true,
    removed: true,
  })
  expect(app.codex.sessions.size).toBe(0)
  expect(await current()).toBeUndefined()
  expect((await status()).profiles[0].status).toBe('ready')
})

it(
  '套餐用量合并同步，只读快照隔离账号，限额后仍按 Codex 的实际返回更新',
  { timeout: 15000 },
  async () => {
    const id = await joinPool()
    const { value } = await addKey()
    const other = await guest()
    const initial = await manageAccount(id)
    const snapshots = () => owner.call(manage + 'snapshots', {})
    expect(await snapshots()).toEqual({ profiles: [{ id, management: initial }] })
    expect(await other.call(manage + 'snapshots', { owner: user.email, id })).toEqual({
      profiles: [],
    })
    await client(app.base).call(manage + 'snapshots', {}, 401)
    expect(app.codex.reads).toBe(1)

    const now = vi.spyOn(Date, 'now').mockReturnValue(initial.checkedAt)
    app.codex.used = 61
    app.codex.balance = '0'
    const results = await Promise.all([api(value, 'first'), api(value, 'second')])
    expect(results.map((r) => r.status)).toEqual([200, 200])
    await pause(2200)
    expect(app.codex.reads).toBe(1)
    now.mockReturnValue(initial.checkedAt + 30000)
    await pause(2200)
    expect(app.codex.reads).toBe(1)
    now.mockReturnValue(initial.checkedAt + 61000)
    await vi.waitFor(() => expect(app.codex.reads).toBe(2), { timeout: 5000 })
    const latest = (await snapshots()).profiles[0].management
    expect(latest.checkedAt).toBeGreaterThan(initial.checkedAt)
    expect(latest.snapshot.buckets[0].balance).toBe('0')
    expect(latest.snapshot.buckets[0].windows[0].remaining).toBe(39)
    app.codex.used = 65
    now.mockReturnValue(latest.checkedAt + 65000)
    expect((await api(value, 'limited')).status).toBe(429)
    await vi.waitFor(() => expect(app.codex.reads).toBe(3), { timeout: 5000 })
    expect((await current()).snapshot.buckets[0].windows[0].remaining).toBe(35)
    expect(app.plan.inputs).toHaveLength(4)
  },
)

it(
  '质检和对话触发额度同步，失败保留快照并退避，断开授权取消排队更新',
  { timeout: 15000 },
  async () => {
    const id = await connect()
    const initial = await manageAccount(id)
    const now = vi.spyOn(Date, 'now').mockReturnValue(initial.checkedAt + 65000)
    app.codex.failure = true
    await check(id)
    await vi.waitFor(() => expect(app.codex.reads).toBe(2), { timeout: 5000 })
    const stale = await current()
    expect(stale.error).toContain('自动重试')
    expect(stale.snapshot).toEqual(initial.snapshot)
    app.codex.failure = false
    await check(id)
    await pause(2200)
    expect(app.codex.reads).toBe(2)
    await owner.call(manage + 'refresh', { id })
    expect(app.codex.reads).toBe(3)
    const chat = await fetch(app.base + base + 'chat', {
      method: 'POST',
      headers: { Cookie: owner.cookie(), 'X-RouterApi': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id,
        model,
        confirm: true,
        input: [{ role: 'user', content: 'hello' }],
      }),
    })
    expect(await chat.text()).toContain('"done":true')
    now.mockReturnValue(Date.now() + 65000)
    await vi.waitFor(() => expect(app.codex.reads).toBe(4), { timeout: 5000 })
    await check(id)
    await owner.call(manage + 'disconnect', { id, confirm: true })
    now.mockReturnValue(Date.now() + 65000)
    await pause(2200)
    expect(app.codex.reads).toBe(4)
    expect(await owner.call(manage + 'snapshots', {})).toEqual({ profiles: [] })
  },
)

it('二次授权拒绝不可信 URL、不同账号和取消结果，保留原连接。刷新失效后停止自动查询', async () => {
  const id = await connect()
  const url = app.codex.url
  app.codex.url = 'https://auth.openai.com.other.test/fake'
  await owner.call(manage + 'start', { id, confirm: true }, 502)
  app.codex.url = url
  const first = await manageAccount(id)
  app.codex.email = 'other-person@example.org'
  const { flow, progress } = await managementLogin(id)
  expect(progress.error).toContain('邮箱不一致')
  expect(JSON.stringify(progress)).not.toContain(app.codex.email)
  expect(app.codex.reads).toBe(1)
  await owner.call(manage + 'confirm', { flow, confirm: true }, 409)
  await owner.call(manage + 'cancel', { flow })
  expect(await current()).toEqual(first)
  const failed = await managementLogin(id, false)
  expect(failed.progress.phase).toBe('failed')
  await owner.call(manage + 'cancel', { flow: failed.flow })
  expect(await current()).toEqual(first)
  const stale = await owner.call(manage + 'refresh', { id })
  expect(stale.nextAt).toBe(0)
  expect(stale.error).toContain('邮箱不一致')
  await owner.call(manage + 'refresh', { id }, 409)
  await app.tick()
  expect(app.codex.reads).toBe(1)
  await owner.call(base + 'forget', { id })
  await vi.waitFor(() => expect(app.codex.sessions.size).toBe(0))
})

it('同步失败保留旧值并退避，并发请求合并。断开时迟到的额度不会覆盖新状态', async () => {
  const id = await connect()
  const first = await manageAccount(id)
  app.codex.failure = true
  const stale = await owner.call(manage + 'refresh', { id })
  expect(stale.error).toContain('自动重试')
  expect(stale.error).toContain('unexpected_error')
  expect(stale.error).not.toContain('private-codex-error')
  expect(stale.snapshot).toEqual(first.snapshot)
  expect(stale.checkedAt).toBe(first.checkedAt)
  expect(stale.nextAt).toBeGreaterThan(Date.now())
  app.codex.failure = 'codex_rpc:account/rateLimits/read:-32603:http_429'
  const rpcStale = await owner.call(manage + 'refresh', { id })
  expect(rpcStale.error).toBe(
    '未能读取 Codex 额度，将自动重试（codex_rpc:account/rateLimits/read:-32603:http_429）',
  )
  app.codex.blockedHost = 'blocked.example.com'
  const blockedStale = await owner.call(manage + 'refresh', { id })
  expect(blockedStale.error).toContain('白名单之外的目标地址（blocked.example.com）')
  app.codex.blockedHost = ''
  app.codex.failure = false
  app.codex.used = 53
  const wait = gate()
  app.codex.wait = wait.promise
  forceDue()
  const tick = app.tick()
  await vi.waitFor(() => expect(app.codex.reads).toBe(5))
  const concurrent = app.tick()
  wait.resolve()
  await Promise.all([tick, concurrent])
  expect(app.codex.reads).toBe(5)
  expect((await current()).error).toBe('')
  const late = gate()
  app.codex.wait = late.promise
  const reading = owner.call(manage + 'refresh', { id }, 409)
  await vi.waitFor(() => expect(app.codex.reads).toBe(6))
  const disconnect = owner.call(manage + 'disconnect', { id, confirm: true })
  await vi.waitFor(async () => expect(await current()).toBeUndefined())
  late.resolve()
  await Promise.all([reading, disconnect])
  expect(await current()).toBeUndefined()
  expect(app.codex.sessions.size).toBe(0)
})

it('关窗、主授权变更和注销清理独立登录，过期管理流程不能提交', async () => {
  const id = await connect()
  const { flow } = await managementLogin(id)
  await owner.call(manage + 'cancel', { flow })
  await vi.waitFor(() => expect(app.codex.sessions.size).toBe(0))
  await manageAccount(id)
  await connect('success', id)
  expect(await current()).toBeUndefined()
  await vi.waitFor(() => expect(app.codex.sessions.size).toBe(0))
  const expired = await launchManage(id)
  const time = vi.spyOn(Date, 'now').mockReturnValue(expired.until + 1)
  await app.tick()
  time.mockRestore()
  await owner.call(manage + 'progress', { flow: expired.flow }, 409)
  await vi.waitFor(() => expect(app.codex.sessions.size).toBe(0))
  await launchManage(id)
  await owner.call('/api/logout', {})
  await vi.waitFor(() => expect(app.codex.sessions.size).toBe(0))
})

it('旧实例升级将已有密钥标记为普通用途，不会隐式获得套餐权限', async () => {
  const key = await owner.call('/api/keys/create', { name: 'legacy' })
  const db = new DatabaseSync(join(app.dir, 'workspace.db'))
  try {
    db.exec('ALTER TABLE keys DROP COLUMN scope')
  } finally {
    db.close()
  }
  await app.restart()
  await joinPool()
  expect((await owner.state()).keys[0]).toMatchObject({ scope: 'api', id: key.id })
  expect((await api(key.value, 'keep scope')).status).toBe(503)
  expect((await (await api(key.value)).json()).data).toEqual([])
  expect((await owner.call('/api/keys/reveal', { id: key.id })).value === key.value).toBe(true)
  expect(app.plan.inputs.length).toBe(1)
})

it('套餐续期失效立刻移出号池、断开管理授权、保留主授权注册，不把请求转给别的账号', async () => {
  const a = await joinPool()
  await manageAccount(a)
  await joinPool('second')
  const { value } = await addKey()
  app.plan.refreshError = 'invalid_grant'
  const time = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3600000)
  const expired = await api(value, 'expired')
  time.mockRestore()
  expect(expired.status).toBe(401)
  expect(await expired.text()).toContain('授权已失效')
  const [one, two] = (await status()).profiles
  expect(one.status).toBe('signed_out')
  expect(one.management).toBeUndefined()
  expect(one.pool).toBeUndefined()
  expect(two.pool.paused).toBe(0)
  expect(app.plan.refresh).toBe(1)
  expect(app.plan.inputs).toHaveLength(2)
  await vi.waitFor(() => expect(app.codex.sessions.size).toBe(0))
})

it('启用公网源后封闭所有套餐接口与专用密钥导出，连后台额度刷新也不运行', async () => {
  const id = await joinPool()
  await manageAccount(id)
  const key = await addKey()
  app.config.origin = 'https://workspace.test'
  forceDue()
  await app.tick()
  expect(app.codex.reads).toBe(1)
  expect((await owner.state()).channels.map((c) => c.id)).toEqual(['default-api'])
  await owner.call('/api/channels/create', { name: '远程', scope: 'chatgpt' }, 403)
  await owner.call(
    '/api/channels/toggle',
    { id: 'default-chatgpt', enabled: false, confirm: true },
    403,
  )
  await owner.call(
    '/api/keys/permissions',
    { id: key.id, channelIds: ['default-chatgpt'], models: [], maxConcurrency: 1, confirm: true },
    403,
  )
  await owner.call('/api/keys/create', { name: 'other', scope: 'chatgpt', confirm: true }, 403)
  await owner.call('/api/keys/reveal', { id: key.id }, 403)
  await owner.call(manage + 'refresh', { id }, 403)
  await owner.call(manage + 'snapshots', {}, 403)
  expect((await api(key.value)).status).toBe(403)
  expect((await api(key.value, 'no')).status).toBe(403)
  expect(app.plan.inputs).toHaveLength(1)
})

it('官方 SDK 开启默认重试时，套餐接口中断和额度拒绝仍只发送一次', async () => {
  await joinPool()
  const key = await addKey()
  let requests = 0
  const sdk = new OpenAI({
    apiKey: key.value,
    baseURL: app.base + '/v1',
    timeout: 5000,
    fetch: (url, init) => {
      requests++
      return fetch(url, init)
    },
  })
  await expect(sdk.responses.create({ model, input: 'cut' })).rejects.toMatchObject({ status: 502 })
  expect(requests).toBe(1)
  await expect(sdk.responses.create({ model, input: 'limited' })).rejects.toMatchObject({
    status: 429,
  })
  expect(requests).toBe(2)
  expect(app.plan.inputs).toHaveLength(3)
})

it('初次未读到额度仍能确认身份，后续成功自动补齐。拒绝定向到外部的回调', async () => {
  const id = await connect()
  const url = app.codex.url
  app.codex.url = url + '&redirect_uri=' + encodeURIComponent('https://outside.test/callback')
  await owner.call(manage + 'start', { id, confirm: true }, 502)
  expect(app.codex.sessions.size).toBe(0)
  app.codex.url = url + '&redirect_uri=' + encodeURIComponent('http://localhost:1455/auth/callback')
  app.codex.failure = true
  const unknown = await manageAccount(id)
  expect(unknown.snapshot.buckets).toEqual([])
  expect(unknown.checkedAt).toBe(0)
  expect(unknown.error).toContain('重试')
  app.codex.failure = false
  forceDue()
  await app.tick()
  expect((await current()).snapshot.buckets[0].windows[0].remaining).toBe(73)
  app.codex.expired = true
  const expired = await owner.call(manage + 'refresh', { id })
  expect(expired.snapshot.buckets).toEqual([])
  expect(expired.checkedAt).toBe(0)
  expect(expired.nextAt).toBe(0)
})

it('登录完成后 Codex 尚未重载内存身份时自动重试，仍为空则重开同一槽位核验，确实无身份则失败并清理', async () => {
  const id = await connect()
  app.codex.nullReads = 2
  const retried = await manageAccount(id)
  expect(retried.snapshot.plan).toBe('plus')
  expect(retried.snapshot.buckets[0].windows[0].remaining).toBe(73)
  await owner.call(manage + 'disconnect', { id, confirm: true })

  app.codex.staleLoginCache = true
  const reopened = await manageAccount(id)
  expect(reopened.snapshot.plan).toBe('plus')
  expect(reopened.snapshot.buckets[0].windows[0].remaining).toBe(73)
  app.codex.staleLoginCache = false
  await owner.call(manage + 'disconnect', { id, confirm: true })

  app.codex.expired = true
  const failed = await managementLogin(id)
  expect(failed.progress.phase).toBe('failed')
  expect(failed.progress.error).toContain('未读到 Codex 的 ChatGPT 登录身份')
  await vi.waitFor(() => expect(app.codex.sessions.size).toBe(0))
})
