import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { client, provision } from './client'
import { defaultAlertRule } from '../../src/lib/admin-alerts'
import { fixture } from './fixture'

let app: Awaited<ReturnType<typeof fixture>>
let member: Awaited<ReturnType<typeof provision>>
let issued = 0
const defaultApi = 'default-api'
const defaultPlan = 'default-chatgpt'
const create = '/api/channels/create'
const move = '/api/channels/move'
const edit = '/api/channels/edit'
const toggle = '/api/channels/toggle'
const remove = '/api/channels/delete'
const issue = '/api/keys/create'
const grant = '/api/keys/permissions'
const model = 'test-model'

beforeEach(async () => {
  app = await fixture(0, { secondUpstream: true })
  member = await provision(app)
})
afterEach(async () => {
  await app.close()
})

async function channel(name: string, extra: object = {}) {
  const { id } = await member.call(create, { name, scope: 'api', ...extra })
  return String(id)
}

async function add(name: string, channelId: string) {
  const { ticket } = await member.call('/api/accounts/discover', {
    token: 'fixture-' + name,
    lineId: member.lineId,
    channelId,
  })
  const { id } = await member.call('/api/accounts/create', {
    ticket,
    channelId,
    model,
    name,
    confirm: true,
  })
  return String(id)
}
async function keyFor(channelIds: string[], extra: object = {}) {
  const { id, value } = await member.call(issue, {
    name: 'channel-key-' + ++issued,
    channelIds,
    ...extra,
  })
  return { id: String(id), value: String(value) }
}
const invoke = (key: string, session?: string, extra: object = {}, endpoint = '/v1/responses') =>
  fetch(app.base + endpoint, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + key,
      'Content-Type': 'application/json',
      ...(session ? { 'session-id': session } : {}),
    },
    body: JSON.stringify({ model, input: 'sample', ...extra }),
  })
async function models(key: string) {
  const response = await fetch(app.base + '/v1/models', {
    headers: { Authorization: 'Bearer ' + key },
  })
  expect(response.status).toBe(200)
  return (await response.json()).data.map((m: { id: string }) => m.id)
}
const record = async (id: string) => (await member.state()).channels.find((c) => c.id === id)
const benchmark = (keyId: string, chosen = model) => ({
  keyId,
  model: chosen,
  task: '糖果测试',
  variant: true,
  strength: 'high',
  confirm: true,
})

it('同一工作空间约束类型和上游，限定模型和并发的输入格式，停用渠道保留但不能新增授权', async () => {
  const { call, accountId, key } = member
  expect((await member.state()).channels.map((c) => c.id)).toEqual([defaultApi, defaultPlan])
  for (const invalid of [
    { weight: 0 },
    { maxConcurrency: 1001 },
    { priority: -1 },
    { priority: 0.5 },
    { models: ['not a model'] },
    { models: [model, model] },
    { order: 'smart' },
    { policy: 'pool_pause' },
    { outletPolicy: 'direct' },
    { url: 'https://example.org' },
    { owner: 'other' },
  ])
    await call(create, { name: 'invalid', scope: 'api', ...invalid }, 400)
  await call(create, { name: 'wrong', scope: 'chatgpt', upstreamId: 'default' }, 400)
  await call(create, { name: 'unknown', scope: 'api', upstreamId: 'missing' }, 409)
  const id = await channel('self')
  await call(create, { name: 'self', scope: 'api' }, 409)
  await call(edit, { id, name: 'self', upstreamId: 'new-api' }, 400)
  await call(remove, { id: defaultApi, confirm: true }, 409)
  await call(move, { id: defaultPlan, accountId, confirm: true }, 404)
  await call(toggle, { id, enabled: false }, 400)
  for (const invalid of [
    { maxConcurrency: 1.2 },
    { models: ['a', 'a'] },
    { models: ['*'] },
    { channelIds: [] },
    { channelIds: [id, id] },
    { channelIds: [defaultPlan] },
  ])
    await call(issue, { name: 'no', ...invalid }, 400)
  await call(issue, { name: 'no', scope: 'chatgpt', confirm: true, channelIds: [id] }, 400)
  const other = client(app.base)
  await other.call('/api/register', {
    email: 'guest@example.org',
    password: 'test-guest',
    invite: (await member.state()).invite,
  })
  await other.call(edit, { id, name: 'other' }, 404)
  await other.call(move, { id: defaultApi, accountId, confirm: true }, 404)
  await other.call(issue, { name: 'other', channelIds: [id] }, 400)
  expect((await other.state()).channels).toHaveLength(2)
  const permissions = {
    id: key.id,
    channelIds: [id],
    models: [model],
    maxConcurrency: 1,
    confirm: true,
  }
  await other.call(grant, permissions, 404)
  await call(grant, { ...permissions, confirm: false }, 400)
  await call(grant, permissions)
  await call(toggle, { id, enabled: false, confirm: true })
  await call(issue, { name: 'not active', channelIds: [id] }, 409)
  await call(move, { id, accountId, confirm: true }, 409)
  await call(grant, permissions)
  expect(await models(key.value)).toEqual([])
  expect((await invoke(key.value)).status).toBe(503)
  await call('/api/keys/disable', { id: key.id })
  await call(remove, { id, confirm: true }, 409)
  await call(grant, { ...permissions, channelIds: [defaultApi] })
  await call(remove, { id, confirm: true })
  expect(await record(id)).toBeUndefined()
})

