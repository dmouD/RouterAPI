import type { AlertItem } from './admin-alerts'

const format = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })
const n = (value: number) => format.format(value)

export function alertReading(row: AlertItem) {
  const { value, samples, baseline, threshold } = row
  switch (row.kind) {
    case 'upstream':
      return `失败率 ${n(value)}% · ${n(samples)} 次有效尝试 · 阈值 ${threshold}%`
    case 'latency':
      return `P95 ${n(value)} 秒 · ${n(samples)} 份首字样本 · 阈值 ${threshold} 秒`
    case 'cache':
      return (
        (baseline === null ? '' : `从 ${n(baseline)}% 降到 ${n(baseline - value)}% · `) +
        `下降 ${n(value)} 个百分点 · ${n(samples)} 份近期报告`
      )
    case 'concurrency':
      return `占用 ${n(value)}% · 并发 ${n(samples)} / ${baseline === null ? '—' : n(baseline)} · 阈值 ${threshold}%`
    case 'plan':
      return `${n(value)} 个账号明确达到额度限制 · 阈值 ${threshold} 个`
    case 'isp':
      return `${n(value)} 条线路连续检测失败 · 阈值 ${threshold} 条`
    case 'system':
      return row.storage === 'writes'
        ? '检测到数据库写入失败，请检查存储状态'
        : `可用空间 ${n(value)} MiB · 阈值 ${threshold} MiB`
  }
}
