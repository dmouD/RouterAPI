import { expect, test } from 'vitest'
import { chatRequest, chatResult, chatUsage } from '../../server/chat-completions'
import { translateChatStream } from '../../server/chat-stream'

const model = 'fixture-model'
const tool = { type: 'function', name: 'lookup', parameters: { type: 'object', properties: {} } }
const fn = (call_id: string) => ({
  type: 'function_call',
  call_id,
  name: tool.name,
  arguments: '{}',
})
const output = (call_id: string) => ({
  type: 'function_call_output',
  call_id,
  output: [{ type: 'input_text', text: '完成' }],
})

test('文本、指令、普通函数与并行结果从 Responses 转成同一轮工具调用', () => {
  const request = chatRequest({
    model,
    instructions: '系统提示',
    input: [
      { type: 'message', role: 'developer', content: '说明' },
      {
        role: 'user',
        content: [
          { type: 'input_text', text: '请' },
          { type: 'input_text', text: '查询' },
        ],
      },
      fn('one'),
      fn('two'),
      output('two'),
      output('one'),
      { role: 'assistant', content: [{ type: 'output_text', text: '已完成' }] },
      { role: 'user', content: '继续' },
    ],
    tools: [tool],
    tool_choice: { type: 'function', name: 'lookup' },
    parallel_tool_calls: true,
    stream: true,
    temperature: 0,
    max_output_tokens: 128,
    reasoning: { effort: 'high' },
    text: { format: { type: 'json_object' } },
  })
  expect(request).toEqual({
    model,
    messages: [
      { role: 'system', content: '系统提示' },
      { role: 'system', content: '说明' },
      { role: 'user', content: '请查询' },
      {
        role: 'assistant',
        tool_calls: ['one', 'two'].map((id) => ({
          id,
          type: 'function',
          function: { name: 'lookup', arguments: '{}' },
        })),
      },
      { role: 'tool', tool_call_id: 'two', content: '完成' },
      { role: 'tool', tool_call_id: 'one', content: '完成' },
      { role: 'assistant', content: '已完成' },
      { role: 'user', content: '继续' },
    ],
    tools: [{ type: 'function', function: { name: 'lookup', parameters: tool.parameters } }],
    tool_choice: { type: 'function', function: { name: 'lookup' } },
    parallel_tool_calls: true,
    stream: true,
    stream_options: { include_usage: true },
    temperature: 0,
    max_tokens: 128,
    reasoning_effort: 'high',
    response_format: { type: 'json_object' },
  })
})

test('拒绝不完整的工具历史、不支持的协议特性和无法转换的内容，不泄漏输入', () => {
  for (const fields of [
    { input: [fn('call')] },
    { input: [output('unknown')] },
    { input: [fn('a'), fn('a'), output('a')] },
    { input: [{ role: 'user', content: [{ type: 'input_file', file_id: 'file' }] }] },
    { tools: [{ type: 'web_search' }] },
    { store: true },
    { previous_response_id: 'other' },
    { tool_choice: { type: 'custom', name: 'abc' } },
  ]) {
    expect(() => chatRequest({ model, input: 'private-data', ...fields })).toThrow(
      expect.objectContaining({
        status: 400,
        message: expect.not.stringContaining('private-data'),
      }),
    )
  }
})

test('流和非流式使用量只采纳上游实际报告，拒绝错误和未完成的假成功', () => {
  expect(chatUsage(null)).toBeUndefined()
  const counts = { prompt_tokens: 8, completion_tokens: 2 }
  expect(chatUsage(counts)).toEqual({ input_tokens: 8, output_tokens: 2, total_tokens: 10 })
  expect(
    chatUsage({ ...counts, prompt_tokens_details: { cached_tokens: 0 } })?.input_tokens_details,
  ).toEqual({ cached_tokens: 0 })
  expect(
    chatUsage({ ...counts, prompt_cache_hit_tokens: 7 })?.input_tokens_details?.cached_tokens,
  ).toBe(7)
  expect(chatUsage({ ...counts, prompt_cache_hit_tokens: 9 })?.input_tokens_details).toBeUndefined()
  const message = {
    role: 'assistant',
    content: '半句话',
    reasoning_content: 'private',
    provider_private: 'private',
  }
  const data = chatResult({ choices: [{ message, finish_reason: 'length' }] }, model)
  expect(data).toMatchObject({
    status: 'incomplete',
    incomplete_details: { reason: 'max_output_tokens' },
  })
  expect(JSON.stringify(data)).not.toContain('private')
  expect(() => chatResult({ choices: [{ message, finish_reason: null }] }, model)).toThrow()
  expect(() => chatResult({ choices: [{ message, finish_reason: 'tool_calls' }] }, model)).toThrow()
  expect(() => chatResult({ error: 'private' }, model)).toThrow(
    expect.objectContaining({ status: 502, message: expect.not.stringContaining('private') }),
  )
})