it('模型权限在目录、Responses、Compact、智商测试和定时任务中一致，历史保留当时的渠道和出口', async () => {
  const { key, call, accountId, state } = member
  const id = await channel('开发组', { models: [model] })
  await call(edit, { id, name: '开发组', maxConcurrency: 3 })
  await call(edit, { id, name: '开发组' })
  expect(await record(id)).toMatchObject({
    models: [model],
    maxConcurrency: 3,
    order: 'round_robin',
  })
  const original = await (await invoke(key.value)).json()
  await call(move, { id, accountId, confirm: true })
  await call(remove, { id, confirm: true }, 409)
  const restricted = await keyFor([id])
  expect(await models(key.value)).toEqual([])
  expect(await models(restricted.value)).toEqual([model])
  const checkpoint = app.calls.length
  expect((await invoke(key.value)).status).toBe(503)
  expect(
    (await invoke(restricted.value, undefined, { previous_response_id: original.id })).status,
  ).toBe(409)
  for (const path of ['/v1/responses', '/v1/responses/compact'])
    expect((await invoke(restricted.value, undefined, { model: 'other-model' }, path)).status).toBe(
      403,
    )
  await call('/api/tests/start', benchmark(restricted.id, 'other-model'), 409)
  await call('/api/tests/run', benchmark(restricted.id, 'other-model'), 409)
  expect(app.calls).toHaveLength(checkpoint)
  await call('/api/tests/run', benchmark(restricted.id))
  await call('/api/tests/start', benchmark(restricted.id))
  const before = app.calls.length
  await call(grant, {
    id: restricted.id,
    channelIds: [id],
    models: ['other-model'],
    maxConcurrency: 2,
    confirm: true,
  })
  expect(await models(restricted.value)).toEqual([])
  expect((await invoke(restricted.value)).status).toBe(403)
  const db = new DatabaseSync(join(app.dir, 'workspace.db'))
  try {
    db.exec('UPDATE jobs SET next=1')
  } finally {
    db.close()
  }
  await app.tick()
  expect(app.calls).toHaveLength(before)
  expect((await state()).schedule?.error).toBeTruthy()
  await call(edit, { id, name: '已改名', models: ['other-model'], order: 'round_robin' })
  expect(await models(restricted.value)).toEqual(['other-model'])
  expect((await invoke(restricted.value, undefined, { model: 'other-model' })).status).toBe(200)
  const current = await state()
  expect(current.history[0]).toMatchObject({
    channelId: id,
    channelName: '已改名',
    lineId: member.lineId,
  })
  expect(current.history[1]).toMatchObject({
    task: '糖果测试',
    channelId: id,
    channelName: '开发组',
  })
  expect(current.history[2]).toMatchObject({ channelId: defaultApi })
  expect(await record(id)).toMatchObject({ requests: 2, tokens: 34 })
  await app.restart()
  expect((await state()).keys.find((k) => k.id === restricted.id)).toMatchObject({
    channelIds: [id],
    maxConcurrency: 2,
    models: ['other-model'],
  })
  expect(await models(restricted.value)).toEqual(['other-model'])
})

