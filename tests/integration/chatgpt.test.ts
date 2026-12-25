import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { client } from './client'
import { fixture } from './fixture'
import { simulatedCallback } from './plan-fixture'

let app: Awaited<ReturnType<typeof fixture>>
type Member = ReturnType<typeof client>
let owner: Member
const user = { email: 'test-plan@example.org', password: 'local-fixture' }
beforeEach(async () => {
  app = await fixture()
  owner = client(app.base)
  await owner.call('/api/register', user)
})
afterEach(async () => {
  await app.close()
})

const status = () => owner.call('/api/chatgpt/status', {})
const navigate = (url: string, who = owner) =>
  fetch(new URL(url, app.base), { redirect: 'manual', headers: { cookie: who.cookie() } })
async function begin(input: object = {}) {
  const { launch } = await owner.call('/api/chatgpt/start', input)
  const redirect = await navigate('/api/chatgpt/authorize?ticket=' + launch)
  expect(redirect.status).toBe(303)
  expect(redirect.headers.get('cache-control')).toBe('no-store')
  const url = new URL(redirect.headers.get('location')!)
  expect(url.origin + url.pathname).toBe('https://auth.openai.com/api/accounts/authorize')
  return url
}
async function callback(url: URL) {
  const result = await fetch(url, { redirect: 'manual' })
  expect(result.status).toBe(303)
  const back = result.headers.get('location')!
  expect(back.startsWith(app.base + '/api/chatgpt/finish?ticket=')).toBe(true)
  expect(back).not.toContain('code=')
  return back
}
async function complete(url: URL) {
  const next = await navigate(await callback(url))
  expect(next.status).toBe(303)
  return next.headers.get('location')
}
async function connect(mode = 'success', input: object = {}) {
  const url = await begin(input)
  expect(await complete(simulatedCallback(url, mode))).toBe('/chatgpt?notice=connected')
  return (await status()).profiles.find((profile: { active: boolean }) => profile.active)
}
async function chat(id: string, content: string, options: object = {}) {
  const response = await fetch(app.base + '/api/chatgpt/chat', {
    method: 'POST',
    headers: { 'X-RouterAPI': '1', cookie: owner.cookie(), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'test-model',
      confirm: true,
      id,
      input: [{ role: 'user', content }],
      ...options,
    }),
  })
  return { status: response.status, body: await response.text() }
}

it('动态注册、回环回调、PKCE、持久化和重连，只有已签名身份能替换原授权', async () => {
  const url = await begin()
  const q = url.searchParams
  expect(Object.fromEntries(q)).toMatchObject({
    client_id: 'dynamic_agent_client',
    agent_name_hint: 'RouterAPI',
    response_type: 'code',
    resource: 'https://api.openai.com/v1',
    scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
    code_challenge_method: 'S256',
  })
  expect(q.get('ext_agent_host_id')).toMatch(/^urn:uuid:[a-f0-9-]{36}$/)
  expect(q.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/)
  expect(q.get('code_challenge')).toMatch(/^[\w-]{43}$/)
  expect(q.has('code_verifier')).toBe(false)
  const completed = simulatedCallback(url)
  const issued = completed.searchParams.get('client_id')
  const back = await callback(completed)
  const other = client(app.base)
  await other.call('/api/login', user)
  expect((await navigate(back, other)).headers.get('location')).toBe('/chatgpt?notice=expired')
  expect(app.plan.exchange).toBe(0)
  expect((await navigate(back)).headers.get('location')).toBe('/chatgpt?notice=connected')
  expect((await navigate(back)).headers.get('location')).toBe('/chatgpt?notice=expired')
  expect(app.plan.exchange).toBe(1)
  const initial = await status()
  expect(initial).toMatchObject({
    welcome: true,
    profiles: [{ active: true, status: 'ready', email: 'person@example.org' }],
  })
  const { id } = initial.profiles[0]
  expect(JSON.stringify(initial)).not.toMatch(/fixture-|oaiapp_|nonce|client_id|access_token/i)
  expect(JSON.stringify(await owner.state())).not.toMatch(/person@example|oaiapp_|fixture-access/)
  for (const file of readdirSync(app.dir).filter((file) => file.startsWith('workspace.db'))) {
    expect(readFileSync(join(app.dir, file)).toString()).not.toMatch(
      /fixture-renew-|fixture-access-|person@example\.org|oaiapp_/,
    )
  }
  await owner.call('/api/chatgpt/welcome', {})
  await app.restart()
  const again = await begin({ id })
  expect(again.searchParams.get('ext_agent_host_id')).toBe(q.get('ext_agent_host_id'))
  for (const name of ['nonce', 'state', 'code_challenge'])
    expect(again.searchParams.get(name)).not.toBe(q.get(name))
  expect(again.searchParams.get('client_id')).toBe(issued)
  expect(again.searchParams.has('agent_name_hint')).toBe(false)
  expect(again.searchParams.has('id_token_hint')).toBe(true)
  expect(await complete(simulatedCallback(again, 'subject'))).toBe('/chatgpt?notice=mismatch')
  expect((await status()).profiles).toEqual(initial.profiles)
  expect((await status()).welcome).toBe(false)
  await owner.call('/api/chatgpt/models', { id })
  const wrong = simulatedCallback(await begin({ id }))
  wrong.searchParams.set('client_id', 'oaiapp_other')
  expect(await complete(wrong)).toBe('/chatgpt?notice=invalid')
  expect(app.plan.exchange).toBe(2)
  expect(await owner.call('/api/chatgpt/signout', { id })).toEqual({ revoked: true })
  expect((await status()).profiles[0].status).toBe('signed_out')
  await owner.call('/api/chatgpt/models', { id }, 401)
  const signedOut = await begin({ id })
  expect(signedOut.searchParams.has('id_token_hint')).toBe(false)
  expect(signedOut.searchParams.get('client_id')).toBe(issued)
  expect(await complete(simulatedCallback(signedOut))).toBe('/chatgpt?notice=connected')
  await owner.call('/api/chatgpt/forget', { id })
  expect((await status()).profiles).toEqual([])
})

