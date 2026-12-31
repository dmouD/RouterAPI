import { join } from 'node:path'
import OpenAI from 'openai'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { provision } from './client'
import { fixture } from './fixture'

let app: Awaited<ReturnType<typeof fixture>>
let member: Awaited<ReturnType<typeof provision>>
let channelId: string
const channel = {
  name: '聊天接口',
  scope: 'api',
  upstreamId: 'new-api',
  protocol: 'chat_completions',
  priority: 200,
}
const account = { name: '文本账号', confirm: true, model: 'test-model' }
const usage = {
  endpoint: '/v1/chat/completions',
  channelName: channel.name,
  input: 13,
  output: 7,
  cached: 5,
  cacheReported: true,
  cost: null,
}

beforeEach(async () => {
  app = await fixture(0, { secondUpstream: true })
  member = await provision(app)
  channelId = (await member.call('/api/channels/create', channel)).id
})
afterEach(async () => {
  await app.close()
})

async function discover(token = 'fixture-chat') {
  return member.call('/api/accounts/discover', { channelId, lineId: member.lineId, token })
}

async function setup() {
  const { ticket, models } = await discover()
  expect(models).toEqual(['test-model', 'new-model'])
  const { id } = await member.call('/api/accounts/create', { ...account, ticket, channelId })
  const key = await member.call('/api/keys/create', { name: '文本专用', channelIds: [channelId] })
  return { id, key }
}

function invoke(key: string, body: object = {}, path = '/v1/responses') {
  return fetch(app.base + path, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: account.model, input: '示例问题', ...body }),
  })
}

it('DeepSeek Harness 使用普通密钥时仍向 Chat Completions 上游传递输出上限', async () => {
  const { key } = await setup()
  // 模拟上游只在收到 max_tokens 为 256 时接受 ready- 开头的请求。
  const response = await fetch(app.base + '/v1/responses', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + key.value,
      'Content-Type': 'application/json',
      'User-Agent': 'deepseek-harness/0.4.0',
    },
    body: JSON.stringify({ model: account.model, input: 'ready-harness', max_output_tokens: 256 }),
  })
  expect(response.status).toBe(200)
  expect(response.headers.has('x-routerapi-ignored-fields')).toBe(false)
  expect(await response.json()).toMatchObject({ status: 'completed' })
  expect(app.plan.inputs).toHaveLength(0)
})

it('兼容渠道的账号拒绝、输出上限和内容过滤不参与服务健康评级，JSON 与流式结果一致', async () => {
  const { key } = await setup()
  const before = app.secondaryCalls.length
  for (const [input, reason] of [
    ['fixture-auth-envelope', 'upstream_auth'],
    ['fixture-length', 'output_limit'],
    ['fixture-filter', 'content_filter'],
  ] as const) {
    for (const stream of [true, false]) {
      const result = await invoke(key.value, { input, stream })
      await result.text()
      const row = await member.call('/api/admin/diagnostic', {
        requestId: result.headers.get('x-routerapi-request-id'),
      })
      expect(row).toMatchObject({ reason, attempts: [{ reason, health: false }] })
    }
  }
  expect(app.secondaryCalls).toHaveLength(before + 6)
  const data = await member.call('/api/admin/monitor', { upstreamId: 'new-api' })
  expect(data.totals.requests).toBe(0)
}, 15000)

