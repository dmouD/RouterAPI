import { once } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createParser } from 'eventsource-parser'
import { z } from 'zod'
import { chatResult, chatUsage, finishReason, responseStart } from './chat-completions.ts'
import { limits, Problem, requireThat } from './config.ts'
import { id } from './store.ts'
import { reportedFailure } from './upstream-outcome.ts'
import type { GatewayAttempt } from './gateway-diagnostics.ts'

// 兼容上游会用 null 表示本次增量未提供该字段。序号仍必填，拼接后的完整调用由 chatResult 校验。
const calls = z.array(
  z.object({
    index: z.number().int().nonnegative(),
    id: z.string().nullish(),
    type: z.literal('function').nullish(),
    function: z.object({ name: z.string().nullish(), arguments: z.string().nullish() }).nullish(),
  }),
)
const chunk = z.object({
  choices: z
    .array(
      z.object({
        index: z.literal(0).optional(),
        finish_reason: finishReason.nullish(),
        delta: z.object({
          role: z.literal('assistant').nullish(),
          content: z.string().nullish(),
          refusal: z.string().nullish(),
          tool_calls: calls.nullish(),
        }),
      }),
    )
    .max(1),
  usage: z.unknown().optional(),
  error: z.never().optional(),
})
type Event = { type: string; sequence_number: number } & Record<string, unknown>
type Tool = { id: string; name: string; arguments: string }

async function* events(source: AsyncIterable<Uint8Array>) {
  const queue: string[] = []
  const parser = createParser({ maxBufferSize: limits.server, onEvent: (e) => queue.push(e.data) })
  const decoder = new TextDecoder('utf8', { fatal: true })
  let bytes = 0
  for await (const block of source) {
    bytes += block.byteLength
    requireThat(bytes <= limits.server, 502, '上游事件流过长')
    parser.feed(decoder.decode(block, { stream: true }))
    for (const data of queue) yield data
    queue.length = 0
  }
  parser.feed(decoder.decode() + '\n\n')
  yield* queue
}

