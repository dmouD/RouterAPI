import { EventSourceParserStream } from 'eventsource-parser/stream'
import { z } from 'zod'
import { limits, modelField, Problem, requireThat } from '../config.ts'
import { textContent } from '../meter.ts'
import { reportedFailure } from '../upstream-outcome.ts'
import { resource, type PlanFetch } from './oauth.ts'

const catalog = z.object({
  models: z.array(
    z.object({
      visibility: z.string().optional(),
      slug: z.string(),
      display_name: z.string().nullish(),
    }),
  ),
})
const message = z.strictObject({
  role: z.enum(['user', 'assistant']),
  content: z.string().min(1).max(128000),
})
export const chatInput = z.strictObject({
  model: modelField,
  input: z
    .array(message)
    .min(1)
    .max(81)
    .refine(
      (turns) =>
        turns.length % 2 === 1 && turns.every((t, i) => t.role === (i % 2 ? 'assistant' : 'user')),
    ),
  confirm: z.literal(true),
})
export type ChatInput = z.infer<typeof chatInput>
const responseObject = z
  .object({ status: z.string().optional(), error: z.unknown().optional() })
  .passthrough()
const event = z
  .object({
    type: z.string().regex(/^[a-z0-9_.-]{1,128}$/i),
    delta: z.unknown().optional(),
    response: responseObject.optional(),
  })
  .passthrough()
export type PlanEvent = z.infer<typeof event>
const problems: Record<string, [number, string]> = {
  subscription_sharing_user_not_eligible: [
    403,
    '此账号或工作区暂时无法在 RouterAPI 使用 ChatGPT 套餐。',
  ],
  subscription_sharing_usage_limit_exceeded: [
    429,
    '已达到 ChatGPT 套餐或应用限额，请在 ChatGPT 中管理用量。',
  ],
  subscription_sharing_usage_unavailable: [503, '暂时无法检查 ChatGPT 用量，请稍后再试。'],
  subscription_sharing_user_unavailable: [503, '暂时无法读取 ChatGPT 工作区，请稍后再试。'],
  subscription_sharing_unsupported_capability: [400, '当前套餐不支持这项请求，请调整模型或输入。'],
  subscription_sharing_route_not_supported: [403, '此接口暂不支持使用 ChatGPT 套餐。'],
  subscription_sharing_invalid_user: [401, '无法确认套餐所属账号，请检查授权。'],
  chatpass_v2_scope_not_authorized: [403, '此账号未授予所需的套餐权限。'],
  chatpass_v2_invalid_authorization_context: [
    403,
    '当前授权无法使用套餐，请检查所选账号和工作区。',
  ],
}
const standard: Record<number, string> = {
  400: '请检查所选模型及对话内容。',
  401: '请核对所选账号及 ChatGPT 授权。',
  403: '当前账号、工作区或地区不支持此请求。',
  429: '请求受限，请查看 ChatGPT 用量并稍后再试。',
  503: 'ChatGPT 套餐服务暂时不可用，请稍后再试。',
}
const errorField = z.object({ code: z.string().nullish(), param: z.string().nullish() })
export class PlanError extends Problem {
  code?: string
  param?: string
  requestId?: string
}
function upstreamError(response: Response, data: unknown) {
  const detail =
    z.object({ error: errorField }).safeParse(data).data?.error ?? errorField.safeParse(data).data
  const code = detail?.code ?? ''
  const info = Object.hasOwn(problems, code) ? problems[code] : undefined
  const status = response.ok ? (info?.[0] ?? 502) : response.status
  const reason = info?.[1] ?? standard[status] ?? 'OpenAI 未完成此请求，请稍后再试。'
  const rawRequestId = response.headers.get('x-request-id') ?? ''
  const rawParam = detail?.param ?? ''
  const param = /^[a-zA-Z0-9_.[\]-]{1,100}$/.test(rawParam) ? rawParam : undefined
  const requestId = /^[a-zA-Z0-9_-]{1,128}$/.test(rawRequestId) ? rawRequestId : undefined
  const diagnostic = [info && code, param, requestId].filter(Boolean).join(' · ')
  const error = new PlanError(status, reason + (diagnostic ? '（' + diagnostic + '）' : ''))
  if (info) error.code = code
  error.param = param
  error.requestId = requestId
  return error
}

const sessionIdPattern = /^[A-Za-z0-9_.:-]{1,128}$/
const turnStatePattern = /^[A-Za-z0-9+/=._:-]{1,2048}$/

export type PlanRoutingMeta = {
  sessionId?: string
  threadId?: string
  turnState?: string
  onResponseHeaders?: (headers: { turnState?: string }) => void
  onStatus?: (status: number) => void
}

function firstHeader(value: string | string[] | null | undefined): string {
  if (typeof value === 'string') return value.trim()
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0].trim()
  return ''
}

// 仅放行合规的缓存路由标识与轮内状态令牌，拒绝空白、换行或任意凭据头透传。
export function safeSessionId(value: string | string[] | null | undefined): string | undefined {
  const raw = firstHeader(value)
  return raw && sessionIdPattern.test(raw) ? raw : undefined
}

