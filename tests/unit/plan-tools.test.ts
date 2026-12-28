import { expect, test } from 'vitest'
import { normalizeAgentCall, normalizePlanTools } from '../../server/chatgpt/plan-tools'

const call = {
  type: 'function_call',
  namespace: 'collaboration',
  name: 'spawn_agent',
  call_id: 'call_1',
  arguments: JSON.stringify({ task_name: 'worker', message: 'Read the example' }),
}

test('为 Codex 三种协作工具的完整明文任务补充空标记，原始参数不变', () => {
  for (const name of ['spawn_agent', 'send_message', 'followup_task']) {
    for (const message of ['核对路径', 'Read the example']) {
      const item = { ...call, name, arguments: JSON.stringify({ message }) }
      expect(normalizeAgentCall(item)).toEqual({ ...item, encrypted_function_args: [] })
      expect(item).not.toHaveProperty('encrypted_function_args')
    }
  }
})

test('保留已有标记、密文、不透明值、无效或未完成调用和其他工具', () => {
  for (const change of [
    { encrypted_function_args: null },
    { encrypted_function_args: [] },
    { encrypted_function_args: ['message'] },
    { encrypted_content: 'opaque' },
    { arguments: JSON.stringify({ message: 'opaque_token' }) },
    { arguments: JSON.stringify({ message: 'opaque\ntoken' }) },
    { arguments: JSON.stringify({ message: '   ' }) },
    { arguments: JSON.stringify({ message: { encrypted_content: 'opaque' } }) },
    { arguments: '{' },
    { arguments: '{}' },
    { status: 'in_progress' },
    { call_id: '' },
    { namespace: 'other' },
    { type: 'custom_tool_call' },
    { name: 'wait_agent' },
  ]) {
    const item = { ...call, ...change }
    expect(normalizeAgentCall(item)).toBe(item)
  }
})

const search = { type: 'tool_search', execution: 'client' }
const local = { type: 'function', name: 'tool_search' }
const collaboration = {
  type: 'namespace',
  name: 'collaboration',
  tools: [
    {
      type: 'function',
      name: 'spawn_agent',
      parameters: { properties: { message: { encrypted: true } } },
    },
  ],
}
const extra = { type: 'additional_tools', role: 'developer', tools: [search, collaboration] }
const message = { role: 'user', content: 'tool_search' }

test('套餐只过滤可选的检索工具，保留同名函数、子代理工具、调用历史和原始请求', () => {
  const tools = [search, local]
  const history = [
    { type: 'tool_search_call', call_id: 'c1' },
    { type: 'tool_search_output', call_id: 'c1', tools: [local] },
    { type: 'function_call', call_id: 'c2', namespace: 'collaboration', name: 'spawn_agent' },
    { type: 'function_call_output', call_id: 'c2', output: 'ok' },
  ]
  const turns = [extra, message, ...history]
  const original = structuredClone({ tools, turns })
  expect(normalizePlanTools({ tools, tool_choice: local }, turns)).toEqual({
    tools: [local],
    input: [{ ...extra, tools: [collaboration] }, message, ...history],
  })
  expect({ tools, turns }).toEqual(original)
})

test('分散声明的工具合并判断，移除只包含检索工具的声明', () => {
  const onlySearch = { ...extra, tools: [search] }
  expect(normalizePlanTools({ tools: [search] }, [extra, message])).toEqual({
    tools: undefined,
    input: [{ ...extra, tools: [collaboration] }, message],
  })
  expect(normalizePlanTools({ tools: [collaboration] }, [onlySearch, message])).toEqual({
    tools: [collaboration],
    input: [message],
  })
  expect(normalizePlanTools({}, [message])).toEqual({ tools: undefined, input: [message] })
})

test('仅请求或显式选择不支持的检索工具时拒绝请求', () => {
  const problem = expect.objectContaining({
    status: 400,
    message: expect.stringContaining('tool_search'),
  })
  for (const tool_choice of ['tool_search', search, { type: 'allowed_tools', tools: [search] }]) {
    expect(() => normalizePlanTools({ tools: [local, search], tool_choice }, [message])).toThrow(
      problem,
    )
  }
  expect(() => normalizePlanTools({ tools: [search] }, [message])).toThrow(problem)
  expect(() => normalizePlanTools({}, [{ ...extra, tools: [search] }, message])).toThrow(problem)
})
