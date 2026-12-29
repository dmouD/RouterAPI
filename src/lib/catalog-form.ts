import {
  hasUpstreamRoute,
  upstreamNameKey,
  validUpstreamSyntax,
  type AdminModelsData,
  type AdminUpstream,
  type ModelRule,
  type UpstreamCheck,
} from './admin-catalog'
import { modelIssue } from './key-permissions'

export function upstreamDraftIssue(
  name: string,
  url: string,
  items: AdminUpstream[],
  editing?: string,
) {
  if (!name.trim()) return '请输入上游名称。'
  if (
    items.some(
      (item) => item.id !== editing && upstreamNameKey(item.name) === upstreamNameKey(name),
    )
  )
    return '上游名称已使用，请更换名称。'
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return '请填写完整的 HTTPS 基址。'
  }
  if (!validUpstreamSyntax(url) || parsed.username || parsed.password)
    return '基址需使用 HTTPS，不能包含凭据、查询参数或片段。'
  if (hasUpstreamRoute(parsed.pathname)) return '请去掉末尾的接口路径，保留上游基址。'
  return ''
}

export function connectionMessage(result: UpstreamCheck) {
  if (result.status === 401 || result.status === 403)
    return '已收到上游响应，需要授权。尚未验证账号和模型。'
  if (result.status === 200 && result.count !== null)
    return '已读取公开目录，共 ' + result.count + ' 个模型。实际可用范围以账号授权为准。'
  if (result.status === 200) return '服务已响应，但模型目录格式不兼容。请核对基址。'
  return '目录接口未成功响应，请核对上游基址和服务状态。'
}

type Source = AdminModelsData['sources'][number]
export type CatalogRow = {
  source: Source
  name: string
  target: string
  rule?: ModelRule
  enabled: boolean
  reason: string
  observed: boolean
}

export function catalogRows(data: AdminModelsData): CatalogRow[] {
  const grouped = new Map<string, Map<string, ModelRule>>()
  for (const rule of data.rules) {
    const group = grouped.get(rule.upstreamId) ?? new Map<string, ModelRule>()
    group.set(rule.name, rule)
    grouped.set(rule.upstreamId, group)
  }
  return data.sources.flatMap((source) => {
    const byName = grouped.get(source.id) ?? new Map<string, ModelRule>()
    const observed = new Set(source.ownModels)
    return [...new Set([...byName.keys(), ...observed])].map((name) => {
      const rule = byName.get(name)
      const target = rule?.target ?? name
      const reason = !source.enabled
        ? '上游已停用'
        : rule?.enabled === false
          ? '已停用'
          : byName.get(target)?.enabled === false
            ? '原名已停用'
            : ''
      return {
        source,
        rule,
        name,
        target,
        enabled: !reason,
        reason,
        observed: observed.has(target),
      }
    })
  })
}

export function modelDraftIssue(
  data: AdminModelsData,
  upstreamId: string,
  name: string,
  target: string,
  editing?: string,
) {
  const source = data.sources.find((item) => item.id === upstreamId)
  if (!source) return '请选择已有的 API 上游。'
  if (!target) return '请填写上游模型 ID。'
  const issue = modelIssue([name, target])
  if (issue) return issue
  const rules = data.rules.filter((item) => item.upstreamId === upstreamId && item.id !== editing)
  if (rules.some((item) => item.name === name)) return '该上游的对外模型 ID 已存在。'
  if (name !== target) {
    if (!editing && source.ownModels.includes(name))
      return '别名与目录中的原始模型同名，请更换别名。'
    if (
      rules.some(
        (item) => item.target === name || (item.name === target && item.name !== item.target),
      )
    )
      return '别名只能指向原始模型，不能作为其他映射的目标。'
  }
  return ''
}
