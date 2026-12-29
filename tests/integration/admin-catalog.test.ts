import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { id, Store } from '../../server/store'
import { adminModelsSchema, adminUpstreamsSchema } from '../../src/lib/workspace'
import { guideAccounts } from '../../src/lib/key-permissions'
import { client, provision } from './client'
import { fixture } from './fixture'

let app: Awaited<ReturnType<typeof fixture>>
let owner: Awaited<ReturnType<typeof provision>>
const upstream = { name: '项目网关', url: 'https://new-api.test/gateway/v1', protocol: 'responses' }
const save = '/api/admin/save-upstream'
const model = '/api/admin/save-model'
const confirm = { confirm: true }
const entry = {
  name: 'writer',
  target: 'test-model',
  upstreamId: 'default',
  enabled: true,
  ...confirm,
}
async function sources() {
  return adminUpstreamsSchema.parse(await owner.call('/api/admin/upstreams', {})).items
}
async function models() {
  return adminModelsSchema.parse(await owner.call('/api/admin/models', {}))
}
async function gatewayModels(token: string) {
  const response = await fetch(app.base + '/v1/models', {
    headers: { Authorization: 'Bearer ' + token },
  })
  expect(response.status).toBe(200)
  const data: { data: { id: string }[] } = await response.json()
  return data.data.map((row) => row.id)
}
function run(token: string, body: object, path = '/v1/responses') {
  return fetch(app.base + path, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ input: 'hello', model: 'writer', ...body }),
  })
}
beforeEach(async () => {
  app = await fixture(0, { secondUpstream: true })
  owner = await provision(app)
}, 30000)
afterEach(async () => {
  await app?.close()
})

it('上游热更新经本人线路检测，不向未授权目标发送凭据，保留引用和重启约束', async () => {
  const { call, lineId, state } = owner
  expect((await sources()).map((row) => row.origin)).toEqual(['server', 'server', 'plan'])
  const start = app.targets.length
  for (const url of [
    'http://new-api.test',
    'https://host@new-api.test/v1',
    'https://new-api.test/v1?token=bad',
    'https://localhost',
    'https://127.0.0.1',
    'https://[::1]/',
    'https://new-api.test/v1/models',
  ]) {
    await call(save, { ...upstream, url }, 400)
  }
  await call(save, { ...upstream, name: 'new   api' }, 409)
  await call(save, { ...upstream, token: 'placeholder' }, 400)
  const { id: sourceId } = await call(save, upstream)
  expect(app.targets).toHaveLength(start)
  expect((await state()).upstreams).toContainEqual({
    id: sourceId,
    name: upstream.name,
    protocol: 'responses',
    host: 'new-api.test',
    enabled: true,
  })
  expect(JSON.stringify(await state())).not.toContain('/gateway/v1')
  const check = { id: sourceId, version: 1, lineId, ...confirm }
  await call('/api/admin/check-upstream', { ...check, lineId: id() }, 404)
  await call('/api/admin/check-upstream', { ...check, url: upstream.url }, 400)
  expect(await call('/api/admin/check-upstream', check)).toMatchObject({ status: 401, count: null })
  expect(app.secondaryCalls.at(-1)).toEqual({ identity: '', url: '/gateway/v1/models' })
  const channel = { scope: 'api', name: '专属', upstreamId: sourceId }
  await call('/api/channels/create', { ...channel, protocol: 'chat_completions' }, 400)
  const { id: channelId } = await call('/api/channels/create', channel)
  const modify = { ...upstream, id: sourceId, enabled: true, version: 1, ...confirm }
  await call(save, { ...modify, url: 'https://new-api.test/other' }, 409)
  await call(save, { ...modify, protocol: 'chat_completions' }, 409)
  await call('/api/admin/delete-upstream', { id: sourceId, version: 1, ...confirm }, 409)
  const discover = { channelId, lineId, token: 'fixture-managed' }
  const { ticket } = await call('/api/accounts/discover', discover)
  await call(save, { ...modify, enabled: false })
  await call(save, modify, 409)
  await call('/api/accounts/discover', discover, 409)
  await call('/api/keys/create', { name: '暂停中', channelIds: [channelId] }, 409)
  await app.restart()
  expect((await state()).channels.find((c) => c.id === channelId)?.enabled).toBe(false)
  await call(save, { ...modify, version: 2 })
  await call(
    '/api/accounts/create',
    { ticket, name: '旧票据', model: 'test-model', ...confirm },
    409,
  )
  const next = await call('/api/accounts/discover', discover)
  await call('/api/accounts/create', {
    ticket: next.ticket,
    name: '新账号',
    model: 'test-model',
    ...confirm,
  })
  const key = await call('/api/keys/create', { name: '客户端', channelIds: [channelId] })
  await call(model, { ...entry, upstreamId: sourceId, target: 'new-model' })
  await app.restart()
  expect(await gatewayModels(key.value)).toContain('writer')
  expect((await run(key.value, {})).status).toBe(200)
  expect(app.requestedModels.at(-1)).toBe('new-model')
  const stream = await run(key.value, { stream: true, input: 'stall' })
  await call(save, { ...modify, enabled: false, version: 3 })
  expect(await stream.text()).toContain('cancelled')
  const n = app.targets.length
  expect(await gatewayModels(key.value)).toEqual([])
  expect((await run(key.value, {})).status).toBe(503)
  expect(app.targets.length).toBe(n)
  expect(
    (await state()).history.some((row) => row.channelId === channelId && row.status === 499),
  ).toBe(true)
  expect(
    () =>
      new Store({
        ...app.config,
        upstreams: [
          ...(app.config.upstreams ?? []),
          { id: sourceId, name: '冲突', url: 'https://new-api.test/v1' },
        ],
      }),
  ).toThrow('冲突')
}, 30000)

