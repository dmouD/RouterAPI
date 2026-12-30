import { z } from 'zod'
import { modelField, Problem, requireThat } from './config.ts'
import { id } from './store.ts'
import { reportedFailure } from './upstream-outcome.ts'

// 保留客户端的 Responses 接口，只在显式选择 Chat Completions 的渠道转换。
// 无法等价处理的内容必须在请求上游前拒绝，不能悄悄丢弃附件或工具。
const name = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const callId = z.string().min(1).max(512)
const textParts = z.union([
  z.string(),
  z
    .array(
      z.object({
        type: z.enum(['input_text', 'output_text', 'text']),
        text: z.string(),
      }),
    )
    .min(1)
    .transform((parts) => parts.map((p) => p.text).join('')),
])
const itemInfo = { id: z.string().optional(), status: z.literal('completed').optional() }
const turn = z.union([
  z.strictObject({
    ...itemInfo,
    type: z.literal('message').optional(),
    role: z.enum(['system', 'developer', 'user', 'assistant']),
    content: textParts,
    phase: z.enum(['commentary', 'final_answer']).nullish(),
  }),
  z.strictObject({
    ...itemInfo,
    type: z.literal('function_call'),
    call_id: callId,
    name,
    arguments: z.string(),
  }),
  z.strictObject({
    ...itemInfo,
    type: z.literal('function_call_output'),
    call_id: callId,
    output: textParts,
  }),
])
const fn = z.strictObject({
  type: z.literal('function'),
  name,
  description: z.string().nullish(),
  parameters: z.record(z.string(), z.unknown()).nullish(),
  strict: z.boolean().nullish(),
})
const choice = z.union([
  z.enum(['auto', 'none', 'required']),
  z.strictObject({ type: z.literal('function'), name }),
])
const request = z.strictObject({
  model: modelField,
  input: z.union([z.string().min(1), z.array(turn).min(1)]),
  instructions: z.string().nullish(),
  stream: z.boolean().optional(),
  store: z.literal(false).nullish(),
  previous_response_id: z.null().optional(),
  max_output_tokens: z.number().int().positive().nullish(),
  tools: z.array(fn).nullish(),
  tool_choice: choice.nullish(),
  parallel_tool_calls: z.boolean().nullish(),
  reasoning: z.strictObject({ effort: z.string().min(1).max(32).nullish() }).nullish(),
  temperature: z.number().nullish(),
  top_p: z.number().nullish(),
  prompt_cache_key: z.string().max(512).nullish(),
  text: z
    .strictObject({ format: z.strictObject({ type: z.enum(['text', 'json_object']) }).optional() })
    .nullish(),
})

type FunctionCall = { id: string; type: 'function'; function: { name: string; arguments: string } }
type Message =
  | { role: 'system' | 'user' | 'assistant'; content: string }
  | { role: 'assistant'; tool_calls: FunctionCall[] }
  | { role: 'tool'; tool_call_id: string; content: string }

function messages(input: z.infer<typeof request>['input'], instructions?: string | null) {
  const messages: Message[] = []
  if (instructions) messages.push({ role: 'system', content: instructions })
  if (typeof input === 'string') return [...messages, { role: 'user', content: input }]
  const pending = new Set<string>()
  for (const item of input) {
    const previous = messages.at(-1)
    if (item.type === 'function_call') {
      const batch = previous && 'tool_calls' in previous ? previous.tool_calls : undefined
      requireThat(
        !pending.has(item.call_id) && (!pending.size || batch),
        400,
        '请提供完整且不重复的函数调用与结果',
      )
      const call: FunctionCall = {
        type: 'function',
        id: item.call_id,
        function: { name: item.name, arguments: item.arguments },
      }
      if (batch) batch.push(call)
      else messages.push({ role: 'assistant', tool_calls: [call] })
      pending.add(item.call_id)
    } else if (item.type === 'function_call_output') {
      requireThat(pending.delete(item.call_id), 400, '未找到与函数结果匹配的调用')
      messages.push({ role: 'tool', tool_call_id: item.call_id, content: item.output })
    } else {
      requireThat(!pending.size, 400, '请补全函数结果后再继续对话')
      messages.push({
        role: item.role === 'developer' ? 'system' : item.role,
        content: item.content,
      })
    }
  }
  requireThat(!pending.size, 400, '请补全函数结果后再继续对话')
  return messages
}