it('Chat Completions 渠道走指定上游目录与质检，重启后支持 JSON、SSE 和手动测试并按实际用量计量', async () => {
  const { call, state } = member
  const start = app.targets.length
  const { id, key } = await setup()
  const initial = await state()
  expect(initial.channels.find((c) => c.id === channelId)).toMatchObject(channel)
  expect(initial.accounts.find((a) => a.id === id)?.samples).toMatchObject([
    { model: 'test-model', requestsLeft: 38, tokensLeft: 9500 },
  ])
  expect(initial.history[0]).toMatchObject({ ...usage, channelId, task: '模型质检', status: 200 })
  await call('/api/accounts/check', { id, confirm: true })
  expect(app.targets.slice(start)).toEqual(Array(4).fill('new-api.test'))
  expect(await call('/api/accounts/catalog', {})).toEqual({ failed: 0 })
  expect(app.secondaryCalls.map((entry) => entry.url)).toEqual([
    '/gateway/v1/models',
    '/gateway/v1/chat/completions',
    '/gateway/v1/models',
    '/gateway/v1/chat/completions',
    '/gateway/v1/models',
  ])
  await app.restart()
  const models = await fetch(app.base + '/v1/models', {
    headers: { Authorization: 'Bearer ' + key.value },
  })
  expect((await models.json()).data).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: 'test-model' }),
      expect.objectContaining({ id: 'new-model' }),
    ]),
  )
  const response = await invoke(key.value, { max_output_tokens: 128 })
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({
    object: 'response',
    status: 'completed',
    output: [{ type: 'message', content: [{ type: 'output_text', text: '兼容协议测试输出' }] }],
    usage: { input_tokens: 13, output_tokens: 7, input_tokens_details: { cached_tokens: 5 } },
  })
  expect((await state()).history[0]).toMatchObject({
    ...usage,
    channelId,
    status: 200,
    stream: false,
  })
  const stream = await invoke(key.value, { stream: true })
  expect(stream.status).toBe(200)
  const events = await stream.text()
  const diagnostic = await call('/api/admin/diagnostic', {
    requestId: stream.headers.get('x-routerapi-request-id'),
  })
  expect(diagnostic).toMatchObject({
    upstreamId: 'new-api',
    targetModel: 'test-model',
    reason: 'ok',
    stream: true,
    attempts: [{ status: 200, health: true, ttft: expect.any(Number), cached: 5 }],
  })
  expect(events).toContain('response.output_text.delta')
  expect(events).toContain('response.completed')
  expect(events).toContain('你好')
  expect(events).not.toMatch(/chat\.completion\.chunk|fixture-chat|provider-private-detail/)
  expect((await state()).history[0]).toMatchObject({
    ...usage,
    channelId,
    status: 200,
    stream: true,
  })

  const task = '字符测试'
  const result = await call('/api/tests/run', {
    keyId: key.id,
    model: account.model,
    task,
    strength: 'default',
    variant: false,
    confirm: true,
  })
  const saved = await state()
  expect(await call('/api/admin/diagnostics', { source: 'benchmark' })).toMatchObject({
    total: 1,
    items: [{ status: 200, reason: 'ok', scope: 'api', upstreamId: 'new-api', ttft: null }],
  })
  expect(saved.results.find((entry) => entry.id === result.id)).toMatchObject({
    content: '兼容协议测试输出',
  })
  expect(saved.history[0]).toMatchObject({ ...usage, channelId, task })
  expect(JSON.stringify(saved.history)).not.toMatch(/示例问题|兼容协议测试输出|ready-|fixture-chat/)
  expect(app.secondaryCalls.slice(5)).toEqual(
    Array(3).fill({ url: '/gateway/v1/chat/completions', identity: 'fixture-chat' }),
  )
  const original = await invoke(member.key.value)
  expect((await original.json()).status).toBe('completed')
  expect(app.calls.at(-1)).toEqual({ url: '/v1/responses', identity: 'fixture-main' })
})

it('标准 Responses SDK 可直接读取适配后的文本、增量和最终用量', async () => {
  const { key } = await setup()
  const sdk = new OpenAI({ baseURL: app.base + '/v1', apiKey: key.value, maxRetries: 0 })
  const input = { model: account.model, input: 'test' }
  const simple = await sdk.responses.create(input)
  expect(simple.output_text).toBe('兼容协议测试输出')
  const stream = sdk.responses.stream(input)
  const text: string[] = []
  for await (const event of stream)
    if (event.type === 'response.output_text.delta') text.push(event.delta)
  expect(text).toEqual(['你', '好'])
  const result = await stream.finalResponse()
  expect(result.output_text).toBe('你好')
  expect(result.usage?.input_tokens_details.cached_tokens).toBe(5)
})

it('兼容上游在工具调用的后续片段返回 null 时，SDK 仍只收到一次完整调用', async () => {
  const { key } = await setup()
  const sdk = new OpenAI({ baseURL: app.base + '/v1', apiKey: key.value })
  const before = app.secondaryCalls.length
  const stream = sdk.responses.stream({
    model: account.model,
    input: 'tool-null-delta',
    tools: [{ type: 'function', name: 'lookup', parameters: { type: 'object' }, strict: false }],
  })
  const calls = []
  for await (const event of stream)
    if (event.type === 'response.output_item.done') calls.push(event.item)
  const result = await stream.finalResponse()
  expect(result.status).toBe('completed')
  expect(calls).toMatchObject([
    { type: 'function_call', call_id: 'demo', name: 'lookup', arguments: '{"n":1}' },
  ])
  // SDK 会在最终响应上追加 parsed_arguments，核对原始事件的全部字段及数量。
  expect(result.output).toMatchObject(calls)
  expect(app.secondaryCalls).toHaveLength(before + 1)
  expect((await member.state()).history[0]).toMatchObject({ ...usage, channelId, status: 200 })
})