it('先按优先级与权重分配新会话，重复会话不推进游标，变更优先级仍沿用原账号', async () => {
  const id = await channel('加权', { weight: 2 })
  await add('one', id)
  await add('two', id)
  const { value } = await keyFor([defaultApi, id])
  const selected = async (session: string) => {
    const res = await invoke(value, session)
    expect(res.status).toBe(200)
    await res.text()
    return [res.headers.get('x-routerapi-channel'), app.calls.at(-1)?.identity]
  }
  expect(await selected('A')).toEqual([id, 'fixture-one'])
  expect(await selected('A')).toEqual([id, 'fixture-one'])
  expect(await selected('B')).toEqual([defaultApi, 'fixture-main'])
  expect(await selected('C')).toEqual([id, 'fixture-two'])
  expect(await selected('D')).toEqual([id, 'fixture-one'])
  expect(await selected('E')).toEqual([defaultApi, 'fixture-main'])
  expect(await selected('F')).toEqual([id, 'fixture-two'])
  await member.call(edit, { id, name: '加权', priority: 0, order: 'round_robin' })
  expect(await selected('G')).toEqual([defaultApi, 'fixture-main'])
  expect(await selected('C')).toEqual([id, 'fixture-two'])
  const prev = await (await invoke(value, 'C')).json()
  expect(
    (await invoke(member.key.value, undefined, { previous_response_id: prev.id })).status,
  ).toBe(409)
  expect((await invoke(value, undefined, { previous_response_id: prev.id })).status).toBe(200)
  expect(app.calls.at(-1)?.identity).toBe('fixture-two')
  await member.call(toggle, { id, enabled: false, confirm: true })
  expect(await selected('C')).toEqual([defaultApi, 'fixture-main'])
})

it('不同兼容上游返回相同响应 ID 时拒绝歧义续写，单一授权的密钥只使用自己的绑定', async () => {
  const id = await channel('兼容', { upstreamId: 'new-api' })
  await add('external', id)
  const second = await keyFor([id])
  const both = await keyFor([defaultApi, id])
  for (const value of [member.key.value, second.value])
    expect((await (await invoke(value, undefined, { input: 'same-response-id' })).json()).id).toBe(
      'resp_collision',
    )
  await app.restart()
  const a = app.calls.length
  const b = app.secondaryCalls.length
  const follow = { previous_response_id: 'resp_collision' }
  expect((await invoke(both.value, undefined, follow)).status).toBe(409)
  expect(app.calls).toHaveLength(a)
  expect(app.secondaryCalls).toHaveLength(b)
  expect((await invoke(member.key.value, undefined, follow)).status).toBe(200)
  expect((await invoke(second.value, undefined, follow)).status).toBe(200)
  expect(app.calls).toHaveLength(a + 1)
  expect(app.secondaryCalls).toHaveLength(b + 1)
})

it('并发限制覆盖整个流，粘性会话超限不换路，新会话可选低优先级渠道，停用后释放占用', async () => {
  const id = await channel('有限', { priority: 200, maxConcurrency: 1 })
  await add('slow', id)
  const limited = await keyFor([defaultApi, id], { maxConcurrency: 1 })
  const other = await keyFor([defaultApi, id])
  const request = await invoke(limited.value, 'shared', { stream: true, input: 'stall' })
  expect(request.status).toBe(200)
  expect(request.headers.get('x-routerapi-channel')).toBe(id)
  expect((await record(id))?.inFlight).toBe(1)
  await member.call('/api/admin/alert-rule', {
    confirm: true,
    rule: { ...defaultAlertRule('concurrency'), holdMinutes: 0 },
  })
  await app.tick()
  const pressure = await member.call('/api/admin/alerts', { kind: 'concurrency' })
  expect(pressure.items).toMatchObject([{ state: 'pending', value: 100, samples: 1, baseline: 1 }])
  expect(JSON.stringify(pressure)).not.toContain('有限')
  expect(JSON.stringify(pressure)).not.toContain((await member.state()).user.id)
  const before = app.calls.length
  expect((await invoke(limited.value, 'new')).status).toBe(429)
  await member.call('/api/tests/run', benchmark(limited.id), 429)
  expect((await invoke(other.value, 'shared')).status).toBe(429)
  expect(app.calls).toHaveLength(before)
  expect((await invoke(other.value, 'different')).headers.get('x-routerapi-channel')).toBe(
    defaultApi,
  )
  await member.call(toggle, { id, enabled: false, confirm: true })
  await request.text().catch(() => {})
  await vi.waitFor(async () => expect((await record(id))?.inFlight).toBe(0))
  expect((await member.state()).history.some((h) => h.channelId === id && h.status === 499)).toBe(
    true,
  )
  await app.tick()
  expect(
    (await member.call('/api/admin/alerts', { kind: 'concurrency', state: 'resolved' })).total,
  ).toBe(1)
  expect((await invoke(limited.value, 'retry')).status).toBe(200)
  expect(app.calls.at(-1)?.identity).toBe('fixture-main')
})