export function chatRequest(raw: unknown) {
  const parsed = request.safeParse(raw)
  requireThat(
    parsed.success,
    400,
    'Chat Completions 渠道仅支持文本和普通函数工具，请核对参数或选择原生 Responses 渠道',
  )
  const {
    model,
    input,
    instructions,
    stream,
    tools,
    tool_choice,
    parallel_tool_calls,
    max_output_tokens,
    temperature,
    top_p,
    prompt_cache_key,
    reasoning,
    text,
  } = parsed.data
  return {
    model,
    messages: messages(input, instructions),
    stream: !!stream,
    ...(stream && { stream_options: { include_usage: true } }),
    ...(max_output_tokens != null && { max_tokens: max_output_tokens }),
    ...(temperature != null && { temperature }),
    ...(top_p != null && { top_p }),
    ...(prompt_cache_key && { prompt_cache_key }),
    ...(reasoning?.effort && { reasoning_effort: reasoning.effort }),
    ...(text?.format && { response_format: text.format }),
    ...(tools?.length && {
      tools: tools.map(({ type, ...definition }) => ({ type, function: definition })),
    }),
    ...(tool_choice && {
      tool_choice:
        typeof tool_choice === 'string'
          ? tool_choice
          : { type: 'function', function: { name: tool_choice.name } },
    }),
    ...(parallel_tool_calls != null && { parallel_tool_calls }),
  }
}

const count = z.number().int().nonnegative()
const counts = z.object({
  prompt_tokens: count,
  completion_tokens: count,
  total_tokens: count.optional(),
  prompt_tokens_details: z.object({ cached_tokens: count.nullish() }).nullish(),
  prompt_cache_hit_tokens: count.nullish(),
  completion_tokens_details: z.object({ reasoning_tokens: count.nullish() }).nullish(),
})

export function chatUsage(value: unknown) {
  const data = counts.safeParse(value).data
  if (!data) return
  const cached = data.prompt_tokens_details?.cached_tokens ?? data.prompt_cache_hit_tokens
  const reasoning = data.completion_tokens_details?.reasoning_tokens
  return {
    input_tokens: data.prompt_tokens,
    output_tokens: data.completion_tokens,
    total_tokens: data.total_tokens ?? data.prompt_tokens + data.completion_tokens,
    ...(cached != null &&
      cached <= data.prompt_tokens && { input_tokens_details: { cached_tokens: cached } }),
    ...(reasoning != null && { output_tokens_details: { reasoning_tokens: reasoning } }),
  }
}

export const finishReason = z.enum(['stop', 'tool_calls', 'length', 'content_filter'])
const functionCall = z.object({
  id: callId,
  type: z.literal('function'),
  function: z.object({ name, arguments: z.string() }),
})
const result = z.object({
  choices: z
    .array(
      z.object({
        finish_reason: finishReason,
        message: z.object({
          role: z.literal('assistant'),
          content: z.string().nullish(),
          refusal: z.string().nullish(),
          tool_calls: z.array(functionCall).nullish(),
        }),
      }),
    )
    .length(1),
  usage: z.unknown().optional(),
})

export function responseStart(model: string) {
  return {
    id: 'resp_' + id(),
    object: 'response',
    created_at: Math.floor(Date.now() / 1000),
    model,
    status: 'in_progress',
    store: false,
    error: null,
    incomplete_details: null,
    output: [],
  }
}

export function chatResult(
  data: unknown,
  model: string,
  start = responseStart(model),
  messageId = 'msg_' + id(),
) {
  const parsed = result.safeParse(data)
  if (!parsed.success)
    throw new Problem(502, '上游未返回可识别的 Chat Completions 结果', reportedFailure(data))
  const { message, finish_reason: reason } = parsed.data.choices[0]
  const incomplete = reason === 'length' || reason === 'content_filter'
  const status = incomplete ? 'incomplete' : 'completed'
  const calls = message.tool_calls ?? []
  requireThat(reason !== 'tool_calls' || calls.length, 502, '上游未返回函数调用')
  requireThat(new Set(calls.map((c) => c.id)).size === calls.length, 502, '上游函数调用编号重复')
  const content = [
    ...(message.content
      ? [{ type: 'output_text' as const, text: message.content, annotations: [] }]
      : []),
    ...(message.refusal ? [{ type: 'refusal' as const, refusal: message.refusal }] : []),
  ]
  const output = [
    ...(content.length
      ? [{ id: messageId, type: 'message' as const, role: 'assistant', content, status }]
      : []),
    ...(incomplete
      ? []
      : calls.map((c) => ({
          id: 'fc_' + id(),
          type: 'function_call' as const,
          call_id: c.id,
          name: c.function.name,
          arguments: c.function.arguments,
          status,
        }))),
  ]
  requireThat(incomplete || output.length, 502, 'Chat Completions 上游未返回可用内容')
  return {
    ...start,
    status,
    output,
    incomplete_details: incomplete
      ? { reason: reason === 'length' ? 'max_output_tokens' : 'content_filter' }
      : null,
    usage: chatUsage(parsed.data.usage),
  }
}