it('映射贯穿接入指南、白名单、Responses、SSE、Compact 和实际用量，热改不会沿用错误的前序响应', async () => {
  const { call, key, state } = owner
  const { id: ruleId } = await call(model, entry)
  const alias = await call('/api/keys/create', { name: '只允许别名', models: ['writer'] })
  expect(await gatewayModels(alias.value)).toEqual(['writer'])
  expect((await run(alias.value, { model: 'test-model' })).status).toBe(403)
  const ws = await state()
  expect(
    guideAccounts(
      ws,
      ws.keys.find((k) => k.id === alias.id),
    )[0].models,
  ).toEqual(['writer'])
  const res = await (await run(alias.value, {})).json()
  expect(res.model).toBe('writer')
  expect(app.requestedModels.at(-1)).toBe('test-model')
  expect((await state()).history[0]).toMatchObject({ model: 'writer', cost: 61 / 1000000 })
  const compact = await (await run(alias.value, {}, '/v1/responses/compact')).json()
  expect(compact).toMatchObject({ model: 'writer', object: 'response.compaction' })
  const stream = await (await run(alias.value, { stream: true })).text()
  expect(stream).toContain('response.completed')
  expect(stream).toContain('"model":"writer"')
  expect(stream).toContain('你好')
  expect(stream).not.toContain('test-model')
  const events = await (await run(alias.value, { stream: true, input: 'alias-events' })).text()
  expect(events).toContain(': heartbeat')
  expect(events).toContain('retry: 1000')
  expect(events).toContain('id: 14')
  expect(events).toContain('"response":{"model":"writer","metadata":{"model":"test-model"}}')
  const interrupted = await (await run(alias.value, { stream: true, input: 'cut' })).text()
  expect(interrupted).toContain('incomplete_stream')
  expect(interrupted).not.toContain('response.completed')
  const stalled = await run(alias.value, { stream: true, input: 'stall' })
  const edit = { id: ruleId, target: 'other-model', version: 1, enabled: true, ...confirm }
  await call(model, edit)
  expect(await stalled.text()).toContain('cancelled')
  const calls = app.calls.length
  expect((await run(alias.value, { previous_response_id: res.id })).status).toBe(409)
  expect(app.calls).toHaveLength(calls)
  await call(model, edit, 409)
  await app.restart()
  expect((await run(alias.value, {})).status).toBe(200)
  expect(app.requestedModels.at(-1)).toBe('other-model')
  expect((await state()).history[0]).toMatchObject({ model: 'writer', cost: null })
  await call('/api/channels/edit', { id: 'default-api', models: ['test-model'] })
  expect((await run(key.value, {})).status).toBe(403)
  await call('/api/channels/edit', { id: 'default-api', models: [] })
  const blocked = await call(model, {
    ...entry,
    name: 'other-model',
    target: 'other-model',
    enabled: false,
  })
  expect(await gatewayModels(key.value)).toEqual(['test-model'])
  expect((await run(key.value, { model: 'other-model' })).status).toBe(400)
  await call('/api/admin/delete-model', { id: blocked.id, version: 1, ...confirm })
  expect(await gatewayModels(key.value)).toContain('writer')
  await call(model, { ...edit, version: 2, enabled: false })
  expect(await gatewayModels(alias.value)).toEqual([])
  await call('/api/admin/delete-model', { id: ruleId, version: 2, ...confirm }, 409)
  await call('/api/admin/delete-model', { id: ruleId, version: 3, ...confirm })
  expect((await models()).rules).toEqual([])
}, 30000)