it('暂停普通账号只停止新调度，已经开始的流仍能正常完成并计量', async () => {
  const { key, accountId, call, state } = member
  const held = app.hold('/v1/responses')
  const stream = await invoke(key.value, 'paused', { stream: true })
  try {
    expect(held.waiting.size).toBe(1)
    expect(await call('/api/admin/traffic', {})).toEqual({ inFlight: 1 })
    await call('/api/accounts/pause', { id: accountId })
    expect(await models(key.value)).toEqual([])
    expect((await invoke(key.value, 'paused')).status).toBe(503)
    expect((await record(defaultApi))?.inFlight).toBe(1)
  } finally {
    held.release()
  }
  expect(await stream.text()).toContain('response.completed')
  expect((await state()).history[0]).toMatchObject({ status: 200, input: 12, output: 5 })
  expect((await record(defaultApi))?.inFlight).toBe(0)
  expect(await call('/api/admin/traffic', {})).toEqual({ inFlight: 0 })
})

it('删除普通账号立即断开它的全部流，释放并发且不会重放或中断同渠道的其他账号', async () => {
  const { call, accountId, state } = member
  await add('another', defaultApi)
  const key = await keyFor([defaultApi], { maxConcurrency: 3 })
  const held = app.hold('/v1/responses')
  const before = app.calls.length
  const first = await invoke(key.value, 'removed', { stream: true })
  const second = await invoke(key.value, 'removed', { stream: true })
  const other = await invoke(key.value, 'kept', { stream: true })
  try {
    expect(held.waiting.size).toBe(3)
    expect((await invoke(key.value, 'full')).status).toBe(429)
    await call('/api/accounts/delete', { id: accountId })
    await vi.waitFor(async () => {
      expect(held.waiting.size).toBe(1)
      expect((await record(defaultApi))?.inFlight).toBe(1)
    })
    expect(app.calls).toHaveLength(before + 3)
    expect(
      (await state()).history.filter((h) => h.status === 499).map((h) => h.accountName),
    ).toEqual(['main', 'main'])
  } finally {
    held.release()
  }
  for (const stream of [first, second]) {
    const events = await stream.text()
    expect(events).toContain('"code":"cancelled"')
    expect(events).not.toContain('response.completed')
  }
  expect(await other.text()).toContain('response.completed')
  expect((await invoke(key.value, 'removed')).status).toBe(200)
  expect(app.calls.at(-1)?.identity).toBe('fixture-another')
})

it('删除普通账号取消尚未输出的网关、智商测试和质检，不会自动重试或保存测试结果', async () => {
  const { call, key, accountId, state } = member
  const held = app.hold('/v1/responses')
  const before = app.calls.length
  const pending = Promise.allSettled([
    invoke(key.value, 'before-output').then((res) => ({
      status: res.status,
      retry: res.headers.get('x-should-retry'),
    })),
    call('/api/tests/run', benchmark(key.id), 409),
    call('/api/accounts/check', { id: accountId, confirm: true }, 409),
  ])
  try {
    await vi.waitFor(() => expect(held.waiting.size).toBe(3))
    await call('/api/accounts/delete', { id: accountId })
    await vi.waitFor(() => expect(held.waiting.size).toBe(0))
  } finally {
    held.release()
  }
  const [response, test, check] = await pending
  expect(response).toMatchObject({ status: 'fulfilled', value: { status: 409, retry: 'false' } })
  expect(test.status).toBe('fulfilled')
  expect(check.status).toBe('fulfilled')
  const snapshot = await state()
  expect(snapshot.results).toHaveLength(0)
  expect(snapshot.history.filter((h) => h.status === 499)).toHaveLength(3)
  expect(app.calls.slice(before).filter((c) => c.url === '/v1/responses')).toHaveLength(3)
})

