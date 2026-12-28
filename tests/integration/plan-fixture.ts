import { createHash, randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Writable } from 'node:stream'
import { generateKeyPair, exportJWK, SignJWT } from 'jose'
import type { PlanFetch } from '../../server/chatgpt/oauth.ts'

const issuer = 'https://auth.openai.com'
const api = 'https://api.openai.com/v1'
export const planHosts = [new URL(issuer).hostname, new URL(api).hostname]
const scopes = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct'
export function simulatedCallback(url: URL, mode = 'success', issued = 'oaiapp_' + randomUUID()) {
  const q = url.searchParams
  const callback = new URL(q.get('redirect_uri')!)
  const initial = q.get('client_id') === 'dynamic_agent_client'
  const clientId = initial ? issued : q.get('client_id')
  callback.searchParams.set('state', q.get('state')!)
  callback.searchParams.set('iss', issuer)
  if (mode === 'denied') {
    callback.searchParams.set('error', 'access_denied')
    return callback
  }
  if (initial) callback.searchParams.set('client_id', issued)
  const fakeCode = {
    uri: callback.origin + callback.pathname,
    nonce: q.get('nonce'),
    challenge: q.get('code_challenge'),
    clientId,
    mode,
  }
  callback.searchParams.set('code', Buffer.from(JSON.stringify(fakeCode)).toString('base64url'))
  callback.searchParams.set('scope', scopes)
  return callback
}

