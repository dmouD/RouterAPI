import { afterEach, expect, test, vi } from 'vitest'
import { ApiError, apiRequest } from '../../src/lib/api'

afterEach(() => {
  vi.unstubAllGlobals()
})

test('控制面请求使用 cors 模式以在 no-referrer 页面下保留真实 Origin，同时限定同源凭据与禁止重定向', async () => {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), init })
      return new Response('{}', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }),
  )

  await apiRequest('login', { email: 'user@example.org', password: 'demo-password' })
  await apiRequest('session?view=summary')

  expect(calls[0]).toMatchObject({
    url: '/api/login',
    init: {
      method: 'POST',
      mode: 'cors',
      credentials: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-RouterAPI': '1' },
    },
  })
  expect(calls[1]).toMatchObject({
    url: '/api/session?view=summary',
    init: {
      method: 'GET',
      mode: 'cors',
      credentials: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      headers: undefined,
      body: undefined,
    },
  })
})

test('接口错误响应解析服务端错误消息，非 JSON 响应回退为状态码提示', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: '来源不匹配' } }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(new Response('Bad Gateway', { status: 502 })),
  )

  await expect(apiRequest('login', { email: 'user@example.org' })).rejects.toEqual(
    new ApiError(403, '来源不匹配'),
  )
  await expect(apiRequest('session')).rejects.toEqual(new ApiError(502, '请求失败，HTTP 502'))
})
