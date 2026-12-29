import * as z from 'zod/mini'
import { session, type Job } from './workspace.ts'

const errorResponse = z.object({ error: z.object({ message: z.string() }) })
export const secretValue = z.object({ value: z.string() })

export class ApiError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}
export function message(e: unknown) {
  return e instanceof ApiError ? e.message : '连接工作空间失败，请检查网络或服务是否运行。'
}

export async function apiRequest(
  path: string,
  body?: object,
  signal?: AbortSignal,
  keepalive = false,
) {
  // 页面设置了 Referrer-Policy: no-referrer；按 Fetch 规范，mode: 'same-origin' 的 POST 会使 Firefox 将 Origin 降级为 null，使用 cors 模式保留真实 Origin 且仍不发送 Referrer。
  const res = await fetch('/api/' + path, {
    signal,
    keepalive,
    method: body ? 'POST' : 'GET',
    mode: 'cors',
    credentials: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
    headers: body ? { 'Content-Type': 'application/json', 'X-RouterAPI': '1' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!res.ok) {
    const data: unknown = await res.json().catch(() => null)
    const result = errorResponse.safeParse(data)
    throw new ApiError(
      res.status,
      result.success ? result.data.error.message : '请求失败，HTTP ' + res.status,
    )
  }
  return res
}

async function request<T>(
  path: string,
  schema: z.ZodMiniType<T>,
  body?: object,
  signal?: AbortSignal,
) {
  const res = await apiRequest(path, body, signal)
  const data: unknown = await res.json().catch(() => null)
  const result = schema.safeParse(data)
  if (!result.success) throw new ApiError(502, '工作空间返回了无效数据，请检查服务版本')
  return result.data
}

export function getSession(pathname: string, signal: AbortSignal) {
  const path = pathname.replace(/\/$/, '').toLowerCase()
  const view = path === '/usage' ? 'usage' : path === '/iq-test' ? 'tests' : 'summary'
  return request('session?view=' + view, session, undefined, signal)
}
export function post<T>(
  path: string,
  body: object,
  schema: z.ZodMiniType<T>,
  signal?: AbortSignal,
) {
  return request(path, schema, body, signal)
}
export function submit(path: string, body: object = {}) {
  return post(path, body, z.object({}))
}
export function runBenchmark(job: Job) {
  return post('tests/run', { ...job, confirm: true }, z.object({ id: z.string() }))
}