it('拒绝伪造、重复和已取消回调，拒绝错误签名、颁发者、受众及 nonce', async () => {
  const url = await begin()
  const denied = simulatedCallback(url, 'denied')
  const wrong = new URL(denied)
  wrong.searchParams.set('state', 'incorrect')
  expect((await fetch(wrong)).status).toBe(400)
  wrong.searchParams.append('state', url.searchParams.get('state')!)
  expect((await fetch(wrong)).status).toBe(400)
  expect(await complete(denied)).toBe('/chatgpt?notice=cancelled')
  const missing = simulatedCallback(await begin())
  missing.searchParams.delete('client_id')
  expect(await complete(missing)).toBe('/chatgpt?notice=invalid')
  const duplicate = simulatedCallback(await begin())
  duplicate.searchParams.append('code', 'another')
  expect(await complete(duplicate)).toBe('/chatgpt?notice=invalid')
  expect(app.plan.exchange).toBe(0)
  for (const mode of ['issuer', 'nonce', 'audience', 'signature', 'time']) {
    expect(await complete(simulatedCallback(await begin(), mode)), mode).toBe(
      '/chatgpt?notice=failed',
    )
  }
  expect((await status()).profiles).toEqual([])
  const back = await callback(simulatedCallback(await begin()))
  await owner.call('/api/logout', {})
  expect((await navigate(back)).status).toBe(401)
  expect(app.plan.exchange).toBe(5)
})

it('未授予套餐权限时只保留身份，重新确认时沿用注册，失效的短期授权码需要重新登录', async () => {
  const first = simulatedCallback(await begin(), 'expired')
  expect(await complete(first)).toBe('/chatgpt?notice=retry')
  const again = await begin({ retry: true })
  expect(again.searchParams.get('client_id')).toBe(first.searchParams.get('client_id'))
  expect(await complete(simulatedCallback(again, 'identity'))).toBe('/chatgpt?notice=connected')
  const state = await status()
  expect(state).toMatchObject({ welcome: false, profiles: [{ status: 'identity' }] })
  const { id } = state.profiles[0]
  await owner.call('/api/chatgpt/models', { id }, 403)
  expect((await chat(id, 'test')).status).toBe(403)
  expect(app.plan.models).toBe(0)
  expect(app.plan.inputs).toEqual([])
  const reconsent = await begin({ id })
  expect(reconsent.searchParams.get('prompt')).toBe('consent')
  expect(await complete(simulatedCallback(reconsent))).toBe('/chatgpt?notice=connected')
  expect((await status()).profiles[0].status).toBe('ready')
})