it('删除普通账号取消目录刷新和重新授权的请求，先前签发的重授权票据不能恢复账号', async () => {
  const { call, accountId, lineId, state } = member
  const discover = { lineId, token: 'fixture-renew', replace: accountId }
  const { ticket } = await call('/api/accounts/discover', discover)
  const known = await call('/api/accounts/discover', { lineId, token: 'fixture-main' })
  const held = app.hold('/v1/models')
  const pending = Promise.allSettled([
    call('/api/accounts/catalog', {}),
    call('/api/accounts/discover', discover, 409),
  ])
  try {
    await vi.waitFor(() => expect(held.waiting.size).toBe(2))
    await call('/api/accounts/delete', { id: accountId })
    await vi.waitFor(() => expect(held.waiting.size).toBe(0))
  } finally {
    held.release()
  }
  const [catalog, renew] = await pending
  expect(catalog).toMatchObject({ status: 'fulfilled', value: { failed: 1 } })
  expect(renew.status).toBe('fulfilled')
  const start = app.calls.length
  await call(
    '/api/accounts/create',
    { ticket, name: 'renew', model, replace: accountId, confirm: true },
    409,
  )
  await call(
    '/api/accounts/create',
    { ticket: known.ticket, name: 'old', model, confirm: true },
    409,
  )
  expect(app.calls).toHaveLength(start)
  expect((await state()).accounts).toHaveLength(0)
})

it('最少并发优先安排空闲账号，旧会话不迁移，密钥缩权立刻取消原调用', async () => {
  const id = await channel('并发', { order: 'least_concurrent' })
  await add('busy', id)
  await add('idle', id)
  const { value, id: keyId } = await keyFor([id])
  const request = await invoke(value, 'existing', { stream: true, input: 'stall' })
  expect(app.calls.at(-1)?.identity).toBe('fixture-busy')
  for (const session of ['fresh', 'fresh2', 'fresh3', 'existing']) {
    expect((await invoke(value, session)).status).toBe(200)
    expect(app.calls.at(-1)?.identity).toBe(
      session === 'existing' ? 'fixture-busy' : 'fixture-idle',
    )
  }
  await member.call(grant, {
    id: keyId,
    channelIds: [defaultApi],
    models: [],
    maxConcurrency: 0,
    confirm: true,
  })
  await request.text().catch(() => {})
  await vi.waitFor(async () => expect((await record(id))?.inFlight).toBe(0))
  expect((await invoke(value, 'existing')).status).toBe(200)
  expect(app.calls.at(-1)?.identity).toBe('fixture-main')
})

it('仅在选中渠道内按异常策略切换，明确拒绝后不跨上游重放', async () => {
  const id = await channel('同上游', { priority: 200, order: 'priority' })
  await add('first', id)
  await add('next', id)
  const { value } = await keyFor([defaultApi, id])
  app.failures.set('fixture-first', 401)
  const before = app.calls.length
  expect((await invoke(value)).status).toBe(200)
  expect(app.calls.slice(before).map((c) => c.identity)).toEqual(['fixture-first', 'fixture-next'])
  app.failures.set('fixture-next', 429)
  expect((await invoke(value)).status).toBe(429)
  expect(app.calls).toHaveLength(before + 3)
  expect((await invoke(value)).status).toBe(200)
  expect(app.calls.at(-1)?.identity).toBe('fixture-main')
  await add('no-retry', id)
  await add('standby', id)
  await member.call(edit, {
    id,
    name: '同上游',
    priority: 200,
    order: 'priority',
    policy: 'account_pause',
  })
  app.failures.set('fixture-no-retry', 503)
  const start = app.calls.length
  expect((await invoke(value)).status).toBe(503)
  expect(app.calls.slice(start).map((c) => c.identity)).toEqual(['fixture-no-retry'])
})

it('首次注册的内置普通渠道也按会话轮询，同一缓存键的并发首轮复用账号', async () => {
  await add('extra', defaultApi)
  expect(await record(defaultApi)).toMatchObject({ order: 'round_robin' })
  const before = app.calls.length
  const first = await Promise.all(
    Array.from({ length: 3 }, () =>
      invoke(member.key.value, undefined, { prompt_cache_key: 'same-cache' }),
    ),
  )
  expect(first.map((r) => r.status)).toEqual([200, 200, 200])
  expect(app.calls.slice(before).map((c) => c.identity)).toEqual(Array(3).fill('fixture-main'))
  expect(await member.call('/api/admin/cache', {})).toMatchObject({
    active: 1,
    totals: { tracked: 3, created: 1, reused: 2, opportunities: 2 },
  })
  expect((await invoke(member.key.value, 'next')).status).toBe(200)
  expect(app.calls.at(-1)?.identity).toBe('fixture-extra')
})