const frame = (delta: object, finish_reason: string | null = null) => ({
  choices: [{ index: 0, delta, finish_reason }],
})
async function* source(frames: unknown[]) {
  const raw = frames
    .map((f) => 'data: ' + (typeof f === 'string' ? f : JSON.stringify(f)) + '\r\n\r\n')
    .join('')
  const bytes = Buffer.from(raw)
  // 刻意拆开 UTF-8 多字节字符、换行和 JSON 边界。
  for (let i = 0; i < bytes.length; i += 3) yield bytes.subarray(i, i + 3)
}
test('SSE 实时发文本事件，合并交织函数片段，尾块用量和结束事件完整后才发 completed', async () => {
  const events: Record<string, unknown>[] = []
  const frames = [
    frame({ role: 'assistant', content: '你' }),
    frame({ content: '好' }),
    frame({
      tool_calls: [
        { index: 0, id: 'abc', type: 'function', function: { name: 'lo', arguments: '{' } },
        { index: 1, id: 'other', function: { name: 'two', arguments: '{}' } },
      ],
    }),
    frame({ tool_calls: [{ index: 0, function: { name: 'okup', arguments: '}' } }] }),
    frame({}, 'tool_calls'),
    {
      choices: [],
      usage: {
        prompt_tokens: 6,
        completion_tokens: 2,
        prompt_tokens_details: { cached_tokens: 4 },
      },
    },
    '[DONE]',
  ]
  const result = await translateChatStream(source(frames), model, async (event) => {
    events.push(event)
  })
  expect(events.map((e) => e.sequence_number)).toEqual(events.map((_, i) => i))
  expect(events[0]).toMatchObject({
    type: 'response.created',
    response: { id: result.id, status: 'in_progress', output: [] },
  })
  expect(events.filter((e) => e.type === 'response.output_text.delta').map((e) => e.delta)).toEqual(
    ['你', '好'],
  )
  expect(events.filter((e) => e.type === 'response.output_item.done').map((e) => e.item)).toEqual(
    result.output,
  )
  expect(events.at(-1)).toMatchObject({ type: 'response.completed', response: result })
  expect(result).toMatchObject({
    usage: { input_tokens: 6, output_tokens: 2, input_tokens_details: { cached_tokens: 4 } },
    output: [
      { type: 'message', content: [{ text: '你好' }] },
      { type: 'function_call', name: 'lookup', arguments: '{}', call_id: 'abc' },
      { type: 'function_call', name: 'two', arguments: '{}', call_id: 'other' },
    ],
  })
})

test('Chat Completions 流容忍显式 null 的增量字段，仍按下标拼接工具调用', async () => {
  const frames = [
    frame({ role: null, content: '准备查询' }),
    frame({
      tool_calls: [
        { index: 0, id: 'first', type: 'function', function: { name: 'lookup', arguments: '{' } },
        { index: 1, id: 'second', type: 'function', function: null },
      ],
    }),
    frame({
      role: null,
      tool_calls: [
        { index: 1, id: null, type: null, function: { name: 'list', arguments: null } },
        { index: 0, id: null, type: null, function: { name: null, arguments: '"n":1}' } },
      ],
    }),
    frame({ tool_calls: [{ index: 1, function: { name: null, arguments: '{}' } }] }),
    frame({}, 'tool_calls'),
    '[DONE]',
  ]
  const events: string[] = []
  const result = await translateChatStream(source(frames), model, async (e) => {
    events.push(e.type)
  })
  expect(result.output).toMatchObject([
    { type: 'message', content: [{ text: '准备查询' }] },
    { type: 'function_call', call_id: 'first', name: 'lookup', arguments: '{"n":1}' },
    { type: 'function_call', call_id: 'second', name: 'list', arguments: '{}' },
  ])
  expect(events.at(-1)).toBe('response.completed')
})

test('兼容 null 后仍拒绝无效的角色、工具序号、类型及缺少编号或名称的工具调用', async () => {
  const tool = {
    index: 0,
    id: 'first',
    type: 'function',
    function: { name: 'lookup', arguments: '{}' },
  }
  for (const delta of [
    { role: 'user', content: 'hi' },
    { tool_calls: [{ ...tool, index: null }] },
    { tool_calls: [{ ...tool, type: 'custom' }] },
    { tool_calls: [{ ...tool, id: null }] },
    { tool_calls: [{ ...tool, function: { name: null, arguments: '{}' } }] },
    { tool_calls: [{ ...tool, function: { name: 'lookup', arguments: {} } }] },
  ]) {
    const events: string[] = []
    const frames = [frame(delta), frame({}, 'role' in delta ? 'stop' : 'tool_calls'), '[DONE]']
    await expect(
      translateChatStream(source(frames), model, async (e) => {
        events.push(e.type)
      }),
    ).rejects.toMatchObject({ status: 502 })
    expect(events).not.toContain('response.completed')
  }
})

test('流缺失结束原因或 DONE、工具片段串号和上游错误均不报告成功', async () => {
  for (const tail of [
    ['[DONE]'],
    [frame({}, 'stop')],
    [{ error: 'private' }, '[DONE]'],
    ['{broken', '[DONE]'],
    [
      frame({
        tool_calls: [
          { id: 'one', index: 0 },
          { id: 'another', index: 0 },
        ],
      }),
      frame({}, 'tool_calls'),
      '[DONE]',
    ],
  ]) {
    const events: string[] = []
    await expect(
      translateChatStream(source([frame({ content: 'hi' }), ...tail]), model, async (e) => {
        events.push(e.type)
      }),
    ).rejects.toMatchObject({ status: 502, message: expect.not.stringContaining('private') })
    expect(events).not.toContain('response.completed')
  }
})