export function planFixture() {
  let keys: ReturnType<typeof generateKeyPair> | undefined
  const keyPair = () => (keys ??= generateKeyPair('RS256'))
  const sessions = new Map<string, string>()
  const access = new Set<string>()
  const stats = {
    direct: [] as string[],
    proxied: [] as string[],
    exchange: 0,
    exchangeWait: undefined as Promise<void> | undefined,
    refresh: 0,
    revoke: 0,
    models: 0,
    modelsWait: undefined as Promise<void> | undefined,
    quality: 'match',
    inputs: [] as unknown[],
    headers: [] as Record<string, string>[],
    turnState: '',
    respond: undefined as ((payload: Record<string, unknown>) => Response) | undefined,
    limitCount: 0,
    refreshError: '',
    revokeWait: undefined as Promise<void> | undefined,
    revokeError: false,
    wrongDiscovery: false,
  }
  const network: PlanFetch = async (url, init) => {
    if (init.redirect !== 'error') throw Error('不允许跟随重定向')
    const body = new URLSearchParams(
      init.body instanceof URLSearchParams ? init.body.toString() : '',
    )
    const bad = (error: string, status = 400) => Response.json({ error }, { status })
    if (url === issuer + '/.well-known/jwks.json') {
      const jwk = await exportJWK((await keyPair()).publicKey)
      return Response.json({ keys: [{ ...jwk, kid: 'fixture', alg: 'RS256', use: 'sig' }] })
    }
    if (url === issuer + '/.well-known/openid-configuration') {
      return Response.json({
        issuer,
        revocation_endpoint: stats.wrongDiscovery
          ? 'https://other.test/revoke'
          : issuer + '/api/accounts/oauth/revoke',
      })
    }
    const clientId = body.get('client_id') ?? ''
    if (url === issuer + '/api/accounts/oauth/revoke') {
      stats.revoke++
      await stats.revokeWait
      if (stats.revokeError) return bad('unavailable', 503)
      const token = body.get('token') ?? ''
      if (body.get('token_type_hint') !== 'refresh_token' || sessions.get(token) !== clientId)
        return bad('invalid_client')
      sessions.delete(token)
      return new Response(null, { status: 200 })
    }
    if (url === issuer + '/api/accounts/oauth/token') {
      if (
        init.method !== 'POST' ||
        new Headers(init.headers).get('accept') !== 'application/json' ||
        !new Headers(init.headers)
          .get('content-type')
          ?.startsWith('application/x-www-form-urlencoded') ||
        body.get('resource') !== api ||
        !clientId.startsWith('oaiapp_') ||
        body.has('client_secret')
      )
        return bad('invalid_client')
      const newTokens = () => {
        const id = randomUUID()
        sessions.set('fixture-renew-' + id, clientId)
        access.add('fixture-access-' + id)
        return {
          access_token: 'fixture-access-' + id,
          refresh_token: 'fixture-renew-' + id,
          token_type: 'Bearer',
          expires_in: 3600,
        }
      }
      if (body.get('grant_type') === 'refresh_token') {
        stats.refresh++
        if (stats.refreshError)
          return bad(stats.refreshError, stats.refreshError === 'unavailable' ? 503 : 400)
        const token = body.get('refresh_token') ?? ''
        if (body.has('scope') || sessions.get(token) !== clientId) return bad('invalid_grant')
        sessions.delete(token)
        return Response.json(newTokens())
      }
      stats.exchange++
      await stats.exchangeWait
      const {
        challenge,
        nonce,
        uri,
        clientId: issued,
        mode,
      } = JSON.parse(Buffer.from(body.get('code') ?? '', 'base64url').toString())
      if (mode === 'unexpected-error')
        return Response.json(
          { error: 'private-upstream-error', error_description: 'private-upstream-detail' },
          { status: 400 },
        )
      if (
        body.get('grant_type') !== 'authorization_code' ||
        issued !== clientId ||
        uri !== body.get('redirect_uri') ||
        challenge !==
          createHash('sha256')
            .update(body.get('code_verifier') ?? '')
            .digest('base64url')
      )
        return bad('invalid_grant')
      if (mode === 'expired' || mode === 'unsafe-id')
        return Response.json(
          { error: 'invalid_grant', error_description: 'private-upstream-detail' },
          {
            status: 400,
            headers: {
              'x-request-id':
                mode === 'expired' ? 'req_0123456789abcdef0123456789abcdef' : 'private-upstream-id',
            },
          },
        )
      const key = mode === 'signature' ? await generateKeyPair('RS256') : await keyPair()
      const token = await new SignJWT({
        email: mode === 'second' ? 'second@example.org' : 'person@example.org',
        nonce: mode === 'nonce' ? 'wrong' : nonce,
      })
        .setProtectedHeader({ alg: 'RS256', kid: 'fixture' })
        .setIssuedAt()
        .setExpirationTime(mode === 'time' ? Math.floor(Date.now() / 1000) - 60 : '1h')
        .setIssuer(mode === 'issuer' ? 'https://other.test' : issuer)
        .setAudience(mode === 'audience' ? 'other' : clientId)
        .setSubject(mode === 'subject' || mode === 'second' ? 'another-person' : 'fixture-person')
        .sign(key.privateKey)
      return Response.json({
        ...newTokens(),
        scope: mode === 'identity' ? 'openid profile email' : scopes,
        expires_in: mode === 'refresh' ? 30 : 3600,
        id_token: token,
      })
    }
    const bearer = new Headers(init.headers).get('authorization') ?? ''
    if (!bearer.startsWith('Bearer ') || !access.has(bearer.slice(7)))
      return bad('invalid_token', 401)
    if (url === api + '/models') {
      stats.models++
      await stats.modelsWait
      return Response.json({
        models: [
          { slug: 'hidden', visibility: 'hide', display_name: 'Hidden' },
          { slug: 'test-model', visibility: 'list', display_name: '示例模型' },
          { slug: 'second-model', visibility: 'list', display_name: '第二个模型' },
        ],
      })
    }
    if (url === api + '/responses') {
      const payload = JSON.parse(String(init.body))
      stats.inputs.push(payload)
      stats.headers.push(Object.fromEntries(new Headers(init.headers).entries()))
      if (stats.respond) return stats.respond(payload)
      const unsupportedItem = Array.isArray(payload.input)
        ? payload.input.find(
            (item: { type?: string }) =>
              item?.type === 'agent_message' ||
              item?.type === 'local_shell_call' ||
              item?.type === 'configuration_update',
          )
        : undefined
      if (unsupportedItem) {
        return Response.json(
          {
            error: {
              code: 'subscription_sharing_unsupported_capability',
              param: 'input',
              message: 'private-upstream-capability-detail',
            },
          },
          { status: 400, headers: { 'x-request-id': 'req-cap' } },
        )
      }
      const last = payload.input.at(-1).content
      const error = {
        code: 'subscription_sharing_usage_limit_exceeded',
        message: 'private-upstream-error',
      }
      const marker =
        /^Reply with exactly this string and no other text: (ready-[a-f0-9]{12})$/.exec(last)?.[1]
      if (
        last === 'limited' ||
        (marker && stats.quality === 'limited') ||
        (stats.limitCount > 0 && stats.limitCount--)
      )
        return Response.json({ error }, { status: 429, headers: { 'x-request-id': 'req-test' } })
      const usage = {
        input_tokens: 12,
        output_tokens: 5,
        input_tokens_details: { cached_tokens: 2 },
      }
      const completed = {
        type: 'response.completed',
        response: {
          id: 'resp_' + randomUUID(),
          object: 'response',
          model: payload.model,
          status: 'completed',
          usage,
          output: [
            {
              type: 'message',
              role: 'assistant',
              content: [{ type: 'output_text', text: marker || '你好，这是一条本机测试回答。' }],
            },
          ],
          private: 'private-response-extra',
        },
      }
      const events: unknown[] = [
        { type: 'response.output_text.delta', delta: '你好，' },
        { type: 'response.output_text.delta', delta: '这是一条本机测试回答。' },
      ]
      if (marker && stats.quality === 'match') {
        events.splice(
          0,
          2,
          { type: 'response.output_text.delta', delta: marker.slice(0, 6) },
          { type: 'response.output_text.delta', delta: marker.slice(6) },
        )
      }
      if (last === 'fail')
        events.push({ type: 'response.failed', response: { status: 'failed', error } })
      else if (last === 'short') events.push({ type: 'response.incomplete' })
      else if (last !== 'cut' && last !== 'stall') events.push(completed)
      const bytes = new TextEncoder().encode(
        events.map((e) => 'data: ' + JSON.stringify(e) + '\r\n\r\n').join(''),
      )
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(bytes.slice(0, 53))
            controller.enqueue(bytes.slice(53))
            if (last === 'stall')
              init.signal?.addEventListener('abort', () => controller.error(new Error('stopped')), {
                once: true,
              })
            else controller.close()
          },
        }),
        {
          headers: {
            'Content-Type': 'text/event-stream',
            ...(stats.turnState ? { 'x-codex-turn-state': stats.turnState } : {}),
          },
        },
      )
    }
    throw Error('发现未声明的网络请求')
  }
  const direct: PlanFetch = (url, init) => {
    stats.direct.push(new URL(url).pathname)
    return network(url, init)
  }
  // 代理流量必须先经过本机 SOCKS 和 TLS，再交给同一个模拟供应商。只记录路径。
  async function serve(req: IncomingMessage, res: ServerResponse) {
    const controller = new AbortController()
    res.once('close', () => controller.abort())
    const url = new URL('https://' + req.headers.host + req.url)
    stats.proxied.push(url.pathname)
    const headers = new Headers()
    for (const [name, values] of Object.entries(req.headersDistinct))
      for (const value of values ?? []) headers.append(name, value)
    let text = ''
    req.setEncoding('utf8')
    for await (const chunk of req) text += chunk
    const response = await network(url.href, {
      method: req.method,
      headers,
      body: headers.get('content-type')?.startsWith('application/x-www-form-urlencoded')
        ? new URLSearchParams(text)
        : text || undefined,
      signal: controller.signal,
      redirect: 'error',
    })
    res.writeHead(response.status, Object.fromEntries(response.headers))
    if (response.body) await response.body.pipeTo(Writable.toWeb(res))
    else res.end()
  }
  return { stats, direct, serve }
}
