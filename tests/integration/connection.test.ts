import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { client } from './client'
import { fixture } from './fixture'
import { simulatedCallback } from './plan-fixture'

let app: Awaited<ReturnType<typeof fixture>>
let owner: ReturnType<typeof client>
let lineId: string
const user = { email: 'workspace@example.org', password: 'local-fixture' }
const path = '/api/chatgpt/connect/'

async function addLine(name: string, username = 'test-user') {
  const { ticket } = await owner.call('/api/lines/check', {
    host: '127.0.0.1',
    port: app.proxyPort,
    username,
    password: 'test-proxy',
  })
  const { id } = await owner.call('/api/lines/create', { name, ticket, note: '' })
  return String(id)
}
beforeEach(async () => {
  app = await fixture()
  owner = client(app.base)
  await owner.call('/api/register', user)
  lineId = await addLine('ISP-1')
})
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await app.close()
})
const profiles = async () => (await owner.call('/api/chatgpt/status', {})).profiles
const start = (profileId?: string) =>
  owner.call(path + 'lock', { lineId, exitIp: app.exit.ip, confirm: true, profileId })
const progress = (flow: string, status = 200) => owner.call(path + 'progress', { flow }, status)
const complete = (flow: string, status = 200) =>
  owner.call(path + 'complete', { flow, confirm: true }, status)
const generate = (flow: string, status = 200) =>
  owner.call(path + 'generate', { flow, confirm: true }, status)
const otherAccount = (flow: string, status = 200) =>
  owner.call(path + 'generate', { flow, confirm: true, newAccount: true }, status)
const cancel = (flow: string) => owner.call(path + 'cancel', { flow })
const navigate = (url: string | URL) => fetch(url, { redirect: 'manual' })

async function outcome(flow: string) {
  return vi.waitFor(
    async () => {
      const result = await progress(flow)
      expect(['verified', 'failed']).toContain(result.phase)
      return result
    },
    { timeout: 3000, interval: 25 },
  )
}

async function open(flow: string) {
  const next = await generate(flow)
  expect(next.phase).toBe('waiting')
  expect(next.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/auth\/start\?ticket=[a-f0-9]{32}$/)
  const launch = await navigate(next.url)
  expect(launch.status).toBe(303)
  expect(launch.headers.get('referrer-policy')).toBe('no-referrer')
  const auth = new URL(launch.headers.get('location')!)
  expect(auth.origin + auth.pathname).toBe('https://auth.openai.com/api/accounts/authorize')
  expect(auth.searchParams.has('id_token_hint')).toBe(false)
  expect((await navigate(next.url)).status).toBe(400)
  return auth
}
async function returned(auth: URL, mode = 'success', issued?: string) {
  const callback = simulatedCallback(auth, mode, issued)
  const accepted = await navigate(callback)
  expect(accepted.status).toBe(303)
  expect(accepted.headers.get('location')).toBe(app.base + '/api/chatgpt/received')
  return callback.searchParams.get('client_id')
}

async function joinBoundPool(mode = 'success') {
  const { flow } = await start()
  await returned(await open(flow), mode)
  expect((await outcome(flow)).phase).toBe('verified')
  const { id } = await complete(flow)
  await app.restart()
  const model = 'test-model'
  await owner.call('/api/chatgpt/models', { id })
  await owner.call('/api/chatgpt/check', { id, model, confirm: true })
  await owner.call('/api/chatgpt/pool', { id, join: true, confirm: true })
  const { value, id: keyId } = await owner.call('/api/keys/create', {
    name: 'tool',
    scope: 'chatgpt',
    confirm: true,
  })
  const chat = () =>
    fetch(app.base + '/api/chatgpt/chat', {
      method: 'POST',
      headers: { cookie: owner.cookie(), 'X-RouterAPI': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, model, confirm: true, input: [{ role: 'user', content: 'hi' }] }),
    })
  const invoke = (headers: Record<string, string> = {}, extra: Record<string, unknown> = {}) =>
    fetch(app.base + '/v1/responses', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + value, 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ model, input: 'hello', ...extra }),
    })
  const benchmark = (status = 200) =>
    owner.call(
      '/api/tests/run',
      {
        keyId,
        model,
        task: '鹈鹕测试',
        strength: 'default',
        variant: false,
        confirm: true,
      },
      status,
    )
  return { id, chat, invoke, benchmark }
}

