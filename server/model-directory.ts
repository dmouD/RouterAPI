import type { ModelRule } from '../src/lib/admin-catalog.ts'
import type { Store } from './store.ts'

type Row = Omit<ModelRule, 'enabled'> & { enabled: number }

export function modelRules(db: Store, upstreamId?: string) {
  return db
    .all<Row>(
      'SELECT id,upstreamId,name,target,enabled,version FROM model_rules' +
        (upstreamId ? ' WHERE upstreamId=?' : '') +
        ' ORDER BY rowid',
      ...(upstreamId ? [upstreamId] : []),
    )
    .map((row) => ({ ...row, enabled: !!row.enabled }))
}

// 同一上游内只解析一层。原名停用后，对应别名也不可用。新增映射不改变账号的原始目录。
export function modelDirectory(rules: readonly ModelRule[]) {
  const byName = new Map(rules.map((rule) => [rule.name, rule]))
  const aliases = rules.filter((rule) => rule.name !== rule.target)
  const customized = aliases.length > 0 || rules.some((rule) => !rule.enabled)
  function native(id: string) {
    const rule = byName.get(id)
    return !rule || (rule.name === rule.target && rule.enabled)
  }
  function target(name: string) {
    const rule = byName.get(name)
    if (!rule) return name
    return rule.enabled && native(rule.target) ? rule.target : undefined
  }
  function visible(models: string[]) {
    if (!customized) return models
    const actual = new Set(models)
    return [
      ...models.filter(native),
      ...aliases
        .filter((rule) => actual.has(rule.target) && target(rule.name))
        .map((rule) => rule.name),
    ]
  }
  return { native, target, visible, customized }
}

// 每次读取工作空间或选择渠道时取新快照。同一请求中的多个账号共享解析结果。
export function directories(db: Store) {
  const cache = new Map<string, ReturnType<typeof modelDirectory>>()
  return (upstreamId: string) => {
    let directory = cache.get(upstreamId)
    if (!directory) {
      directory = modelDirectory(modelRules(db, upstreamId))
      cache.set(upstreamId, directory)
    }
    return directory
  }
}