it('限定本人本机和所选账号，独立于 API Key 网关，不向其他可用凭据切换', async () => {
  const first = await connect()
  const second = await connect()
  expect(first.email).toBe(second.email)
  expect(first.label).not.toBe(second.label)
  await owner.call('/api/chatgpt/models', { id: first.id }, 409)
  await owner.call('/api/chatgpt/select', { id: first.id })
  expect((await status()).profiles.filter((p: { active: boolean }) => p.active)).toEqual([first])
  await owner.call('/api/chatgpt/models', { id: second.id }, 409)
  const guest = client(app.base)
  await guest.call('/api/register', {
    ...user,
    email: 'another@example.org',
    invite: (await owner.state()).invite,
  })
  for (const request of ['start', 'select', 'signout', 'forget', 'models']) {
    await guest.call('/api/chatgpt/' + request, { id: first.id }, 404)
  }
  expect((await guest.call('/api/chatgpt/status', {})).profiles).toEqual([])
  expect((await owner.state()).accounts).toEqual([])
  const anonymous = client(app.base)
  await anonymous.call('/api/chatgpt/start', {}, 401)
  const foreign = await fetch(app.base + '/api/chatgpt/start', {
    method: 'POST',
    headers: {
      'X-RouterAPI': '1',
      cookie: owner.cookie(),
      'Content-Type': 'application/json',
      'X-Forwarded-For': '198.51.100.8',
    },
    body: '{}',
  })
  expect(foreign.status).toBe(403)
  const cross = await fetch(app.base + '/api/chatgpt/start', {
    method: 'POST',
    headers: {
      'X-RouterAPI': '1',
      cookie: owner.cookie(),
      'Content-Type': 'application/json',
      origin: 'https://other.test',
    },
    body: '{}',
  })
  expect(cross.status).toBe(403)
  const key = await owner.call('/api/keys/create', { name: 'test' })
  const models = await fetch(app.base + '/v1/models', {
    headers: { authorization: 'Bearer ' + key.value },
  })
  expect((await models.json()).data).toEqual([])
  expect(app.plan.models).toBe(0)
  expect(app.targets).toEqual([])
  app.config.origin = 'https://workspace.test'
  expect(await status()).toEqual({ local: false, welcome: false, profiles: [] })
  await owner.call('/api/chatgpt/start', {}, 403)
  await owner.call('/api/chatgpt/models', { id: first.id }, 403)
})

it('套餐模型目录、显式发送、多轮 SSE、用量和异常终止均不泄露内容或重放', async () => {
  const { id } = await connect()
  expect(await owner.call('/api/chatgpt/models', { id })).toEqual({
    models: [
      { slug: 'test-model', name: '示例模型' },
      { slug: 'second-model', name: '第二个模型' },
    ],
  })
  expect((await chat(id, 'test', { confirm: false })).status).toBe(400)
  expect((await chat(id, 'test', { temperature: 1 })).status).toBe(400)
  expect((await chat(id, 'test', { input: [{ role: 'system', content: 'test' }] })).status).toBe(
    400,
  )
  expect(app.plan.inputs).toEqual([])
  const input = [
    { role: 'user', content: 'private-prompt' },
    { role: 'assistant', content: 'prior answer' },
    { role: 'user', content: 'next prompt' },
  ]
  const result = await chat(id, '', { input })
  expect(result.status).toBe(200)
  expect(
    result.body
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line)),
  ).toEqual([{ text: '你好，' }, { text: '这是一条本机测试回答。' }, { done: true }])
  expect(app.plan.inputs).toEqual([{ model: 'test-model', input, stream: true, store: false }])
  expect(app.plan.direct).toEqual([
    '/api/accounts/oauth/token',
    '/.well-known/jwks.json',
    '/v1/models',
    '/v1/responses',
  ])
  expect(app.plan.proxied).toEqual([])
  const workspace = await owner.state()
  expect(workspace.history).toMatchObject([
    {
      task: 'ChatGPT 对话',
      keyName: 'ChatGPT 套餐',
      cost: null,
      status: 200,
      input: 12,
      output: 5,
      cached: 2,
    },
  ])
  expect(JSON.stringify(workspace)).not.toMatch(
    /private-prompt|本机测试回答|prior answer|person@example|fixture-access/,
  )
  const limited = await chat(id, 'limited')
  expect(limited.status).toBe(429)
  expect(limited.body).toContain('subscription_sharing_usage_limit_exceeded')
  expect(limited.body).toContain('req-test')
  expect(limited.body).not.toContain('private-upstream-error')
  for (const [prompt, code] of [
    ['fail', 429],
    ['cut', 502],
    ['short', 502],
  ] as const) {
    const { body } = await chat(id, prompt)
    expect(body).not.toContain('private-upstream-error')
    expect(JSON.parse(body.trim().split('\n').at(-1)!)).toMatchObject({ error: { status: code } })
    expect(body).not.toContain('"done":true')
  }
  expect(app.plan.inputs).toHaveLength(5)
  expect((await owner.state()).history.map((h) => h.status)).toEqual([502, 502, 429, 429, 200])
  expect(app.targets).toEqual([])
})

