import { requireThat } from '../config.ts'

const agentMessages = new Set(['spawn_agent', 'send_message', 'followup_task'])

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Codex V2 只将显式空列表识别为明文协作消息。公开 Responses 返回的普通
// function_call 可能省略该字段，导致下一轮把任务正文封装成 encrypted_content。
// 只处理完整、可读的任务文本。保留已有标记（包括 null）、不透明单串和历史密文。
export function normalizeAgentCall(item: unknown) {
  if (
    !isRecord(item) ||
    item.type !== 'function_call' ||
    item.namespace !== 'collaboration' ||
    (item.status !== undefined && item.status !== 'completed') ||
    typeof item.call_id !== 'string' ||
    !item.call_id ||
    typeof item.name !== 'string' ||
    !agentMessages.has(item.name) ||
    'encrypted_function_args' in item ||
    'encrypted_content' in item ||
    typeof item.arguments !== 'string'
  )
    return item
  try {
    const args: unknown = JSON.parse(item.arguments)
    if (!isRecord(args) || typeof args.message !== 'string' || 'encrypted_content' in args)
      return item
    const text = args.message.trim()
    if (!/\p{L}/u.test(text) || !/(\S +\S|[^\x00-\x7f])/u.test(text)) return item
    return { ...item, encrypted_function_args: [] }
  } catch {
    return item
  }
}

function isToolSearch(tool: unknown) {
  return isRecord(tool) && tool.type === 'tool_search'
}

// 套餐支持直接声明的工具，但不支持 Responses tool_search（包括客户端执行）。
// 只处理工具声明，保留同名函数、命名空间和已有工具调用历史。
export function normalizePlanTools<T extends { type: string }>(
  value: { tools?: T[]; tool_choice?: string | Record<string, unknown> },
  turns: Record<string, unknown>[],
) {
  const choice = value.tool_choice
  const unsupported = 'ChatGPT 套餐不支持 tool_search，请直接声明需要的工具'
  const allowed = typeof choice === 'object' && choice?.type === 'allowed_tools' && choice.tools
  requireThat(
    choice !== 'tool_search' &&
      !isToolSearch(choice) &&
      !(Array.isArray(allowed) && allowed.some(isToolSearch)),
    400,
    unsupported,
  )

  let removed = false
  let hasTools = false
  function directTools<U>(tools: U[]) {
    const direct = tools.filter((tool) => !isToolSearch(tool))
    if (direct.length) hasTools = true
    if (direct.length === tools.length) return tools
    removed = true
    return direct.length ? direct : undefined
  }

  const tools = value.tools && directTools(value.tools)
  const input = turns.flatMap<Record<string, unknown>>((item) => {
    if (item.type !== 'additional_tools' || !Array.isArray(item.tools)) return item
    const direct = directTools<unknown>(item.tools)
    if (!direct) return []
    return direct === item.tools ? item : { ...item, tools: direct }
  })
  requireThat(!removed || hasTools, 400, unsupported)
  return { tools, input }
}