export function safeTurnState(value: string | string[] | null | undefined): string | undefined {
  const raw = firstHeader(value)
  return raw && turnStatePattern.test(raw) ? raw : undefined
}

async function send(
  network: PlanFetch,
  token: string,
  signal: AbortSignal,
  payload?: Record<string, unknown>,
  meta?: PlanRoutingMeta,
) {
  const headers = new Headers({
    Authorization: 'Bearer ' + token,
    Accept: payload ? 'text/event-stream' : 'application/json',
  })
  if (payload) {
    headers.set('Content-Type', 'application/json')
    const sessionId = safeSessionId(meta?.sessionId)
    if (sessionId) headers.set('session-id', sessionId)
    const threadId = safeSessionId(meta?.threadId)
    if (threadId) headers.set('thread-id', threadId)
    const turnState = safeTurnState(meta?.turnState)
    if (turnState) headers.set('x-codex-turn-state', turnState)
  }
  const response = await network(resource + (payload ? '/responses' : '/models'), {
    method: payload ? 'POST' : 'GET',
    headers,
    signal,
    redirect: 'error',
    body: payload ? JSON.stringify({ ...payload, store: false, stream: true }) : undefined,
  }).catch((error) => {
    if (error instanceof Problem && !signal.aborted && [409, 502].includes(error.status))
      throw error
    throw new Problem(
      signal.aborted ? 504 : 502,
      signal.aborted ? '请求已中止或超时' : '无法连接 OpenAI，请检查本机网络',
    )
  })
  meta?.onStatus?.(response.status)
  if (!response.ok) throw upstreamError(response, await response.json().catch(() => null))
  return response
}

export async function listModels(network: PlanFetch, token: string, signal: AbortSignal) {
  const response = await send(network, token, signal)
  const parsed = catalog.safeParse(await response.json().catch(() => null))
  requireThat(parsed.success, 502, '无法读取此账号的模型目录')
  const seen = new Set<string>()
  const models = []
  for (const item of parsed.data.models) {
    if (
      item.visibility !== 'list' ||
      !modelField.safeParse(item.slug).success ||
      seen.has(item.slug)
    )
      continue
    seen.add(item.slug)
    models.push({ slug: item.slug, name: item.display_name?.trim() || item.slug })
  }
  requireThat(models.length, 422, '此账号目前没有可用的套餐模型')
  return { models }
}

function safeMediaType(header: string | null) {
  const raw = header?.split(';')[0].trim().toLowerCase() ?? ''
  return /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(raw) ? raw : ''
}
function safeRequestId(response: Response) {
  const raw = response.headers.get('x-request-id') ?? ''
  return /^[a-zA-Z0-9_-]{1,128}$/.test(raw) ? raw : undefined
}
function nonStreamError(response: Response, media: string, note?: string) {
  const detail = [
    'HTTP ' + response.status,
    media || '无 Content-Type',
    note,
    safeRequestId(response),
  ]
    .filter(Boolean)
    .join(' · ')
  return new Problem(502, 'OpenAI 没有返回流式响应（' + detail + '）')
}
function firstNonSpaceByte(chunk: Uint8Array) {
  for (const byte of chunk) {
    if (byte !== 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d) return byte
  }
  return -1
}
async function readPrefix(
  reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>>,
  signal: AbortSignal,
) {
  const chunks: Uint8Array<ArrayBuffer>[] = []
  let size = 0
  while (true) {
    const { value, done } = await reader.read()
    signal.throwIfAborted()
    if (done) return { chunks, byte: -1 }
    if (!value.byteLength) continue
    chunks.push(value)
    size += value.byteLength
    const byte = firstNonSpaceByte(value)
    if (byte !== -1 || size >= 1024) return { chunks, byte }
  }
}
function prependChunks(
  prefix: Uint8Array<ArrayBuffer>[],
  reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>>,
): ReadableStream<Uint8Array<ArrayBuffer>> {
  let index = 0
  return new ReadableStream<Uint8Array<ArrayBuffer>>({
    async pull(controller) {
      if (index < prefix.length) {
        controller.enqueue(prefix[index++])
        return
      }
      const { value, done } = await reader.read()
      if (done) controller.close()
      else controller.enqueue(value)
    },
    cancel(reason) {
      return reader.cancel(reason)
    },
  })
}
async function readJsonFromReader(
  reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>>,
  signal: AbortSignal,
  initial: Uint8Array<ArrayBuffer>[] = [],
) {
  const chunks = [...initial]
  let size = initial.reduce((sum, item) => sum + item.byteLength, 0)
  try {
    requireThat(size <= limits.server, 502, 'OpenAI 响应超过大小限制')
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      signal.throwIfAborted()
      size += value.byteLength
      requireThat(size <= limits.server, 502, 'OpenAI 响应超过大小限制')
      chunks.push(value)
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } catch (e) {
    if (e instanceof Problem) throw e
    if (signal.aborted) throw new Problem(504, '请求已中止或超时')
    return null
  } finally {
    await reader.cancel().catch(() => {})
  }
}
async function handleJson(
  response: Response,
  data: unknown,
  media: string,
  write: (event: PlanEvent) => Promise<void>,
) {
  const parsed = responseObject.safeParse(data)
  if (parsed.success) {
    if (parsed.data.error || parsed.data.status === 'failed')
      throw upstreamError(response, parsed.data)
    if (parsed.data.status === 'incomplete')
      throw new Problem(
        502,
        '回答未完成，已停止接收。',
        reportedFailure(parsed.data) ?? 'incomplete',
      )
    if (parsed.data.status === 'completed') {
      await write({ type: 'response.completed', response: parsed.data })
      return parsed.data
    }
  }
  throw nonStreamError(response, media)
}

