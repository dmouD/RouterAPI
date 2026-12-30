import { expect, test } from 'vitest'
import {
  normalizeAgentCall,
  normalizePlanTools,
  restoreCollaborationItem,
  restoreCollaborationToolChoice,
  restoreCollaborationTools,
} from '../../server/chatgpt/plan-tools'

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
const plainCollaboration = {
  type: 'namespace',
  name: 'collaboration',
  tools: [
    {
      type: 'function',
      name: 'spawn_agent',
      parameters: { type: 'object', properties: { message: { type: 'string' } } },
    },
  ],
}
const encryptedCollaboration = {
  type: 'namespace',
  name: 'collaboration',
  description: 'Tools for spawning and managing sub-agents.',
  tools: [
    {
      type: 'function',
      name: 'spawn_agent',
      parameters: {
        type: 'object',
        properties: {
          task_name: { type: 'string' },
          message: { type: 'string', encrypted: true },
        },
      },
    },
    {
      type: 'function',
      name: 'send_message',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string' },
          message: { type: 'string', encrypted: true },
        },
      },
    },
    {
      type: 'function',
      name: 'followup_task',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string' },
          message: { type: 'string', encrypted: true },
        },
      },
    },
    {
      type: 'function',
      name: 'list_agents',
      parameters: { type: 'object', properties: {} },
    },
  ],
}
const extra = { type: 'additional_tools', role: 'developer', tools: [search, plainCollaboration] }
const message = { role: 'user', content: 'tool_search' }

test('套餐只过滤可选的检索工具，未标记加密的子代理工具、同名函数与调用历史保持原样', () => {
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
    tool_choice: local,
    input: [{ ...extra, tools: [plainCollaboration] }, message, ...history],
  })
  expect({ tools, turns }).toEqual(original)
})

