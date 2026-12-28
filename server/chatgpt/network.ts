import { Readable } from 'node:stream'
import { Problem, requireThat, type Config } from '../config.ts'
import { isEgressLease } from '../proxy/types.ts'
import { proxyRequest, type ProxyTarget } from '../transport.ts'
import { safeSessionId, safeTurnState } from './inference.ts'
import { issuer, resource, type PlanFetch } from './oauth.ts'

// 只接收套餐客户端生成的请求。代理只决定出口，不能修改目的地或转发浏览器请求头。
const endpoints = new Map([
  [issuer + '/.well-known/jwks.json', 'GET'],
  [issuer + '/.well-known/openid-configuration', 'GET'],
  [issuer + '/api/accounts/oauth/token', 'POST'],
  [issuer + '/api/accounts/oauth/revoke', 'POST'],
  [resource + '/models', 'GET'],
  [resource + '/responses', 'POST'],
])

export function proxyFetch(config: Config, line: ProxyTarget): PlanFetch {
  const lease = isEgressLease(line) ? line : undefined
  let released = false
  const release = () => {
    if (released) return
    released = true
    lease?.release()
  }
  return async (url, init) => {
    try {
      const method = init.method ?? 'GET'
      requireThat(
        endpoints.get(url) === method && init.redirect === 'error',
        500,
        '不支持此套餐上游请求',
      )
      const isResponses = url === resource + '/responses' && method === 'POST'
      const headers: Record<string, string> = {}
      const source = new Headers(init.headers)
      for (const name of ['accept', 'authorization', 'content-type']) {
        const value = source.get(name)
        if (value) headers[name] = value
      }
      if (isResponses) {
        const sessionId = safeSessionId(source.get('session-id'))
        if (sessionId) headers['session-id'] = sessionId
        const threadId = safeSessionId(source.get('thread-id'))
        if (threadId) headers['thread-id'] = threadId
        const turnState = safeTurnState(source.get('x-codex-turn-state'))
        if (turnState) headers['x-codex-turn-state'] = turnState
      }
      let body: Buffer | undefined
      if (method === 'POST') {
        requireThat(
          typeof init.body === 'string' || init.body instanceof URLSearchParams,
          500,
          '不支持此套餐请求格式',
        )
        body = Buffer.from(init.body.toString())
      }
      const res = await proxyRequest(config, line, url, {
        headers,
        body,
        signal: init.signal ?? undefined,
      })
      res.once('close', release)
      const status = res.statusCode ?? 502
      if (status >= 300 && status < 400) {
        res.destroy()
        release()
        throw new Problem(502, '已阻止套餐上游重定向')
      }
      const responseHeaders = new Headers()
      for (const name of ['content-type', 'x-request-id']) {
        const raw = res.headers[name]
        const value = Array.isArray(raw) ? raw[0] : raw
        if (typeof value === 'string') responseHeaders.set(name, value)
      }
      if (isResponses) {
        const turnState = safeTurnState(res.headers['x-codex-turn-state'])
        if (turnState) responseHeaders.set('x-codex-turn-state', turnState)
      }
      const empty = status === 204 || status === 205
      if (empty) res.resume()
      // 保留流式背压，取消读取时同时关闭代理连接。
      const stream = empty
        ? null
        : (Readable.toWeb(res, { strategy: { highWaterMark: 1 } }) as ReadableStream<Uint8Array>)
      return new Response(stream, { status, headers: responseHeaders })
    } catch (error) {
      release()
      throw error
    }
  }
}