it('同名别名按上游隔离，Chat Completions 只收到原始 ID，原名停用不能经质检继续请求', async () => {
  const { call, lineId, accountId } = owner
  await call(model, entry)
  await call(model, entry, 409)
  await call(model, { ...entry, name: 'other-model' }, 409)
  await call(model, { ...entry, name: 'other', target: 'writer' }, 409)
  await call(model, { ...entry, name: 'test-model', target: 'other-model' }, 409)
  await call(model, { ...entry, name: 'bad name' }, 400)
  await call(model, { ...entry, upstreamId: 'chatgpt' }, 400)
  await call(model, { ...entry, upstreamId: 'new-api', target: 'new-model' })
  await call(model, { ...entry, name: 'unknown', target: 'not-in-directory' })
  expect(await gatewayModels(owner.key.value)).not.toContain('unknown')
  const { id: channelId } = await call('/api/channels/create', {
    scope: 'api',
    name: '对话',
    protocol: 'chat_completions',
    upstreamId: 'new-api',
    models: ['writer'],
  })
  const { ticket } = await call('/api/accounts/discover', {
    channelId,
    token: 'fixture-extra',
    lineId,
  })
  await call('/api/accounts/create', { ticket, model: 'new-model', name: '对话账号', ...confirm })
  const key = await call('/api/keys/create', { name: '对话密钥', channelIds: [channelId] })
  expect(await gatewayModels(key.value)).toEqual(['writer'])
  expect(await (await run(key.value, {})).json()).toMatchObject({ model: 'writer' })
  expect(await (await run(key.value, { stream: true })).text()).toContain('"model":"writer"')
  expect(app.requestedModels.slice(-2)).toEqual(['new-model', 'new-model'])
  expect((await run(owner.key.value, {})).status).toBe(200)
  expect(app.requestedModels.at(-1)).toBe('test-model')
  await call(model, { ...entry, name: 'test-model', enabled: false })
  const times = app.calls.length
  const history = (await owner.state()).history.length
  await call('/api/accounts/check', { id: accountId, ...confirm }, 409)
  expect(app.calls).toHaveLength(times)
  expect((await owner.state()).history).toHaveLength(history)
  expect(await gatewayModels(owner.key.value)).not.toContain('writer')
  expect(await gatewayModels(key.value)).toEqual(['writer'])
}, 25000)

it('智商测试保存对外模型，定时任务在执行时复查别名和真实目录', async () => {
  const { call, key, state } = owner
  const { id } = await call(model, entry)
  const job = {
    model: entry.name,
    keyId: key.id,
    task: '字符测试',
    strength: 'medium',
    variant: false,
    ...confirm,
  }
  await call('/api/tests/run', job)
  expect((await state()).results[0].model).toBe(entry.name)
  expect(app.requestedModels.at(-1)).toBe(entry.target)
  await call('/api/tests/start', job)
  async function runScheduled() {
    const db = new DatabaseSync(join(app.dir, 'workspace.db'))
    try {
      db.exec('UPDATE jobs SET next=0')
    } finally {
      db.close()
    }
    await app.tick()
  }
  const count = app.requestedModels.length
  await call(model, { id, version: 1, target: entry.target, enabled: false, ...confirm })
  await runScheduled()
  expect(app.requestedModels).toHaveLength(count)
  expect((await state()).schedule?.error).toContain('请检查密钥与上游模型是否可用')
  await call(model, { id, version: 2, target: 'other-model', enabled: true, ...confirm })
  await app.restart()
  await runScheduled()
  expect(app.requestedModels).toHaveLength(count + 1)
  expect(app.requestedModels.at(-1)).toBe('other-model')
  expect((await state()).results.map((row) => row.model)).toEqual([entry.name, entry.name])
}, 25000)

