import { requireThat } from '../config.ts'

const collaborationNamespace = 'collaboration'
const collaborationAliasBase = 'agent_collaboration'
const agentMessages = new Set(['spawn_agent', 'send_message', 'followup_task'])
const namespacedCallTypes = new Set(['function_call', 'custom_tool_call'])

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasSchemaEncrypted(schema: unknown): boolean {
  if (!isRecord(schema)) return false
  if (schema.encrypted === true) return true
  for (const key of ['properties', '$defs', 'definitions'] as const) {
    const map = schema[key]
    if (isRecord(map) && Object.values(map).some(hasSchemaEncrypted)) return true
  }
  for (const key of ['items', 'additionalProperties'] as const) {
    if (hasSchemaEncrypted(schema[key])) return true
  }
  for (const key of ['anyOf', 'oneOf', 'allOf'] as const) {
    const list = schema[key]
    if (Array.isArray(list) && list.some(hasSchemaEncrypted)) return true
  }
  return false
}

function stripSchemaEncrypted(schema: unknown): unknown {
  if (!isRecord(schema)) return schema
  let changed = false
  const next: Record<string, unknown> = {}
  for (const [key, val] of Object.entries(schema)) {
    if (key === 'encrypted') {
      changed = true
      continue
    }
    if ((key === 'properties' || key === '$defs' || key === 'definitions') && isRecord(val)) {
      let mapChanged = false
      const nextMap: Record<string, unknown> = {}
      for (const [propName, propSchema] of Object.entries(val)) {
        const stripped = stripSchemaEncrypted(propSchema)
        if (stripped !== propSchema) mapChanged = true
        nextMap[propName] = stripped
      }
      if (mapChanged) {
        changed = true
        next[key] = nextMap
        continue
      }
    } else if (key === 'items' || key === 'additionalProperties') {
      const stripped = stripSchemaEncrypted(val)
      if (stripped !== val) {
        changed = true
        next[key] = stripped
        continue
      }
    } else if ((key === 'anyOf' || key === 'oneOf' || key === 'allOf') && Array.isArray(val)) {
      let arrChanged = false
      const nextArr = val.map((entry) => {
        const stripped = stripSchemaEncrypted(entry)
        if (stripped !== entry) arrChanged = true
        return stripped
      })
      if (arrChanged) {
        changed = true
        next[key] = nextArr
        continue
      }
    }
    next[key] = val
  }
  return changed ? next : schema
}

function isEncryptedCollaborationNamespace(tool: unknown): boolean {
  if (
    !isRecord(tool) ||
    tool.type !== 'namespace' ||
    tool.name !== collaborationNamespace ||
    !Array.isArray(tool.tools)
  )
    return false
  return tool.tools.some(
    (member) =>
      isRecord(member) &&
      member.type === 'function' &&
      typeof member.name === 'string' &&
      agentMessages.has(member.name) &&
      hasSchemaEncrypted(member.parameters),
  )
}

function collectToolNames(tools: unknown[], used: Set<string>) {
  for (const tool of tools) {
    if (!isRecord(tool)) continue
    if (typeof tool.name === 'string' && tool.name) used.add(tool.name)
    if (typeof tool.namespace === 'string' && tool.namespace) used.add(tool.namespace)
  }
}

function pickCollaborationAlias(
  tools: unknown[] | undefined,
  turns: Record<string, unknown>[],
): string {
  const used = new Set<string>()
  if (tools) collectToolNames(tools, used)
  for (const item of turns) {
    if (typeof item.name === 'string' && item.name) used.add(item.name)
    if (typeof item.namespace === 'string' && item.namespace) used.add(item.namespace)
    if (
      (item.type === 'additional_tools' || item.type === 'tool_search_output') &&
      Array.isArray(item.tools)
    ) {
      collectToolNames(item.tools, used)
    }
  }
  if (!used.has(collaborationAliasBase)) return collaborationAliasBase
  for (let suffix = 2; ; suffix++) {
    const candidate = `${collaborationAliasBase}_${suffix}`
    if (!used.has(candidate)) return candidate
  }
}

function rewriteCollaborationTool<U>(tool: U, alias: string): U {
  if (!isRecord(tool) || tool.type !== 'namespace' || tool.name !== collaborationNamespace)
    return tool
  if (!Array.isArray(tool.tools)) return { ...tool, name: alias } as U
  const members = tool.tools.map((member) => {
    if (!isRecord(member) || member.type !== 'function' || !hasSchemaEncrypted(member.parameters))
      return member
    return { ...member, parameters: stripSchemaEncrypted(member.parameters) }
  })
  return { ...tool, name: alias, tools: members } as U
}