it('Chat Completions 在发出请求前拒绝 Compact、前序响应与多模态，流中断不重放', async () => {
  const { key } = await setup()
  const count = app.targets.length
  const image = { type: 'input_image', image_url: 'data:image/png;base64,AA==' }
  for (const response of [
    await invoke(key.value, {}, '/v1/responses/compact'),
    await invoke(key.value, { previous_response_id: 'resp_example' }),
    await invoke(key.value, { input: [{ role: 'user', content: [image] }] }),
  ]) {
    expect(response.status).toBe(400)
    expect(await response.text()).not.toMatch(/fixture-chat|data:image|示例问题/)
  }
  expect(app.targets).toHaveLength(count)
  const cut = await invoke(key.value, { stream: true, input: 'cut' })
  expect(cut.status).toBe(200)
  const events = await cut.text()
  expect(events).toContain('incomplete_stream')
  expect(events).not.toContain('response.completed')
  expect((await member.state()).history[0]).toMatchObject({ channelId, status: 502 })
  expect(app.targets.slice(count)).toEqual(['new-api.test'])
})

it('流式上游已返回用量但缺少 DONE，保留实际消耗与失败状态且不重放', async () => {
  const { key } = await setup()
  const start = app.targets.length
  const response = await invoke(key.value, { stream: true, input: 'cut-after-usage' })
  const events = await response.text()
  expect(events).toContain('incomplete_stream')
  expect(events).not.toContain('response.completed')
  expect((await member.state()).history[0]).toMatchObject({ ...usage, channelId, status: 502 })
  expect(app.targets.slice(start)).toEqual(['new-api.test'])
})

it('已收到用量但仍在等待 DONE 时删除普通账号，取消事件不丢失已报告的消耗', async () => {
  const { id, key } = await setup()
  const before = app.secondaryCalls.length
  const response = await invoke(key.value, { stream: true, input: 'stall-after-usage' })
  expect(response.status).toBe(200)
  await member.call('/api/accounts/delete', { id })
  const events = await response.text()
  expect(events).toContain('response.output_text.delta')
  expect(events).toContain('"code":"cancelled"')
  expect(events).not.toContain('response.completed')
  expect((await member.state()).history[0]).toMatchObject({ ...usage, channelId, status: 499 })
  expect(app.secondaryCalls).toHaveLength(before + 1)
})

it('渠道协议在授权票据中固定，禁止跨协议移动，质检失败不保存账号', async () => {
  const { call, state } = member
  const other = await call('/api/channels/create', {
    ...channel,
    name: '原协议',
    protocol: 'responses',
  })
  await call(
    '/api/channels/edit',
    { id: channelId, name: channel.name, protocol: 'responses' },
    400,
  )
  const bad = await discover('fixture-chat-bad')
  await call('/api/accounts/create', { ...account, ticket: bad.ticket, channelId }, 422)
  expect((await state()).accounts).toHaveLength(1)
  expect((await state()).history[0]).toMatchObject({ ...usage, channelId, status: 422 })
  const { ticket } = await discover()
  const before = app.targets.length
  const create = { ...account, channelId, ticket }
  await call('/api/accounts/create', { ...create, channelId: other.id }, 409)
  // 模拟签发授权票据后服务端配置变化，旧票据不能改用另一协议发送凭据。
  const db = new DatabaseSync(join(app.dir, 'workspace.db'))
  try {
    const change = db.prepare('UPDATE channels SET protocol=? WHERE id=?')
    change.run('responses', channelId)
    await call('/api/accounts/create', create, 409)
    change.run('chat_completions', channelId)
  } finally {
    db.close()
  }
  expect(app.targets).toHaveLength(before)
  const { id } = await call('/api/accounts/create', create)
  await call('/api/channels/move', { id: other.id, accountId: id, confirm: true }, 409)
  expect((await state()).accounts.find((a) => a.id === id)?.channelId).toBe(channelId)
})

it('同一密钥混用两种协议时先筛选可用协议，选定上游后的拒绝不会跨渠道重放', async () => {
  await setup()
  const { value } = await member.call('/api/keys/create', {
    name: '混合协议',
    channelIds: ['default-api', channelId],
  })
  const start = app.targets.length
  const chat = await invoke(value)
  expect(chat.headers.get('x-routerapi-channel')).toBe(channelId)
  expect((await chat.json()).status).toBe('completed')
  const compact = await invoke(value, {}, '/v1/responses/compact')
  expect((await compact.json()).object).toBe('response.compaction')
  const image = { type: 'input_image', image_url: 'data:image/png;base64,AA==' }
  const native = await invoke(value, { input: [{ role: 'user', content: [image] }] })
  expect(native.headers.get('x-routerapi-channel')).toBe('default-api')
  const previous = (await native.json()).id
  const follow = await invoke(value, { previous_response_id: previous })
  expect(follow.headers.get('x-routerapi-channel')).toBe('default-api')
  expect((await follow.json()).status).toBe('completed')
  app.failures.set('fixture-chat', 429)
  const rejected = await invoke(value)
  expect(rejected.status).toBe(429)
  expect(await rejected.text()).not.toMatch(/fixture-chat|provider-private-detail/)
  expect(app.targets.slice(start)).toEqual([
    'new-api.test',
    'upstream.test',
    'upstream.test',
    'upstream.test',
    'new-api.test',
  ])
})