it('并发轮换只用一次续期令牌，暂时故障保留连接，失效后清除凭据，撤销失败提示用户', async () => {
  const { id } = await connect('refresh')
  app.plan.refreshError = 'unavailable'
  await owner.call('/api/chatgpt/models', { id }, 502)
  expect((await status()).profiles[0].status).toBe('ready')
  app.plan.refreshError = ''
  await Promise.all(Array.from({ length: 4 }, () => owner.call('/api/chatgpt/models', { id })))
  expect(app.plan.refresh).toBe(2)
  await app.restart()
  await owner.call('/api/chatgpt/models', { id })
  expect(app.plan.refresh).toBe(2)
  app.plan.revokeError = true
  expect(await owner.call('/api/chatgpt/signout', { id })).toEqual({ revoked: false })
  expect(app.plan.revoke).toBe(2)
  expect((await status()).profiles[0].status).toBe('signed_out')
  await connect('refresh', { id })
  app.plan.refreshError = 'invalid_grant'
  await owner.call('/api/chatgpt/models', { id }, 401)
  expect((await status()).profiles[0].status).toBe('signed_out')
  await connect('success', { id })
  app.plan.wrongDiscovery = true
  expect(await owner.call('/api/chatgpt/forget', { id })).toEqual({ revoked: false })
  expect(app.plan.revoke).toBe(2)
  expect((await status()).profiles).toEqual([])
})

it('终端仅可用一次性配对，拒绝浏览器直接取码和跨权限操作，登出后失效', async () => {
  const { id } = await connect()
  function terminal(name: string, token?: string, extra: Record<string, string> = {}) {
    return fetch(app.base + '/api/chatgpt/terminal/' + name, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-RouterAPI': '1',
        ...extra,
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
      body: '{}',
    })
  }
  expect((await terminal('open', undefined, { origin: app.base })).status).toBe(403)
  expect((await terminal('open', undefined, { cookie: owner.cookie() })).status).toBe(403)
  const { code, token } = await (await terminal('open')).json()
  expect((await terminal('models', token)).status).toBe(403)
  expect((await terminal('models', 'incorrect')).status).toBe(401)
  await owner.call('/api/chatgpt/pair', { id, code })
  await owner.call('/api/chatgpt/pair', { id, code }, 400)
  expect((await terminal('models', token)).status).toBe(200)
  expect((await terminal('start', token)).status).toBe(404)
  const state = await status()
  expect(state.terminalUntil).toBeGreaterThan(Date.now())
  expect(JSON.stringify(state)).not.toContain(token)
  const second = await (await terminal('open')).json()
  await owner.call('/api/chatgpt/pair', { id, code: second.code })
  expect((await terminal('models', token)).status).toBe(401)
  await owner.call('/api/logout', {})
  expect((await terminal('models', second.token)).status).toBe(401)
  expect(app.plan.models).toBe(1)
})

it('另一个窗口在撤销期间切换账号，移除完成后保留新选择', async () => {
  await connect()
  const next = await connect()
  const removed = await connect()
  let release!: () => void
  app.plan.revokeWait = new Promise<void>((resolve) => {
    release = resolve
  })
  const operation = owner.call('/api/chatgpt/forget', { id: removed.id })
  try {
    await vi.waitFor(() => expect(app.plan.revoke).toBe(1))
    await owner.call('/api/chatgpt/select', { id: next.id })
  } finally {
    release()
  }
  expect(await operation).toEqual({ revoked: true })
  const result = await status()
  expect(result.profiles).toHaveLength(2)
  expect(result.profiles.filter((p: { active: boolean }) => p.active)).toEqual([next])
  await owner.call('/api/chatgpt/models', { id: next.id })
})
