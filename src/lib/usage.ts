import { isPlanTask, type Channel, type Usage } from './workspace'

export const hour = 3600000
export const intervals = ['近 24 小时', '近 7 天', '近 30 天', '全部时间'] as const

export function within(history: Usage[], interval: (typeof intervals)[number], now: number) {
  const limit = [24, 168, 720, Infinity][intervals.indexOf(interval)]
  return history.filter((h) => h.time >= now - limit * hour && h.time <= now)
}

export function usageChannels(channels: Pick<Channel, 'id' | 'name'>[], history: Usage[]) {
  const names = new Map(channels.map((c) => [c.id, c.name]))
  // 明细保存请求发生时的名称。筛选按 ID，改名后仍能看到同一渠道的旧记录。
  for (const h of history) {
    if (!h.channelId) names.set('none', '未记录渠道')
    else if (!names.has(h.channelId))
      names.set(
        h.channelId,
        (h.channelName ?? '历史渠道') + '（历史 · ' + h.channelId.slice(0, 6) + '）',
      )
  }
  return names
}

export function tokens(h: Usage) {
  return h.input + h.output
}
export function cost(h: Usage) {
  return h.cost ?? 0
}

const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 })

export function share(value: number, total: number) {
  if (total <= 0) return '—'
  const ratio = value / total
  if (ratio > 0 && ratio < 0.001) return '<0.1%'
  if (ratio < 1 && ratio > 0.999) return '>99.9%'
  return percent.format(ratio)
}

type CacheTotals = { cached: number; cacheInput: number }

export function addCacheUsage(totals: CacheTotals, h: Usage) {
  if (h.cacheReported === false || h.input <= 0) return
  totals.cached += h.cached
  totals.cacheInput += h.input
}

export function cacheTotals(history: Usage[]) {
  const totals = { cached: 0, cacheInput: 0 }
  for (const h of history) addCacheUsage(totals, h)
  return totals
}

export function summary(history: Usage[]) {
  const sum = (fn: (h: Usage) => number) => history.reduce((n, h) => n + fn(h), 0)
  return {
    requests: history.length,
    input: sum((h) => h.input),
    output: sum((h) => h.output),
    tokens: sum(tokens),
    ...cacheTotals(history),
    cost: history.length && history.every((h) => h.cost !== null) ? sum(cost) : null,
    duration: history.length ? Math.round(sum((h) => h.duration) / history.length) : 0,
  }
}

export function distribution(
  history: Usage[],
  dimension: (h: Usage) => string,
  metric: (h: Usage) => number,
) {
  const totals = new Map<string, number>()
  for (const h of history) {
    const key = dimension(h)
    totals.set(key, (totals.get(key) ?? 0) + metric(h))
  }
  return Array.from(totals)
}

export const columns = {
  'API 密钥': (h: Usage) => h.keyName,
  渠道: (h: Usage) => h.channelName ?? '—',
  模型: (h: Usage) => h.model,
  推理强度: (h: Usage) => h.strength,
  端点: (h: Usage) => h.endpoint,
  上游账号: (h: Usage) => h.accountName,
  请求类别: (h: Usage) => h.task,
  状态: (h: Usage) => String(h.status),
  分组: () => '私人分组',
  类型: (h: Usage) => (h.stream ? '流式' : '非流式'),
  计费模式: (h: Usage) =>
    isPlanTask(h.task) ? 'ChatGPT 套餐' : h.cost === null ? '未估算' : '按量估算',
  输入: (h: Usage) => String(h.input),
  输出: (h: Usage) => String(h.output),
  缓存: (h: Usage) => (h.cacheReported === false ? '—' : String(h.cached)),
  缓存命中率: (h: Usage) => (h.cacheReported === false ? '—' : share(h.cached, h.input)),
  TOKEN: (h: Usage) => String(tokens(h)),
  费用: (h: Usage) => (h.cost === null ? '—' : '$' + h.cost.toFixed(6)),
  延迟: (h: Usage) => h.duration + 'ms',
  时间: (h: Usage) => new Date(h.time).toLocaleString('zh-CN', { hour12: false }),
  IP: (h: Usage) => h.ip,
}
export type Column = keyof typeof columns
export const allColumns = Object.keys(columns) as Column[]

function csvCell(value: string) {
  // 电子表格软件可能将用户定义的名称解释为公式。
  const safe = /^\s*[=+\-@]|^[\t\r\n]/.test(value) ? "'" + value : value
  return '"' + safe.replaceAll('"', '""') + '"'
}
export function exportUsage(history: Usage[], fields: Column[]) {
  const rows = [fields, ...history.map((h) => fields.map((f) => columns[f](h)))]
  return '\ufeff' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n')
}