it('绑定 ISP 后，主授权、续期、目录、质检、网页与终端对话、套餐密钥和撤销均经过 SOCKS5H', async () => {
  const { id, chat, invoke } = await joinBoundPool('refresh')
  expect(await (await chat()).text()).toContain('"done":true')
  expect((await (await invoke()).json()).status).toBe('completed')
  const terminal = (action: string, token?: string, body: object = {}) =>
    fetch(app.base + '/api/chatgpt/terminal/' + action, {
      method: 'POST',
      headers: {
        'X-RouterAPI': '1',
        'Content-Type': 'application/json',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
      body: JSON.stringify(body),
    })
  const { code, token } = await (await terminal('open')).json()
  await owner.call('/api/chatgpt/pair', { id, code })
  expect((await (await terminal('models', token)).json()).models[0].slug).toBe('test-model')
  const stream = await terminal('chat', token, {
    model: 'test-model',
    confirm: true,
    input: [{ role: 'user', content: 'terminal' }],
  })
  expect(await stream.text()).toContain('"done":true')
  expect(await owner.call('/api/chatgpt/signout', { id })).toEqual({ revoked: true })
  expect(app.plan.refresh).toBe(1)
  expect(app.targets).toEqual(expect.arrayContaining(['auth.openai.com', 'api.openai.com']))
  expect(app.plan.proxied).toEqual([
    '/api/accounts/oauth/token',
    '/.well-known/jwks.json',
    '/api/accounts/oauth/token',
    '/v1/models',
    '/v1/models',
    '/v1/responses',
    '/v1/responses',
    '/v1/responses',
    '/v1/models',
    '/v1/responses',
    '/.well-known/openid-configuration',
    '/api/accounts/oauth/revoke',
  ])
  expect(app.plan.direct).toEqual([])
}, 15000)

it('绑定 ISP 经 SOCKS5H 代理调用套餐 Responses 时双向透传白名单缓存头，且不转发敏感头', async () => {
  const { invoke } = await joinBoundPool()
  app.plan.turnState = 'ts-proxied-req-1'
  const initial = await invoke({ 'session-id': 'sess-proxied-1', 'thread-id': 'thread-proxied-1' })
  expect((await initial.json()).status).toBe('completed')
  expect(initial.headers.get('x-codex-turn-state')).toBe('ts-proxied-req-1')
  app.plan.turnState = 'ts-proxied-resp-1'
  const first = await invoke(
    {
      'session-id': 'sess-proxied-1',
      'thread-id': 'thread-proxied-1',
      'x-codex-turn-state': 'ts-proxied-req-1',
      Cookie: 'sid=secret',
      'X-Custom-Secret': 'do-not-send',
    },
    { stream: true },
  )
  expect(first.status).toBe(200)
  expect(await first.text()).toContain('response.completed')
  expect(first.headers.get('x-codex-turn-state')).toBe('ts-proxied-resp-1')
  expect(app.plan.headers.at(-1)?.['session-id']).toBe('sess-proxied-1')
  expect(app.plan.headers.at(-1)?.['thread-id']).toBe('thread-proxied-1')
  expect(app.plan.headers.at(-1)?.['x-codex-turn-state']).toBe('ts-proxied-req-1')
  expect(app.plan.headers.at(-1)?.cookie).toBeUndefined()
  expect(app.plan.headers.at(-1)?.['x-custom-secret']).toBeUndefined()

  app.plan.turnState = 'ts-proxied-resp-2'
  const viaBody = await invoke({}, { prompt_cache_key: 'body-key-proxied-2' })
  expect(viaBody.status).toBe(200)
  expect(viaBody.headers.get('x-codex-turn-state')).toBe('ts-proxied-resp-2')
  expect(app.plan.headers.at(-1)?.['session-id']).toBe('body-key-proxied-2')
  expect(app.plan.headers.at(-1)?.['thread-id']).toBeUndefined()
  expect(app.plan.direct).toEqual([])
}, 15000)

it('绑定线路不可用或出口 IP 改变后阻止套餐调用，号池排除该账号且不回退直连', async () => {
  const { id, chat, invoke } = await joinBoundPool()
  const requests = app.plan.proxied.length
  const blocked = async () => {
    await owner.call('/api/chatgpt/models', { id }, 409)
    await owner.call('/api/chatgpt/check', { id, model: 'test-model', confirm: true }, 409)
    expect((await chat()).status).toBe(409)
    expect((await invoke()).status).toBe(503)
    expect(app.plan.proxied).toHaveLength(requests)
    expect(app.plan.direct).toEqual([])
  }
  // 记录的线路仍然健康，但本次握手无法验证上游证书。
  const ca = app.config.ca
  app.config.ca = ''
  await owner.call('/api/chatgpt/models', { id }, 502)
  app.config.ca = ca
  const trusted = app.config.trustedProxies
  app.config.trustedProxies = []
  await owner.call('/api/lines/recheck', { id: lineId }, 403)
  await blocked()
  app.config.trustedProxies = trusted
  app.exit.ip = '203.0.113.42'
  await owner.call('/api/lines/recheck', { id: lineId })
  await blocked()
  expect(await owner.call('/api/chatgpt/signout', { id })).toEqual({ revoked: false })
  expect((await profiles())[0].status).toBe('signed_out')
  expect(app.plan.proxied).toHaveLength(requests)
  expect(app.plan.direct).toEqual([])
}, 15000)

it('套餐自动切换在新请求前选路，主线恢复后回切，统计只计实际推理和质检', async () => {
  const { id, chat, invoke, benchmark } = await joinBoundPool()
  const original = app.exit.ip
  app.exit.ip = '203.0.113.57'
  const backupLineId = await addLine('ISP-2', 'test-second')
  const data = {
    id,
    lineId,
    backupLineId,
    backupExitIp: app.exit.ip,
    policy: 'auto',
    confirm: true,
  }
  const route = (body: object, status = 200) => owner.call('/api/chatgpt/route', body, status)
  await route({ ...data, lineId: backupLineId, backupLineId: lineId, backupExitIp: original }, 409)
  await route({ ...data, confirm: false }, 400)
  await route({ ...data, backupExitIp: original }, 409)
  await route(data)
  await owner.call('/api/lines/delete', { id: backupLineId }, 409)
  await app.restart()
  expect(await profiles()).toMatchObject([
    { id, lineId, backupLineId, backupExitIp: app.exit.ip, policy: 'auto' },
  ])
  const stats = async (target: string) => (await owner.state()).lines.find((l) => l.id === target)!
  expect(await stats(backupLineId)).toMatchObject({
    backupBindings: 1,
    metrics: { requests: 0, averageMs: null },
  })
  expect((await stats(lineId)).metrics).toMatchObject({ requests: 1, successes: 1, failures: 0 })
  const before = app.planRoutes.length
  // 主线探测成功但 IP 已漂移，套餐账号只能使用已确认的备用出口。
  app.exit.ip = '203.0.113.62'
  await owner.call('/api/lines/recheck', { id: lineId })
  await owner.call('/api/chatgpt/models', { id })
  expect(await (await chat()).text()).toContain('"done":true')
  expect((await invoke()).status).toBe(200)
  await benchmark()
  expect((await owner.state()).history[0]).toMatchObject({
    task: 'ChatGPT 鹈鹕测试',
    lineId: backupLineId,
    cost: null,
  })
  expect(app.planRoutes.slice(before)).toEqual([2, 2, 2, 2])
  expect((await stats(backupLineId)).metrics).toMatchObject({
    requests: 3,
    successes: 3,
    failures: 0,
    averageMs: expect.any(Number),
  })
  await owner.call('/api/lines/recheck', { id: backupLineId })
  expect((await invoke()).status).toBe(503)
  expect((await chat()).status).toBe(409)
  await benchmark(503)
  expect(app.planRoutes.slice(before)).toEqual([2, 2, 2, 2])
  expect((await stats(backupLineId)).metrics?.requests).toBe(3)
  app.exit.ip = original
  await owner.call('/api/lines/recheck', { id: lineId })
  expect((await invoke()).status).toBe(200)
  expect(app.planRoutes.at(-1)).toBe(1)
  expect((await stats(lineId)).metrics?.requests).toBe(2)
  expect(app.plan.direct).toEqual([])
}, 15000)

it('仅备策略下令牌续期和撤销走备用，主授权本身仍需在主线路完成，重授权清空备用', async () => {
  const { flow } = await start()
  await returned(await open(flow), 'refresh')
  await outcome(flow)
  const { id } = await complete(flow)
  const backupLineId = await addLine('ISP-2', 'test-second')
  const save = () =>
    owner.call('/api/chatgpt/route', {
      id,
      lineId,
      backupLineId,
      backupExitIp: app.exit.ip,
      policy: 'backup',
      confirm: true,
    })
  await save()
  await owner.call('/api/chatgpt/models', { id })
  expect(app.plan.refresh).toBe(1)
  expect(app.planRoutes.slice(-2)).toEqual([2, 2])
  const reauth = await start(id)
  await returned(await open(reauth.flow))
  await outcome(reauth.flow)
  await complete(reauth.flow)
  expect(app.planRoutes.slice(-2)).toEqual([1, 1])
  expect((await profiles())[0].backupLineId).toBeUndefined()
  await save()
  expect(await owner.call('/api/chatgpt/signout', { id })).toEqual({ revoked: true })
  expect(app.planRoutes.slice(-2)).toEqual([2, 2])
  expect((await owner.state()).lines.every((l) => l.metrics?.requests === 0)).toBe(true)
  expect(app.plan.direct).toEqual([])
}, 15000)

it('质检读取模型期间复检发现出口变化，阻止后续推理并保留上次质检结果', async () => {
  const { id } = await joinBoundPool()
  const { models, inputs } = app.plan
  const before = inputs.length
  let release!: () => void
  app.plan.modelsWait = new Promise((resolve) => {
    release = resolve
  })
  const pending = owner.call('/api/chatgpt/check', { id, model: 'test-model', confirm: true }, 409)
  try {
    await vi.waitFor(() => expect(app.plan.models).toBe(models + 1))
    app.exit.ip = '203.0.113.42'
    await owner.call('/api/lines/recheck', { id: lineId })
  } finally {
    release()
  }
  await pending
  expect(inputs).toHaveLength(before)
  expect((await profiles())[0].checks).toMatchObject([{ model: 'test-model', status: 200 }])
  expect(app.plan.direct).toEqual([])
}, 15000)

it('经 ISP 流式输出首段后客户端取消，停止上游请求且不重放', async () => {
  const { id } = await joinBoundPool()
  const before = app.plan.proxied.length
  const stop = new AbortController()
  const response = await fetch(app.base + '/api/chatgpt/chat', {
    method: 'POST',
    headers: { cookie: owner.cookie(), 'X-RouterAPI': '1', 'Content-Type': 'application/json' },
    signal: stop.signal,
    body: JSON.stringify({
      id,
      model: 'test-model',
      confirm: true,
      input: [{ role: 'user', content: 'stall' }],
    }),
  })
  const part = await response.body!.getReader().read()
  expect(new TextDecoder().decode(part.value)).toContain('你好')
  stop.abort()
  await vi.waitFor(async () => expect((await owner.state()).history[0].status).toBe(499))
  expect(app.plan.proxied.slice(before)).toEqual(['/v1/responses'])
  expect(app.plan.direct).toEqual([])
}, 15000)

it('出口复检、独立浏览器回调和原会话核验。仅在用户确认后持久化，重启后保留绑定', async () => {
  const calls = app.calls.length
  const { flow, phase, until } = await start()
  expect(phase).toBe('locked')
  expect(until).toBeGreaterThan(Date.now() + 590000)
  expect(app.calls.slice(calls)).toEqual([{ url: '/ip', identity: '' }])
  await owner.call(path + 'generate', { flow }, 400)
  await complete(flow, 409)
  expect((await progress(flow)).phase).toBe('locked')
  const auth = await open(flow)
  expect(auth.searchParams.get('agent_name_hint')).toBe('RouterAPI')
  const wrong = simulatedCallback(auth)
  wrong.searchParams.set('state', 'wrong')
  expect((await navigate(wrong)).status).toBe(400)
  expect(await progress(flow)).toMatchObject({ phase: 'waiting', opened: true })
  expect(app.plan.exchange).toBe(0)
  const issued = await returned(auth)
  await vi.waitFor(() => expect(app.plan.exchange).toBe(1))
  const note = await navigate(app.base + '/api/chatgpt/received')
  expect(note.status).toBe(200)
  expect(await note.text()).not.toMatch(/person@example.org|fixture-|oaiapp_/)
  const verified = await outcome(flow)
  expect(verified).toEqual({
    flow,
    phase: 'verified',
    until,
    email: 'person@example.org',
    opened: true,
  })
  expect(app.plan.exchange).toBe(1)
  expect(await profiles()).toEqual([])
  await generate(flow, 409)
  await owner.call(path + 'complete', { flow }, 400)
  const { id } = await complete(flow)
  await complete(flow, 410)
  expect(app.plan.inputs).toHaveLength(0)
  expect(app.plan.models).toBe(0)
  expect(app.plan.revoke).toBe(0)
  await app.restart()
  expect(await profiles()).toMatchObject([
    { id, lineId, exitIp: app.exit.ip, status: 'ready', active: true },
  ])
  expect((await owner.state()).lines[0]).toMatchObject({ planBindings: 1, country: 'US' })
  await owner.call('/api/lines/delete', { id: lineId }, 409)
  await owner.call('/api/chatgpt/start', { id }, 409)
  const replacement = await start(id)
  await otherAccount(replacement.flow, 409)
  const reconnect = await open(replacement.flow)
  expect(reconnect.searchParams.get('client_id')).toBe(issued)
  await returned(reconnect, 'subject')
  expect(await outcome(replacement.flow)).toMatchObject({
    phase: 'failed',
    message: expect.stringContaining('身份'),
  })
  await owner.call('/api/chatgpt/models', { id })
  await owner.call('/api/chatgpt/forget', { id })
  await progress(replacement.flow, 410)
  await owner.call('/api/lines/delete', { id: lineId })
})

it('锁定后不允许替换出口、越权查看进度或从其他会话提交。滚动出口必须重新确认', async () => {
  const input = { lineId, exitIp: app.exit.ip, confirm: true }
  const other = client(app.base)
  await other.call('/api/register', {
    email: 'other@example.org',
    password: 'fixture-password',
    invite: (await owner.state()).invite,
  })
  await other.call(path + 'lock', input, 404)
  await owner.call(path + 'lock', { lineId, exitIp: app.exit.ip }, 400)
  await owner.call(path + 'lock', { ...input, exitIp: '203.0.113.45' }, 409)
  const { flow } = await start()
  const second = client(app.base)
  await second.call('/api/login', user)
  for (const browser of [other, second]) {
    await browser.call(path + 'progress', { flow }, 410)
    await browser.call(path + 'complete', { flow, confirm: true }, 410)
    await browser.call(path + 'cancel', { flow })
  }
  await owner.call(path + 'generate', { flow, lineId, confirm: true }, 400)
  await owner.call(path + 'progress', { flow, code: 'forbidden' }, 400)
  expect((await progress(flow)).phase).toBe('locked')
  const attempt = await open(flow)
  app.exit.ip = '203.0.113.38'
  await owner.call('/api/lines/recheck', { id: lineId })
  await returned(attempt)
  await progress(flow, 410)
  expect(app.plan.exchange).toBe(0)
  app.exit.ip = '203.0.113.39'
  await owner.call(path + 'lock', { ...input, exitIp: '203.0.113.38' }, 409)
  expect((await owner.state()).lines[0].exitIp).toBe(app.exit.ip)
  expect(await profiles()).toHaveLength(0)
})

it('拒绝、权限不足和过期授权均不能保存。重新生成使用独立校验参数，重复注册不覆盖', async () => {
  const { flow } = await start()
  const first = await open(flow)
  await returned(first, 'denied')
  expect((await outcome(flow)).phase).toBe('failed')
  expect(app.plan.exchange).toBe(0)
  const second = await open(flow)
  for (const name of ['state', 'nonce', 'code_challenge'])
    expect(second.searchParams.get(name)).not.toBe(first.searchParams.get(name))
  const clientId = await returned(second, 'identity')
  expect((await outcome(flow)).message).toContain('仅确认了身份')
  await otherAccount(flow, 409)
  await complete(flow, 409)
  const expired = await open(flow)
  expect(expired.searchParams.get('client_id')).toBe(clientId)
  expect(expired.searchParams.get('prompt')).toBe('consent')
  await returned(expired, 'expired')
  expect((await outcome(flow)).phase).toBe('failed')
  const retry = await open(flow)
  expect(retry.searchParams.get('client_id')).toBe(clientId)
  await returned(retry, 'subject')
  expect((await outcome(flow)).message).toContain('身份与上次核验结果不一致')
  await complete(flow, 409)
  await returned(await open(flow))
  expect((await outcome(flow)).phase).toBe('verified')
  const saved = await complete(flow)
  const repeated = await start()
  await returned(await open(repeated.flow), 'success', clientId!)
  expect((await outcome(repeated.flow)).message).toContain('已绑定')
  await complete(repeated.flow, 409)
  expect(await profiles()).toMatchObject([{ id: saved.id, status: 'ready' }])
})

it('刷新无重复兑换，撤销、超时、注销和生成新链接都会使原操作失效', async () => {
  const { flow } = await start()
  const old = await generate(flow)
  const next = await open(flow)
  await expect(navigate(old.url)).rejects.toThrow()
  let release!: () => void
  app.plan.exchangeWait = new Promise((resolve) => {
    release = resolve
  })
  try {
    await returned(next)
    await vi.waitFor(() => expect(app.plan.exchange).toBe(1))
    expect((await progress(flow)).phase).toBe('checking')
    await cancel(flow)
  } finally {
    release()
  }
  await progress(flow, 410)
  await vi.waitFor(() => expect(app.plan.revoke).toBe(1))
  const second = await start()
  await cancel(flow)
  await returned(await open(second.flow))
  expect((await outcome(second.flow)).phase).toBe('verified')
  const now = vi.spyOn(Date, 'now').mockReturnValue(second.until + 1)
  await app.tick()
  await complete(second.flow, 410)
  now.mockRestore()
  await vi.waitFor(() => expect(app.plan.revoke).toBe(2))
  const pending = await start()
  const launch = await generate(pending.flow)
  await owner.call('/api/logout', {})
  await expect(navigate(launch.url)).rejects.toThrow()
  await owner.call('/api/login', user)
  expect(await profiles()).toHaveLength(0)
})

it('已核验的账号可指定另一条健康线路重新授权，确认前原出口和会话保持可用', async () => {
  const initial = await start()
  await returned(await open(initial.flow))
  await outcome(initial.flow)
  const { id } = await complete(initial.flow)
  const firstLine = lineId
  lineId = await addLine('ISP-2', 'test-second')
  await owner.call('/api/lines/default', { id: lineId })
  const reauth = await start(id)
  await returned(await open(reauth.flow))
  expect((await outcome(reauth.flow)).phase).toBe('verified')
  expect(await profiles()).toMatchObject([{ id, lineId: firstLine }])
  await owner.call('/api/chatgpt/models', { id })
  // 两次授权各自经确认的线路兑换及获取 JWKS，提交换绑前原账号仍使用第一条线路。
  expect(app.planRoutes).toEqual([1, 1, 2, 2, 1])
  expect(await complete(reauth.flow)).toEqual({ id })
  expect(await profiles()).toMatchObject([{ id, lineId }])
  await owner.call('/api/chatgpt/models', { id })
  expect(app.planRoutes.at(-1)).toBe(2)
  await owner.call('/api/lines/delete', { id: firstLine })
  await owner.call('/api/chatgpt/signout', { id })
  expect(await profiles()).toMatchObject([{ status: 'signed_out', lineId }])
  await owner.call('/api/lines/delete', { id: lineId }, 409)
  await owner.call('/api/chatgpt/forget', { id })
  await owner.call('/api/lines/delete', { id: lineId })
})

it('个人套餐质检需要明确确认并校验当前模型，按模型区分结果和用量，失败不再发起请求', async () => {
  const { flow } = await start()
  await returned(await open(flow))
  await outcome(flow)
  const { id } = await complete(flow)
  const check = (model: string, status = 200) =>
    owner.call('/api/chatgpt/check', { id, model, confirm: true }, status)
  await owner.call('/api/chatgpt/check', { id, model: 'test-model' }, 400)
  await owner.call(
    '/api/chatgpt/check',
    { id, model: 'test-model', confirm: true, input: 'ignored' },
    400,
  )
  const guest = client(app.base)
  await guest.call('/api/register', {
    email: 'other@example.org',
    password: 'other-password',
    invite: (await owner.state()).invite,
  })
  await guest.call('/api/chatgpt/check', { id, model: 'test-model', confirm: true }, 404)
  await check('hidden', 422)
  expect(app.plan.inputs).toHaveLength(0)
  expect((await profiles())[0].checks).toBeUndefined()
  expect(await check('test-model')).toMatchObject({ model: 'test-model', status: 200 })
  app.plan.quality = 'mismatch'
  await check('second-model', 422)
  await app.restart()
  expect((await profiles())[0].checks).toMatchObject([
    { model: 'second-model', status: 422 },
    { model: 'test-model', status: 200 },
  ])
  app.plan.quality = 'limited'
  await check('test-model', 429)
  expect(app.plan.inputs).toHaveLength(3)
  const first = (await profiles())[0]
  expect(first.status).toBe('ready')
  expect(first.checks).toMatchObject([
    { model: 'test-model', status: 429 },
    { model: 'second-model', status: 422 },
  ])
  const history = (await owner.state()).history
  expect(history).toHaveLength(3)
  expect(history[2]).toMatchObject({
    task: 'ChatGPT 质检',
    status: 200,
    model: 'test-model',
    input: 12,
    output: 5,
    cost: null,
  })
  expect(JSON.stringify(history)).not.toMatch(/ready-|fixture-|example.org|private-upstream/)
  const reauth = await start(id)
  await returned(await open(reauth.flow))
  await outcome(reauth.flow)
  await complete(reauth.flow)
  expect((await profiles())[0].checks).toBeUndefined()
  expect((await owner.state()).history).toHaveLength(3)
})

it('旧线路表升级后保留原线路和账号，检测服务没有地区信息时不猜测', async () => {
  const db = new DatabaseSync(join(app.dir, 'workspace.db'))
  try {
    db.exec('ALTER TABLE lines DROP COLUMN country')
  } finally {
    db.close()
  }
  await app.restart()
  expect((await owner.state()).lines[0]).toMatchObject({
    id: lineId,
    country: '',
    exitIp: app.exit.ip,
  })
  app.exit.country_code = 'not-a-country'
  const { flow } = await start()
  expect((await owner.state()).lines[0].country).toBe('')
  await cancel(flow)
  app.exit.country_code = 'CN'
  await owner.call('/api/lines/recheck', { id: lineId })
  expect((await owner.state()).lines[0].country).toBe('CN')
})

it('跨标签同时核对同一 ISP，迟到的旧检测不会覆盖新进度、线路或健康状态', async () => {
  let release!: () => void
  app.exit.wait = new Promise((resolve) => {
    release = resolve
  })
  const before = app.calls.length
  const old = owner.call(path + 'lock', { lineId, exitIp: app.exit.ip, confirm: true }, 409)
  try {
    await vi.waitFor(() => expect(app.calls.length).toBeGreaterThan(before))
    app.exit.wait = undefined
    app.exit.country_code = 'GB'
    const latest = await start()
    release()
    await old
    expect((await owner.state()).lines[0]).toMatchObject({ country: 'GB', healthy: true })
    expect((await progress(latest.flow)).phase).toBe('locked')
    await cancel(latest.flow)
  } finally {
    release()
  }
})

it('回调到达即兑换，原窗口没有轮询时也完成核验，多次刷新不会重放授权码', async () => {
  const { flow } = await start()
  let release!: () => void
  app.plan.exchangeWait = new Promise((resolve) => {
    release = resolve
  })
  try {
    await returned(await open(flow))
    // 此处尚未请求 progress，模拟用户留在另一个浏览器内。
    await vi.waitFor(() => expect(app.plan.exchange).toBe(1), { timeout: 1000 })
    const snapshots = await Promise.all([progress(flow), progress(flow), progress(flow)])
    expect(snapshots.map((p) => p.phase)).toEqual(['checking', 'checking', 'checking'])
    await generate(flow, 409)
    await complete(flow, 409)
    expect(app.plan.exchange).toBe(1)
  } finally {
    release()
  }
  expect((await outcome(flow)).phase).toBe('verified')
  expect(await profiles()).toEqual([])
  await complete(flow)
  expect(app.plan.exchange).toBe(1)
})

it('授权码被拒绝时保留当前注册，刷新不重放旧码，改用新链接完成主授权', async () => {
  const { flow, until } = await start()
  const first = await open(flow)
  const issued = await returned(first, 'expired')
  const rejected = await outcome(flow)
  expect(rejected).toMatchObject({
    phase: 'failed',
    until,
    diagnostic: {
      registration: 'initial',
      code: 'invalid_grant',
      status: 400,
      requestId: 'req_0123456789abcdef0123456789abcdef',
      at: expect.any(Number),
    },
    message: expect.stringContaining('未接受本次授权码（invalid_grant）'),
  })
  expect(rejected.message).toContain('重新生成授权链接')
  expect(JSON.stringify(rejected)).not.toMatch(
    /oaiapp_|fixture-|example\.org|code_verifier|\/auth\/callback/,
  )
  expect(await progress(flow)).toEqual(rejected)
  await complete(flow, 409)
  expect(await profiles()).toEqual([])
  expect(app.plan.exchange).toBe(1)

  const next = await open(flow)
  expect(next.searchParams.get('client_id')).toBe(issued)
  expect(next.searchParams.get('ext_agent_host_id')).toBe(
    first.searchParams.get('ext_agent_host_id'),
  )
  for (const name of ['state', 'nonce', 'code_challenge'])
    expect(next.searchParams.get(name)).not.toBe(first.searchParams.get(name))
  await returned(next)
  expect(await outcome(flow)).toMatchObject({ phase: 'verified', email: 'person@example.org' })
  expect(await profiles()).toEqual([])
  const { id } = await complete(flow)
  expect(await profiles()).toMatchObject([{ id, status: 'ready' }])
  expect(app.plan.exchange).toBe(2)
})

it('后台核验期间出口变化会撤销临时授权，不能在新出口保存', async () => {
  const { flow } = await start()
  let release!: () => void
  app.plan.exchangeWait = new Promise((resolve) => {
    release = resolve
  })
  try {
    await returned(await open(flow))
    await vi.waitFor(() => expect(app.plan.exchange).toBe(1))
    app.exit.ip = '203.0.113.42'
    await owner.call('/api/lines/recheck', { id: lineId })
  } finally {
    release()
  }
  await vi.waitFor(() => expect(app.plan.revoke).toBe(1), { timeout: 3000 })
  expect(app.plan.proxied.at(-1)).toBe('/api/accounts/oauth/revoke')
  expect(app.plan.direct).toEqual([])
  await progress(flow, 410)
  await complete(flow, 410)
  expect(await profiles()).toEqual([])
})

it('区分无效回调与上游拒绝，未知错误和原始详情不返回给浏览器', async () => {
  const { flow } = await start()
  const invalid = simulatedCallback(await open(flow))
  invalid.searchParams.delete('client_id')
  const response = await navigate(invalid)
  expect(response.headers.get('location')).toBe(app.base + '/api/chatgpt/received')
  expect(await outcome(flow)).toMatchObject({
    phase: 'failed',
    message: expect.stringContaining('回调信息无效'),
  })
  expect(app.plan.exchange).toBe(0)

  await returned(await open(flow), 'unexpected-error')
  const rejected = await outcome(flow)
  expect(rejected.phase).toBe('failed')
  expect(rejected.message).toContain('OpenAI 暂未完成授权')
  expect(JSON.stringify(rejected)).not.toMatch(/private-upstream|invalid_grant|已失效/)
  expect(app.plan.exchange).toBe(1)
  await complete(flow, 409)
  expect(await profiles()).toEqual([])
})

it('关窗和刷新后再次添加账号仍能沿用上一次注册，旧链接和授权码全部失效', async () => {
  const first = await start()
  const original = await open(first.flow)
  const issued = await returned(original, 'expired')
  expect((await outcome(first.flow)).phase).toBe('failed')
  await cancel(first.flow)
  await progress(first.flow, 410)
  const second = await start()
  expect(second).toMatchObject({ phase: 'locked', canResume: true })
  expect(JSON.stringify(second)).not.toContain(issued)
  const next = await open(second.flow)
  expect(next.searchParams.get('client_id')).toBe(issued)
  expect(next.searchParams.has('agent_name_hint')).toBe(false)
  expect(next.searchParams.get('ext_agent_host_id')).toBe(
    original.searchParams.get('ext_agent_host_id'),
  )
  for (const name of ['state', 'nonce', 'code_challenge'])
    expect(next.searchParams.get(name)).not.toBe(original.searchParams.get(name))
  // pagehide 的取消请求可能迟到，也可能根本没有到达。
  const reopened = await start()
  await cancel(second.flow)
  expect(reopened.canResume).toBe(true)
  expect(app.plan.exchange).toBe(1)
  const finalAttempt = await open(reopened.flow)
  expect(finalAttempt.searchParams.get('client_id')).toBe(issued)
  await returned(finalAttempt)
  expect((await outcome(reopened.flow)).phase).toBe('verified')
  expect(await profiles()).toEqual([])
  await complete(reopened.flow)
  const after = await start()
  expect(after.canResume).not.toBe(true)
  expect((await open(after.flow)).searchParams.get('client_id')).toBe('dynamic_agent_client')
  expect(app.plan.exchange).toBe(2)
})

it('继续注册仍被拒时只显示安全的诊断字段，支持显式换账号且不会混用注册', async () => {
  const first = await start()
  await otherAccount(first.flow, 409)
  const original = await open(first.flow)
  const issued = await returned(original, 'expired')
  await outcome(first.flow)
  await cancel(first.flow)
  const { flow } = await start()
  const resumed = await open(flow)
  expect(resumed.searchParams.get('client_id')).toBe(issued)
  await returned(resumed, 'unsafe-id')
  const failed = await outcome(flow)
  expect(failed.message).toContain('已沿用上次注册')
  expect(failed.diagnostic).toEqual({
    registration: 'resume',
    status: 400,
    code: 'invalid_grant',
    at: expect.any(Number),
  })
  expect(JSON.stringify(failed)).not.toMatch(/private-upstream|oaiapp_|ticket=|example\.org/)
  await owner.call(path + 'generate', { flow, confirm: true, clientId: issued }, 400)
  const choice = await otherAccount(flow)
  expect(choice.canResume).not.toBe(true)
  const changed = new URL((await navigate(choice.url)).headers.get('location')!)
  expect(changed.searchParams.get('client_id')).toBe('dynamic_agent_client')
  expect(changed.searchParams.get('agent_name_hint')).toBe('RouterAPI')
  await cancel(flow)
  expect((await start()).canResume).not.toBe(true)
  expect(await profiles()).toEqual([])
})

it('不同会话、线路或出口不能继续上次注册，10 分钟后用新注册重新连接', async () => {
  const original = await start()
  await returned(await open(original.flow), 'expired')
  await outcome(original.flow)
  await cancel(original.flow)
  const other = client(app.base)
  await other.call('/api/login', user)
  const inOtherBrowser = await other.call(path + 'lock', {
    lineId,
    exitIp: app.exit.ip,
    confirm: true,
  })
  expect(inOtherBrowser.canResume).not.toBe(true)
  const savedLineId = lineId
  lineId = await addLine('另一条相同出口的线路')
  expect((await start()).canResume).not.toBe(true)
  lineId = savedLineId
  const same = await start()
  expect(same.canResume).toBe(true)
  await cancel(same.flow)
  const savedIp = app.exit.ip
  app.exit.ip = '203.0.113.43'
  await owner.call('/api/lines/recheck', { id: lineId })
  expect((await start()).canResume).not.toBe(true)
  app.exit.ip = savedIp
  await owner.call('/api/lines/recheck', { id: lineId })
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 601000)
  try {
    await app.tick()
    const fresh = await start()
    expect(fresh.canResume).not.toBe(true)
    expect((await open(fresh.flow)).searchParams.get('client_id')).toBe('dynamic_agent_client')
  } finally {
    clock.mockRestore()
  }
})

