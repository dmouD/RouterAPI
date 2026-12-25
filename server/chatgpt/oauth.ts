import { createHash } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'
import { createRemoteJWKSet, customFetch, jwtVerify } from 'jose'
import { z } from 'zod'
import { grantCode, requestId, type GrantDiagnostic } from '../../src/lib/grant.ts'
import { Problem, requireThat } from '../config.ts'
import { random } from '../store.ts'

// 个人本机客户端的固定端点与 API Key 网关的可配置上游相互独立。
export const issuer = 'https://auth.openai.com'
export const resource = 'https://api.openai.com/v1'
const tokenEndpoint = issuer + '/api/accounts/oauth/token'
const registration = 'dynamic_agent_client'
const permission = 'chatgpt.tokens.use.direct'
const scope = 'openid profile email offline_access resource.invoke ' + permission
export type PlanFetch = (url: string, init: RequestInit) => Promise<Response>
export const directFetch: PlanFetch = (url, init) => fetch(url, init)

const secret = z.string().min(1).max(32768)
const reply = z.object({
  access_token: secret,
  refresh_token: secret.optional(),
  id_token: secret.optional(),
  token_type: z.string().regex(/^bearer$/i),
  expires_in: z.number().int().positive(),
  scope: z.string().max(4096).optional(),
})
const client = z.string().regex(/^[A-Za-z0-9_.:-]{1,512}$/)
export const credentials = z.object({
  clientId: client,
  subject: z.string().trim().min(1).max(1024),
  email: z.string().max(320),
  tokens: z
    .object({
      access: secret,
      refresh: secret.optional(),
      idToken: secret,
      scopes: z.array(z.string()),
      expires: z.number(),
    })
    .nullable(),
})
export type Credentials = z.infer<typeof credentials>
export function enabled(profile: Credentials) {
  return (
    !!profile.tokens?.scopes.includes(permission) &&
    profile.tokens.scopes.includes('resource.invoke')
  )
}

export function prepare(
  hostId: string,
  redirectUri: string,
  saved?: Credentials,
  retryId?: string,
) {
  const state = random()
  const nonce = random()
  const verifier = random()
  const clientId = saved?.clientId ?? retryId
  const url = new URL('/api/accounts/authorize', issuer)
  url.search = new URLSearchParams({
    client_id: clientId ?? registration,
    ext_agent_host_id: hostId,
    response_type: 'code',
    redirect_uri: redirectUri,
    scope,
    resource,
    state,
    nonce,
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  }).toString()
  if (!clientId) url.searchParams.set('agent_name_hint', 'RouterAPI')
  if (saved?.tokens) {
    url.searchParams.set('id_token_hint', saved.tokens.idToken)
    if (!enabled(saved)) url.searchParams.set('prompt', 'consent')
  }
  return { url, redirectUri, clientId, nonce, state, verifier }
}
export type Attempt = ReturnType<typeof prepare>
export function readCallback(query: URLSearchParams, attempt: Attempt) {
  requireThat(
    query.getAll('state').length === 1 && query.get('state') === attempt.state,
    400,
    '授权状态不匹配',
  )
  for (const name of ['error', 'code', 'client_id', 'iss']) {
    requireThat(query.getAll(name).length <= 1, 400, '授权回调参数重复')
  }
  requireThat(!query.has('iss') || query.get('iss') === issuer, 400, '授权来源不匹配')
  if (query.has('error')) {
    if (query.get('error') === 'access_denied') return null
    throw new Problem(400, '授权未完成，请在 OpenAI 核对账号与权限')
  }
  const clientId = query.get('client_id') ?? attempt.clientId
  const code = query.get('code')
  requireThat(
    clientId &&
      clientId !== registration &&
      client.safeParse(clientId).success &&
      (!attempt.clientId || clientId === attempt.clientId),
    400,
    '客户端注册信息无效',
  )
  requireThat(code && code.length <= 8192, 400, '授权未返回有效结果')
  return { code, clientId }
}

export class ExpiredGrant extends Problem {
  constructor() {
    super(401, '此授权已失效，请重新连接 ChatGPT')
  }
}
export class RejectedCode extends Problem {
  readonly detail: Omit<GrantDiagnostic, 'registration'>
  constructor(reason: GrantDiagnostic['code'], response: Response) {
    super(
      400,
      'OpenAI 未接受本次授权码（' +
        reason +
        '）。请在这里重新生成授权链接，选择同一个 ChatGPT 账号和工作区。',
    )
    this.detail = {
      code: reason,
      at: Date.now(),
      status: response.status,
      requestId: requestId.safeParse(response.headers.get('x-request-id')).data,
    }
  }
}

export class PlanOAuth {
  private network: PlanFetch
  private keys: ReturnType<typeof createRemoteJWKSet>
  constructor(network: PlanFetch = directFetch) {
    this.network = network
    this.keys = createRemoteJWKSet(new URL('/.well-known/jwks.json', issuer), {
      [customFetch]: (url, options) => network(url, { ...options, redirect: 'error' }),
    })
  }