it('停用原名只中断该模型及其别名，删除不改变路由的规则不打断生成', async () => {
  const { call, key, state } = owner
  await call(model, entry)
  const original = { ...entry, name: 'test-model' }
  const rule = await call(model, original)
  const held = app.hold('/v1/responses')
  const before = app.requestedModels.length
  const alias = await run(key.value, { stream: true })
  const raw = await run(key.value, { stream: true, model: 'test-model' })
  const other = await run(key.value, { stream: true, model: 'other-model' })
  try {
    await vi.waitFor(() => expect(held.waiting.size).toBe(3))
    await call('/api/admin/delete-model', { id: rule.id, version: 1, ...confirm })
    expect((await state()).channels.find((c) => c.id === 'default-api')?.inFlight).toBe(3)
    await call(model, { ...original, enabled: false })
    await vi.waitFor(() => expect(held.waiting.size).toBe(1))
    expect((await state()).channels.find((c) => c.id === 'default-api')?.inFlight).toBe(1)
  } finally {
    held.release()
  }
  for (const response of [raw, alias]) {
    const bytes = await response.text()
    expect(bytes).toContain('"code":"cancelled"')
    expect(bytes).not.toContain('response.completed')
  }
  expect(await other.text()).toContain('response.completed')
  expect(app.requestedModels).toHaveLength(before + 3)
}, 25000)

it('未引用入口能更改地址和协议，检测不跟随重定向，删除上游会中断检测', async () => {
  const { call, lineId, state } = owner
  const path = '/api/admin/check-upstream'
  const source = { ...upstream, url: 'https://upstream.test/redirect' }
  const { id } = await call(save, source)
  const check = { id, version: 1, lineId, ...confirm }
  const begin = app.calls.length
  expect(await call(path, check)).toMatchObject({ status: 302, count: null })
  expect(app.calls.slice(begin)).toEqual([{ identity: '', url: '/redirect/models' }])
  const next = {
    ...source,
    id,
    version: 1,
    ...confirm,
    url: 'https://upstream.test/public',
    protocol: 'chat_completions',
    enabled: true,
  }
  await call(save, next)
  await call(path, check, 409)
  expect(await call(path, { ...check, version: 2 })).toMatchObject({ status: 200, count: 1 })
  const { id: channelId } = await call('/api/channels/create', {
    scope: 'api',
    name: '继承协议',
    upstreamId: id,
  })
  expect((await state()).channels.find((c) => c.id === channelId)?.protocol).toBe(
    'chat_completions',
  )
  await call('/api/channels/delete', { id: channelId, ...confirm })
  const held = app.hold('/public/models')
  try {
    const checking = call(path, { ...check, version: 2 }, 409)
    await vi.waitFor(() => expect(held.waiting.size).toBe(1))
    await call('/api/admin/delete-upstream', { id, version: 2, ...confirm })
    await vi.waitFor(() => expect(held.waiting.size).toBe(0))
    await checking
  } finally {
    held.release()
  }
  expect((await sources()).some((s) => s.id === id)).toBe(false)
}, 25000)

it('上游与模型权限分开校验，个人模型目录隔离，审计不写入密钥或地址路径', async () => {
  const { call, state, lineId } = owner
  const guest = client(app.base)
  const login = { email: 'catalog@example.org', password: id() }
  await guest.call('/api/register', { ...login, invite: (await state()).invite })
  const userId = (await guest.state()).user.id
  const grant = {
    userId,
    version: 0,
    expires: null,
    password: 'test-member',
    reason: '维护模型',
    permissions: ['models'],
  }
  for (const path of [
    'upstreams',
    'save-upstream',
    'delete-upstream',
    'check-upstream',
    'models',
    'save-model',
    'delete-model',
  ]) {
    await guest.call('/api/admin/' + path, {}, 403)
  }
  await call('/api/admin/save-administrator', grant)
  await guest.call('/api/login', login)
  const catalog = adminModelsSchema.parse(await guest.call('/api/admin/models', {}))
  expect(catalog.sources.every((row) => !row.ownModels.length)).toBe(true)
  expect((await models()).sources[0].ownModels).toContain('test-model')
  await guest.call(model, entry)
  await guest.call(save, upstream, 403)
  await guest.call('/api/admin/upstreams', {}, 403)
  await call('/api/admin/save-administrator', { ...grant, version: 1, permissions: ['upstreams'] })
  await guest.call('/api/login', login)
  await guest.call(model, entry, 403)
  await guest.call('/api/admin/models', {}, 403)
  const { id: sourceId } = await guest.call(save, upstream)
  await guest.call(
    '/api/admin/check-upstream',
    { id: sourceId, lineId, version: 1, ...confirm },
    404,
  )
  await guest.call('/api/admin/delete-upstream', { id: sourceId, version: 1, ...confirm })
  const audit = JSON.stringify(await call('/api/admin/audit', {}))
  expect(audit).toContain('save-model')
  expect(audit).toContain('delete-upstream')
  expect(audit).not.toMatch(/fixture-main|test-proxy|gateway\/v1/)
}, 25000)