it('旧数据库升级保留两类密钥、绑定和历史，重复重启不会自动授权新渠道', async () => {
  const original = await (await invoke(member.key.value)).json()
  const planKey = await member.call(issue, { name: '套餐', scope: 'chatgpt', confirm: true })
  const sqlite = new DatabaseSync(join(app.dir, 'workspace.db'))
  try {
    sqlite.exec(`DROP INDEX usage_channels;
      ALTER TABLE usage DROP COLUMN channelId;
      ALTER TABLE usage DROP COLUMN channelName;
      ALTER TABLE accounts DROP COLUMN channelId;
      ALTER TABLE chatgpt_pool DROP COLUMN channelId;
      ALTER TABLE keys DROP COLUMN channelIds;
      ALTER TABLE keys DROP COLUMN models;
      ALTER TABLE keys DROP COLUMN maxConcurrency;
      DROP TABLE channels;
      CREATE TABLE old_bindings(owner TEXT NOT NULL,response TEXT NOT NULL,accountId TEXT NOT NULL,time INTEGER NOT NULL,PRIMARY KEY(owner,response));
      INSERT INTO old_bindings SELECT owner,response,accountId,time FROM bindings;
      DROP TABLE bindings;
      ALTER TABLE old_bindings RENAME TO bindings;`)
  } finally {
    sqlite.close()
  }
  await app.restart()
  const id = await channel('新增')
  await add('extra', id)
  await app.restart()
  const state = await member.state()
  expect(state.channels).toHaveLength(3)
  expect(state.accounts.find((a) => a.id === member.accountId)?.channelId).toBe(defaultApi)
  expect(state.keys.find((k) => k.id === member.key.id)).toMatchObject({
    scope: 'api',
    channelIds: [defaultApi],
    models: [],
    maxConcurrency: 0,
  })
  expect(state.keys.find((k) => k.id === planKey.id)).toMatchObject({
    scope: 'chatgpt',
    channelIds: [defaultPlan],
  })
  expect(state.history.at(-1)).toMatchObject({ channelId: null, channelName: null })
  expect(await record(defaultApi)).toMatchObject({ requests: 0, tokens: 0, order: 'inherit' })
  expect(
    (await invoke(member.key.value, undefined, { previous_response_id: original.id })).status,
  ).toBe(200)
  expect(app.calls.at(-1)?.identity).toBe('fixture-main')
})

it('缓存分析区分暂停、按请求轮询与跨渠道授权变化，统计不改变会话选择', async () => {
  const { key, call, accountId } = member
  const next = await add('second', defaultApi)
  const other = await channel('临时渠道', { priority: 200, order: 'inherit' })
  await add('a', other)
  await add('b', other)
  const stable = 'private-scheduling-id'
  expect((await invoke(key.value, stable)).status).toBe(200)
  await call('/api/accounts/pause', { id: accountId })
  expect((await invoke(key.value, stable)).status).toBe(200)
  expect(app.calls.at(-1)?.identity).toBe('fixture-second')
  await call(grant, {
    id: key.id,
    channelIds: [other],
    models: [],
    maxConcurrency: 0,
    confirm: true,
  })
  expect((await invoke(key.value, stable)).status).toBe(200)
  expect((await invoke(key.value, stable)).status).toBe(200)
  expect(app.calls.slice(-2).map((r) => r.identity)).toEqual(['fixture-a', 'fixture-b'])
  const data = await call('/api/admin/cache', { scope: 'api' })
  expect(data).toMatchObject({
    active: 1,
    totals: {
      requests: 4,
      created: 1,
      reused: 0,
      opportunities: 2,
      accountChanges: 3,
      channelChanges: 1,
    },
  })
  expect(data.reasons).toEqual([
    { reason: 'paused', count: 1 },
    { reason: 'permission', count: 1 },
    { reason: 'rotation', count: 1 },
  ])
  for (const field of [stable, other, accountId, next, key.id, key.value])
    expect(JSON.stringify(data)).not.toContain(field)
}, 15000)