  private async verify(token: string, clientId: string, nonce?: string) {
    try {
      const { payload, protectedHeader } = await jwtVerify(token, this.keys, {
        issuer,
        audience: clientId,
        algorithms: ['RS256'],
        clockTolerance: 5,
        requiredClaims: ['sub', 'exp', 'iat', ...(nonce ? ['nonce'] : [])],
      })
      if (
        !protectedHeader.kid?.trim() ||
        !payload.sub?.trim() ||
        !payload.iat ||
        payload.iat > Date.now() / 1000 + 5 ||
        (nonce && payload.nonce !== nonce) ||
        (payload.azp !== undefined && payload.azp !== clientId) ||
        (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== clientId)
      ) {
        throw Error()
      }
      const email =
        typeof payload.email === 'string' && payload.email_verified !== false ? payload.email : ''
      return { subject: payload.sub, email }
    } catch {
      throw new Problem(502, '无法验证 OpenAI 身份，请核对本机时间和网络后重试')
    }
  }

  private async grant(fields: Record<string, string>) {
    const result = await this.network(tokenEndpoint, {
      method: 'POST',
      body: new URLSearchParams({ ...fields, resource }),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    }).catch((error) => {
      if (error instanceof Problem && [409, 502].includes(error.status)) throw error
      throw new Problem(502, '无法连接 OpenAI 授权服务，请稍后重试')
    })
    const data: unknown = await result.json().catch(() => null)
    if (!result.ok) {
      const reason = z.object({ error: z.string() }).safeParse(data).data?.error
      const rejection = grantCode.safeParse(reason)
      if (result.status >= 400 && result.status < 500 && rejection.success) {
        // 只展示白名单内的错误码，不转发上游响应或错误详情。
        if (fields.grant_type === 'authorization_code')
          throw new RejectedCode(rejection.data, result)
        throw new ExpiredGrant()
      }
      throw new Problem(
        502,
        reason === 'invalid_client'
          ? 'OpenAI 未接受此客户端注册，请检查授权配置'
          : 'OpenAI 暂未完成授权，请稍后再试',
      )
    }
    const parsed = reply.safeParse(data)
    requireThat(parsed.success, 502, 'OpenAI 授权响应不完整')
    return parsed.data
  }

  async exchange(attempt: Attempt, result: { code: string; clientId: string }) {
    const { clientId, code } = result
    const data = await this.grant({
      grant_type: 'authorization_code',
      client_id: clientId,
      code,
      redirect_uri: attempt.redirectUri,
      code_verifier: attempt.verifier,
    })
    requireThat(data.id_token && data.scope, 502, '授权响应缺少身份或权限信息')
    const identity = await this.verify(data.id_token, clientId, attempt.nonce)
    const scopes = data.scope.split(/\s+/).filter(Boolean)
    requireThat(
      !scopes.includes('offline_access') || data.refresh_token,
      502,
      '授权响应缺少续期凭据',
    )
    return credentials.parse({
      clientId,
      ...identity,
      tokens: {
        access: data.access_token,
        refresh: data.refresh_token,
        idToken: data.id_token,
        expires: Date.now() + data.expires_in * 1000,
        scopes,
      },
    })
  }

  async renew(saved: Credentials): Promise<Credentials> {
    const prior = saved.tokens
    if (!prior?.refresh) throw new ExpiredGrant()
    const data = await this.grant({
      grant_type: 'refresh_token',
      client_id: saved.clientId,
      refresh_token: prior.refresh,
    })
    requireThat(data.refresh_token, 502, '续期响应不完整，请重新连接 ChatGPT')
    let email = saved.email
    if (data.id_token) {
      const identity = await this.verify(data.id_token, saved.clientId)
      requireThat(identity.subject === saved.subject, 502, '续期返回了不同的账号')
      email = identity.email || email
    }
    return {
      ...saved,
      email,
      tokens: {
        access: data.access_token,
        refresh: data.refresh_token,
        idToken: data.id_token ?? prior.idToken,
        expires: Date.now() + data.expires_in * 1000,
        scopes: data.scope?.split(/\s+/).filter(Boolean) ?? prior.scopes,
      },
    }
  }

  async revoke(saved: Credentials) {
    const token = saved.tokens?.refresh
    if (!token) return false
    const endpoint = issuer + '/api/accounts/oauth/revoke'
    for (let i = 0; i < 2; i++) {
      if (i) await pause(400)
      try {
        const opts = { redirect: 'error', signal: AbortSignal.timeout(5000) } as const
        const discovery = await this.network(issuer + '/.well-known/openid-configuration', opts)
        if (discovery.status >= 500) continue
        if (
          !discovery.ok ||
          !z
            .object({ issuer: z.literal(issuer), revocation_endpoint: z.literal(endpoint) })
            .safeParse(await discovery.json()).success
        )
          return false
        const res = await this.network(endpoint, {
          ...opts,
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            token,
            token_type_hint: 'refresh_token',
            client_id: saved.clientId,
          }),
        })
        await res.body?.cancel()
        if (res.status < 500) return res.status === 200
      } catch (error) {
        if (error instanceof Problem && error.status < 500) return false
        /* 最多重试一次，避免退出时持续阻塞。 */
      }
    }
    return false
  }
}