// 普通文本实时转发。函数调用按 index 合并，直到上游确认结束后才向工具客户端交付完整参数。
export async function translateChatStream(
  source: AsyncIterable<Uint8Array>,
  model: string,
  send: (frame: Event) => Promise<void>,
  onUsage?: (value: NonNullable<ReturnType<typeof chatUsage>>) => void,
) {
  const start = responseStart(model)
  const messageId = 'msg_' + id()
  const message = {
    id: messageId,
    role: 'assistant',
    type: 'message',
    status: 'in_progress',
    content: [],
  }
  const tools = new Map<number, Tool>()
  const parts = { content: '', refusal: '' }
  const positions = new Map<keyof typeof parts, number>()
  let finish: z.infer<typeof finishReason> | undefined
  let usage: unknown
  let done = false
  let sequence = 0
  const emit = (type: string, fields: Record<string, unknown>) =>
    send({ type, sequence_number: sequence++, ...fields })
  for await (const data of events(source)) {
    if (data.trim() === '[DONE]') {
      done = true
      break
    }
    let raw: unknown
    try {
      raw = JSON.parse(data)
    } catch {
      throw new Problem(502, '上游流式数据格式错误')
    }
    const parsed = chunk.safeParse(raw)
    if (!parsed.success)
      throw new Problem(502, '上游返回无效的 Chat Completions 事件', reportedFailure(raw))
    if (!sequence) await emit('response.created', { response: start })
    if (parsed.data.usage != null) {
      const reported = chatUsage(parsed.data.usage)
      if (reported) {
        usage = parsed.data.usage
        onUsage?.(reported)
      }
    }
    const next = parsed.data.choices[0]
    if (!next) continue
    requireThat(!finish, 502, '上游在完成后继续输出')
    const { delta } = next
    for (const key of ['content', 'refusal'] as const) {
      const text = delta[key]
      if (!text) continue
      if (!positions.size)
        await emit('response.output_item.added', { output_index: 0, item: message })
      if (!positions.has(key)) {
        // 保持与最终消息的 content 下标一致。
        requireThat(key !== 'content' || !positions.has('refusal'), 502, '上游内容顺序异常')
        positions.set(key, positions.size)
        await emit('response.content_part.added', {
          item_id: messageId,
          output_index: 0,
          content_index: positions.get(key),
          part:
            key === 'content'
              ? { type: 'output_text', text: '', annotations: [] }
              : { type: 'refusal', refusal: '' },
        })
      }
      parts[key] += text
      await emit(key === 'content' ? 'response.output_text.delta' : 'response.refusal.delta', {
        output_index: 0,
        content_index: positions.get(key),
        item_id: messageId,
        delta: text,
        ...(key === 'content' && { logprobs: [] }),
      })
    }
    for (const piece of delta.tool_calls ?? []) {
      const call = tools.get(piece.index) ?? { id: '', name: '', arguments: '' }
      if (piece.id) {
        requireThat(!call.id || call.id === piece.id, 502, '上游函数调用编号变化')
        call.id = piece.id
      }
      call.name += piece.function?.name ?? ''
      call.arguments += piece.function?.arguments ?? ''
      tools.set(piece.index, call)
    }
    if (next.finish_reason) finish = next.finish_reason
  }
  requireThat(done && finish, 502, '上游连接中断，未收到完整的结束事件', 'stream_interrupted')
  const tool_calls = Array.from(tools)
    .sort(([a], [b]) => a - b)
    .map(([index, tool], i) => {
      requireThat(index === i, 502, '上游函数调用序号缺失')
      return {
        type: 'function',
        id: tool.id,
        function: { name: tool.name, arguments: tool.arguments },
      }
    })
  const result = chatResult(
    {
      choices: [{ finish_reason: finish, message: { role: 'assistant', ...parts, tool_calls } }],
      usage,
    },
    model,
    start,
    messageId,
  )
  for (const [output_index, item] of result.output.entries()) {
    const address = { output_index, item_id: item.id }
    if (item.type === 'message') {
      for (const [content_index, part] of item.content.entries()) {
        if (part.type === 'output_text')
          await emit('response.output_text.done', {
            ...address,
            content_index,
            text: part.text,
            logprobs: [],
          })
        else
          await emit('response.refusal.done', { ...address, content_index, refusal: part.refusal })
        await emit('response.content_part.done', { ...address, content_index, part })
      }
    } else {
      await emit('response.output_item.added', {
        output_index,
        item: { ...item, status: 'in_progress', arguments: '' },
      })
      if (item.arguments)
        await emit('response.function_call_arguments.delta', { ...address, delta: item.arguments })
      if (item.status === 'completed')
        await emit('response.function_call_arguments.done', {
          ...address,
          arguments: item.arguments,
        })
    }
    await emit('response.output_item.done', { output_index, item })
  }
  await emit(result.status === 'completed' ? 'response.completed' : 'response.incomplete', {
    response: result,
  })
  return result
}

export async function streamChat(
  res: ServerResponse,
  up: IncomingMessage,
  signal: AbortSignal,
  model: string,
  observation: GatewayAttempt,
) {
  let reported: ReturnType<typeof chatUsage>
  try {
    requireThat(
      up.headers['content-type']?.toLowerCase().startsWith('text/event-stream') &&
        (!up.headers['content-encoding'] || up.headers['content-encoding'] === 'identity'),
      502,
      '上游未返回可识别的 SSE 事件流',
    )
    const result = await translateChatStream(
      up,
      model,
      async (frame) => {
        signal.throwIfAborted()
        observation.event(frame)
        if (!res.headersSent)
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-store, no-transform',
            'X-Accel-Buffering': 'no',
          })
        if (!res.write('event: ' + frame.type + '\ndata: ' + JSON.stringify(frame) + '\n\n'))
          await once(res, 'drain', { signal })
      },
      (usage) => {
        reported = usage
      },
    )
    if (result.status !== 'completed') observation.failure(reportedFailure(result) ?? 'incomplete')
    return { status: result.status === 'completed' ? 200 : 502, result }
  } catch (error) {
    // 上游可能在 [DONE] 前报告了用量。取消或断流都需将已核验的消耗交给网关计量。
    const result = reported ? { usage: reported } : undefined
    if (signal.aborted) return { status: 499, result }
    observation.failure(
      error instanceof Problem
        ? (error.diagnosticReason ?? 'invalid_response')
        : 'stream_interrupted',
    )
    if (!res.headersSent)
      throw error instanceof Problem ? error : new Problem(502, '上游事件流异常')
    if (!res.destroyed)
      res.write(
        'event: error\ndata: ' +
          JSON.stringify({
            type: 'error',
            code: 'incomplete_stream',
            message: '上游连接中断或缺少完整结束事件',
          }) +
          '\n\n',
      )
    return { status: 502, result }
  } finally {
    up.destroy()
  }
}