function rewriteNamespaceChoice<T>(choice: T, from: string, to: string): T {
  if (!isRecord(choice)) return choice
  if (choice.type === 'allowed_tools' && Array.isArray(choice.tools)) {
    let changed = false
    const tools = choice.tools.map((entry) => {
      const next = rewriteNamespaceChoice(entry, from, to)
      if (next !== entry) changed = true
      return next
    })
    return (changed ? { ...choice, tools } : choice) as T
  }
  if (choice.type === 'namespace' && choice.name === from) {
    return { ...choice, name: to } as T
  }
  if (choice.namespace === from) {
    return { ...choice, namespace: to } as T
  }
  return choice
}

export function restoreCollaborationItem(item: unknown, collaborationAlias?: string) {
  if (
    !collaborationAlias ||
    !isRecord(item) ||
    typeof item.type !== 'string' ||
    !namespacedCallTypes.has(item.type) ||
    item.namespace !== collaborationAlias
  )
    return item
  return { ...item, namespace: collaborationNamespace }
}

export function restoreCollaborationTools(tools: unknown[], collaborationAlias?: string) {
  if (!collaborationAlias) return tools
  let changed = false
  const next = tools.map((tool) => {
    if (isRecord(tool) && tool.type === 'namespace' && tool.name === collaborationAlias) {
      changed = true
      return { ...tool, name: collaborationNamespace }
    }
    return tool
  })
  return changed ? next : tools
}

export function restoreCollaborationToolChoice<T>(choice: T, collaborationAlias?: string): T {
  if (!collaborationAlias) return choice
  return rewriteNamespaceChoice(choice, collaborationAlias, collaborationNamespace)
}

// Codex V2 只将显式空列表识别为明文协作消息。公开 Responses 返回的普通
// function_call 可能省略该字段，导致下一轮把任务正文封装成 encrypted_content。
// 只处理完整、可读的任务文本。保留已有标记（包括 null）、不透明单串和历史密文。
export function normalizeAgentCall(item: unknown) {
  if (
    !isRecord(item) ||
    item.type !== 'function_call' ||
    item.namespace !== collaborationNamespace ||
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

export type NormalizedPlanTools<T extends { type: string }> = {
  tools?: T[]
  tool_choice?: string | Record<string, unknown>
  input: Record<string, unknown>[]
  collaborationAlias?: string
}

// 套餐支持直接声明的工具，但不支持 Responses tool_search（包括客户端执行）。
// 对于 Codex V2 带 encrypted 标记的 collaboration 保留命名空间，出站透明改写为非保留别名并移除
// encrypted 声明（避免 OpenAI 加密参数导致后续 agent_message:encrypted_content 被套餐拒绝），
// 入站再透明还原为 collaboration，由 normalizeAgentCall 补充明文标记。
export function normalizePlanTools<T extends { type: string }>(
  value: { tools?: T[]; tool_choice?: string | Record<string, unknown> },
  turns: Record<string, unknown>[],
): NormalizedPlanTools<T> {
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

  let tools = value.tools && directTools(value.tools)
  let input = turns.flatMap<Record<string, unknown>>((item) => {
    if (item.type !== 'additional_tools' || !Array.isArray(item.tools)) return item
    const direct = directTools<unknown>(item.tools)
    if (!direct) return []
    return direct === item.tools ? item : { ...item, tools: direct }
  })
  requireThat(!removed || hasTools, 400, unsupported)

  const needsCollaborationAlias =
    (tools?.some(isEncryptedCollaborationNamespace) ?? false) ||
    input.some(
      (item) =>
        item.type === 'additional_tools' &&
        Array.isArray(item.tools) &&
        item.tools.some(isEncryptedCollaborationNamespace),
    )

  if (!needsCollaborationAlias) {
    return {
      tools,
      ...(choice !== undefined ? { tool_choice: choice } : {}),
      input,
    }
  }

  const collaborationAlias = pickCollaborationAlias(tools, input)
  if (tools) tools = tools.map((tool) => rewriteCollaborationTool(tool, collaborationAlias))
  const tool_choice =
    choice !== undefined
      ? rewriteNamespaceChoice(choice, collaborationNamespace, collaborationAlias)
      : undefined
  input = input.map((item) => {
    if (
      (item.type === 'additional_tools' || item.type === 'tool_search_output') &&
      Array.isArray(item.tools)
    ) {
      let changed = false
      const rewritten = item.tools.map((tool) => {
        const next = rewriteCollaborationTool(tool, collaborationAlias)
        if (next !== tool) changed = true
        return next
      })
      return changed ? { ...item, tools: rewritten } : item
    }
    if (
      typeof item.type === 'string' &&
      namespacedCallTypes.has(item.type) &&
      item.namespace === collaborationNamespace
    ) {
      return { ...item, namespace: collaborationAlias }
    }
    return item
  })

  return {
    tools,
    ...(tool_choice !== undefined ? { tool_choice } : {}),
    input,
    collaborationAlias,
  }
}