// 两个入口共用同一套校验，只有拿到 completed 事件（或完整 JSON completed 响应）才计为成功。
export async function responses(
  network: PlanFetch,
  token: string,
  signal: AbortSignal,
  payload: Record<string, unknown>,
  write: (event: PlanEvent) => Promise<void>,
  meta?: PlanRoutingMeta,
) {
  const response = await send(network, token, signal, payload, meta)
  meta?.onResponseHeaders?.({
    turnState: safeTurnState(response.headers.get('x-codex-turn-state')),
  })
  const media = safeMediaType(response.headers.get('content-type'))
  if (media === 'application/json') {
    if (!response.body) throw nonStreamError(response, media, '空响应体')
    const data = await readJsonFromReader(response.body.getReader(), signal)
    return await handleJson(response, data, media, write)
  }
  let body: ReadableStream<Uint8Array<ArrayBuffer>>
  if (media === '') {
    if (!response.body) throw nonStreamError(response, media, '空响应体')
    const reader = response.body.getReader()
    let prefix: { chunks: Uint8Array<ArrayBuffer>[]; byte: number }
    try {
      prefix = await readPrefix(reader, signal)
    } catch (e) {
      await reader.cancel().catch(() => {})
      if (e instanceof Problem) throw e
      throw new Problem(
        signal.aborted ? 504 : 502,
        signal.aborted ? '请求已中止或超时' : '回答传输中断，请重新发送。',
      )
    }
    if (!prefix.chunks.length) {
      await reader.cancel().catch(() => {})
      throw nonStreamError(response, media, '空响应体')
    }
    if (prefix.byte === 0x7b) {
      const data = await readJsonFromReader(reader, signal, prefix.chunks)
      return await handleJson(response, data, media, write)
    }
    body = prependChunks(prefix.chunks, reader)
  } else {
    if (!response.body || media !== 'text/event-stream') {
      await response.body?.cancel()
      throw nonStreamError(response, media)
    }
    body = response.body
  }
  const stream = body
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(new EventSourceParserStream({ maxBufferSize: 16 * 1024 * 1024 }))
    .getReader()
  let events = 0
  try {
    while (true) {
      const { value, done } = await stream.read()
      if (done || value.data === '[DONE]') break
      events++
      const data: unknown = JSON.parse(value.data)
      signal.throwIfAborted()
      const frame = event.parse(data)
      const { type, response: result } = frame
      if (type === 'response.completed') {
        requireThat(
          result && result.status === 'completed' && !result.error,
          502,
          '响应缺少有效的完成状态',
        )
        await write(frame)
        return result
      }
      if (type === 'response.failed' || type === 'error' || result?.error)
        throw upstreamError(response, result?.error ? result : data)
      if (type === 'response.incomplete')
        throw new Problem(502, '回答未完成，已停止接收。', reportedFailure(frame) ?? 'incomplete')
      if (type.startsWith('response.')) await write(frame)
    }
    if (!events && media === '') throw nonStreamError(response, media, '非 SSE 正文')
    throw new Problem(502, '连接中断，未收到完成事件。', 'stream_interrupted')
  } catch (e) {
    if (e instanceof Problem) throw e
    throw new Problem(
      signal.aborted ? 504 : 502,
      signal.aborted ? '请求已中止或超时' : '回答传输中断，请重新发送。',
      signal.aborted
        ? 'timeout'
        : e instanceof SyntaxError || e instanceof z.ZodError
          ? 'invalid_response'
          : 'stream_interrupted',
    )
  } finally {
    await stream.cancel().catch(() => {})
  }
}

// 网页和终端只显示文本，永远不执行模型返回的工具调用。
export async function respond(
  network: PlanFetch,
  token: string,
  signal: AbortSignal,
  payload: ChatInput,
  write: (delta: string) => Promise<void>,
) {
  let received = false
  const result = await responses(
    network,
    token,
    signal,
    { model: payload.model, input: payload.input },
    async ({ type, delta }) => {
      if (
        (type === 'response.output_text.delta' || type === 'response.refusal.delta') &&
        typeof delta === 'string' &&
        delta
      ) {
        await write(delta)
        received = true
      }
    },
  )
  if (!received) {
    const text = textContent(result)
    requireThat(text, 502, '此模型没有返回文本内容')
    await write(text)
  }
  return result
}