it('核验期间刷新保留注册编号，不保留旧令牌，迟到的结果不覆盖新的授权', async () => {
  const first = await start()
  let release!: () => void
  app.plan.exchangeWait = new Promise((resolve) => {
    release = resolve
  })
  const issued = await returned(await open(first.flow))
  try {
    await vi.waitFor(() => expect(app.plan.exchange).toBe(1))
    await cancel(first.flow)
    const second = await start()
    expect(second.canResume).toBe(true)
    const next = await open(second.flow)
    expect(next.searchParams.get('client_id')).toBe(issued)
    app.plan.exchangeWait = undefined
    await returned(next, 'expired')
    expect((await outcome(second.flow)).diagnostic.registration).toBe('resume')
    release()
    await vi.waitFor(() => expect(app.plan.revoke).toBe(1), { timeout: 3000 })
    await cancel(second.flow)
  } finally {
    release()
  }
  const last = await start()
  expect(last.canResume).toBe(true)
  expect((await open(last.flow)).searchParams.get('client_id')).toBe(issued)
  expect(await profiles()).toEqual([])
})

it('登出和服务重启清除未完成的注册，不在工作空间或数据库写入客户端编号', async () => {
  for (const restart of [false, true]) {
    const attempt = await start()
    const issued = await returned(await open(attempt.flow), 'expired')
    await outcome(attempt.flow)
    expect(JSON.stringify(await owner.state())).not.toContain(issued)
    await cancel(attempt.flow)
    expect((await start()).canResume).toBe(true)
    if (restart) await app.restart()
    else {
      await owner.call('/api/logout', {})
      await owner.call('/api/login', user)
    }
    expect((await start()).canResume).not.toBe(true)
    expect(await profiles()).toEqual([])
  }
})