test('Codex V2 带 encrypted 标记的 collaboration 命名空间会透明改写为非保留别名并移除加密标记', () => {
  const tools = [search, local]
  const choice = {
    type: 'allowed_tools',
    mode: 'auto',
    tools: [
      { type: 'function', namespace: 'collaboration', name: 'spawn_agent' },
      { type: 'namespace', name: 'collaboration' },
      local,
    ],
  }
  const turns = [
    { type: 'additional_tools', role: 'developer', tools: [search, encryptedCollaboration] },
    message,
    { type: 'function_call', call_id: 'c1', namespace: 'collaboration', name: 'list_agents' },
    { type: 'function_call', call_id: 'c2', namespace: 'collaboration', name: 'spawn_agent' },
    { type: 'function_call', call_id: 'c3', namespace: 'functions', name: 'wait' },
  ]
  const original = structuredClone({ tools, choice, turns })
  const normalized = normalizePlanTools({ tools, tool_choice: choice }, turns)

  expect(normalized.collaborationAlias).toBe('agent_collaboration')
  expect(normalized.tools).toEqual([local])
  expect(normalized.tool_choice).toEqual({
    type: 'allowed_tools',
    mode: 'auto',
    tools: [
      { type: 'function', namespace: 'agent_collaboration', name: 'spawn_agent' },
      { type: 'namespace', name: 'agent_collaboration' },
      local,
    ],
  })
  expect(normalized.input).toEqual([
    {
      type: 'additional_tools',
      role: 'developer',
      tools: [
        {
          ...encryptedCollaboration,
          name: 'agent_collaboration',
          tools: [
            {
              type: 'function',
              name: 'spawn_agent',
              parameters: {
                type: 'object',
                properties: {
                  task_name: { type: 'string' },
                  message: { type: 'string' },
                },
              },
            },
            {
              type: 'function',
              name: 'send_message',
              parameters: {
                type: 'object',
                properties: {
                  target: { type: 'string' },
                  message: { type: 'string' },
                },
              },
            },
            {
              type: 'function',
              name: 'followup_task',
              parameters: {
                type: 'object',
                properties: {
                  target: { type: 'string' },
                  message: { type: 'string' },
                },
              },
            },
            {
              type: 'function',
              name: 'list_agents',
              parameters: { type: 'object', properties: {} },
            },
          ],
        },
      ],
    },
    message,
    { type: 'function_call', call_id: 'c1', namespace: 'agent_collaboration', name: 'list_agents' },
    { type: 'function_call', call_id: 'c2', namespace: 'agent_collaboration', name: 'spawn_agent' },
    { type: 'function_call', call_id: 'c3', namespace: 'functions', name: 'wait' },
  ])
  expect({ tools, choice, turns }).toEqual(original)

  // 入站响应透明还原命名空间并保持其他工具不变
  const aliasedAdded = {
    type: 'function_call',
    namespace: 'agent_collaboration',
    name: 'spawn_agent',
    call_id: 'c4',
    status: 'in_progress',
    arguments: '',
  }
  expect(restoreCollaborationItem(aliasedAdded, normalized.collaborationAlias)).toEqual({
    ...aliasedAdded,
    namespace: 'collaboration',
  })
  const aliasedDone = {
    ...call,
    namespace: 'agent_collaboration',
  }
  expect(
    normalizeAgentCall(restoreCollaborationItem(aliasedDone, normalized.collaborationAlias)),
  ).toEqual({
    ...call,
    encrypted_function_args: [],
  })
  expect(
    restoreCollaborationTools(
      [{ type: 'namespace', name: 'agent_collaboration', tools: [] }, local],
      normalized.collaborationAlias,
    ),
  ).toEqual([{ type: 'namespace', name: 'collaboration', tools: [] }, local])
  expect(
    restoreCollaborationToolChoice(normalized.tool_choice, normalized.collaborationAlias),
  ).toEqual(choice)

  // 直接指定 function / namespace 形式的 tool_choice 也同步改写并还原
  const directChoice = { type: 'function', namespace: 'collaboration', name: 'followup_task' }
  const directNormalized = normalizePlanTools(
    { tools: [encryptedCollaboration], tool_choice: directChoice },
    [message],
  )
  expect(directNormalized.tool_choice).toEqual({
    type: 'function',
    namespace: 'agent_collaboration',
    name: 'followup_task',
  })
  expect(
    restoreCollaborationToolChoice(
      directNormalized.tool_choice,
      directNormalized.collaborationAlias,
    ),
  ).toEqual(directChoice)
})

test('别名存在同名冲突时顺延编号，并保留名为 encrypted 的普通业务字段', () => {
  const existing = { type: 'namespace', name: 'agent_collaboration', tools: [] }
  const collabWithProp = {
    type: 'namespace',
    name: 'collaboration',
    tools: [
      {
        type: 'function',
        name: 'send_message',
        parameters: {
          type: 'object',
          properties: {
            message: { type: 'string', encrypted: true },
            encrypted: { type: 'boolean' },
          },
        },
      },
    ],
  }
  const normalized = normalizePlanTools({ tools: [existing, collabWithProp] }, [message])
  expect(normalized.collaborationAlias).toBe('agent_collaboration_2')
  expect(normalized.tools).toEqual([
    existing,
    {
      type: 'namespace',
      name: 'agent_collaboration_2',
      tools: [
        {
          type: 'function',
          name: 'send_message',
          parameters: {
            type: 'object',
            properties: {
              message: { type: 'string' },
              encrypted: { type: 'boolean' },
            },
          },
        },
      ],
    },
  ])
})

test('分散声明的工具合并判断，移除只包含检索工具的声明', () => {
  const onlySearch = { ...extra, tools: [search] }
  expect(normalizePlanTools({ tools: [search] }, [extra, message])).toEqual({
    tools: undefined,
    input: [{ ...extra, tools: [plainCollaboration] }, message],
  })
  expect(normalizePlanTools({ tools: [plainCollaboration] }, [onlySearch, message])).toEqual({
    tools: [plainCollaboration],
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