it('旧实例升级保留既有缓存用量，旧记录不补造调度和切换事件', async () => {
  const { key, call } = member
  expect((await invoke(key.value)).status).toBe(200)
  const sqlite = new DatabaseSync(join(app.dir, 'workspace.db'))
  try {
    sqlite.exec(`
      ALTER TABLE gateway_requests DROP COLUMN sessionEvent;
      ALTER TABLE gateway_requests DROP COLUMN accountChanges;
      ALTER TABLE gateway_requests DROP COLUMN channelChanges;
      ALTER TABLE gateway_attempts DROP COLUMN switchReason;
      DROP TABLE alert_deliveries;
      DROP TABLE alert_subscriptions;
      DROP TABLE admin_alerts;
      DROP TABLE alert_rules;`)
  } finally {
    sqlite.close()
  }
  for (let i = 0; i < 2; i++) {
    await app.restart()
    expect(await call('/api/admin/cache', {})).toMatchObject({
      totals: {
        requests: 1,
        tracked: 0,
        reported: 1,
        cacheInput: 12,
        cached: 3,
        created: 0,
        expired: 0,
        accountChanges: 0,
      },
      reasons: [],
    })
    expect((await call('/api/admin/alerts', {})).rules).toHaveLength(7)
  }
  expect((await invoke(key.value, 'after-upgrade')).status).toBe(200)
  expect((await call('/api/admin/cache', {})).totals).toMatchObject({
    requests: 2,
    tracked: 1,
    created: 1,
    reported: 2,
  })
}, 20000)

it('显式续接其他账号的前序响应只更新统计起点，下次自动复用不记为换号', async () => {
  await add('spare', defaultApi)
  const { value } = member.key
  await (await invoke(value, 'first')).json()
  const other = await (await invoke(value, 'second')).json()
  await (await invoke(value, 'first', { previous_response_id: other.id })).json()
  await (await invoke(value, 'first')).json()
  expect(app.calls.slice(-4).map((c) => c.identity)).toEqual([
    'fixture-main',
    'fixture-spare',
    'fixture-spare',
    'fixture-spare',
  ])
  expect(await member.call('/api/admin/cache', {})).toMatchObject({
    active: 2,
    totals: { requests: 4, tracked: 3, created: 2, reused: 1, opportunities: 1, accountChanges: 0 },
    reasons: [],
  })
}, 15000)

it('换号时记录当时的线路及模型原因，后续恢复不改变历史，诊断可按原因查看', async () => {
  const { call, key, line, accountId } = member
  const probe = await call('/api/lines/check', line)
  const { id: lineId } = await call('/api/lines/create', {
    ticket: probe.ticket,
    name: 'backup',
    note: '',
  })
  const { ticket } = await call('/api/accounts/discover', { token: 'fixture-alt', lineId })
  const { id: second } = await call('/api/accounts/create', {
    ticket,
    name: 'alt',
    model,
    confirm: true,
  })
  const send = async () => expect((await invoke(key.value, 'local-session')).status).toBe(200)
  const db = new DatabaseSync(join(app.dir, 'workspace.db'))
  try {
    await send()
    db.prepare('UPDATE lines SET healthy=0 WHERE id=?').run(member.lineId)
    await send()
    db.prepare('UPDATE lines SET healthy=1 WHERE id=?').run(member.lineId)
    db.prepare('UPDATE accounts SET models=? WHERE id=?').run('[]', second)
    await send()
    db.prepare('UPDATE accounts SET models=? WHERE id=?').run(JSON.stringify([model]), second)
    expect((await call('/api/admin/cache', {})).reasons).toEqual([
      { reason: 'model', count: 1 },
      { reason: 'outlet', count: 1 },
    ])
    for (const [reason, account] of [
      ['model', accountId],
      ['outlet', second],
    ]) {
      const rows = await call('/api/admin/diagnostics', {
        view: 'inference',
        source: 'gateway',
        switchReason: reason,
      })
      expect(rows.total).toBe(1)
      const detail = await call('/api/admin/diagnostic', { requestId: rows.items[0].id })
      expect(detail.attempts).toMatchObject([
        { accountPrefix: account.slice(0, 8), switchReason: reason },
      ])
    }
  } finally {
    db.close()
  }
}, 15000)
