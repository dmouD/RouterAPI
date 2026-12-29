import { useState, type CSSProperties } from 'react'
import { useSearchParams } from 'react-router'
import { Download, Inbox, LayoutGrid, RotateCcw } from 'lucide-react'
import { ManageUsage } from '../components/PlanChat'
import { useWorkspace } from '../components/Workspace'
import { Choices, Modal, PageTitle, Refresh, Select, Skeleton } from '../components/ui'
import {
  addCacheUsage,
  allColumns,
  cacheTotals,
  columns,
  cost,
  distribution,
  exportUsage,
  intervals,
  share,
  summary,
  tokens,
  usageChannels,
  within,
  type Column,
} from '../lib/usage'
import { isPlanTask, type Usage as Record } from '../lib/workspace'
import { download } from '../lib/browser'
import '../styles/usage.css'

type Metric = '按 Token' | '按估算费用'

function cacheNote(cached: number, cacheInput: number) {
  return cacheInput
    ? `缓存 ${cached.toLocaleString()} / 输入 ${cacheInput.toLocaleString()} · 仅统计已上报数据`
    : '仅统计已上报数据'
}

function Trend({ history }: { history: Record[] }) {
  const [granularity, setGranularity] = useState('按小时')
  const hourly = granularity === '按小时'
  const buckets = new Map<
    number,
    { input: number; output: number; cached: number; cacheInput: number; count: number }
  >()
  for (const h of history) {
    const date = new Date(h.time)
    const key = hourly ? date.setMinutes(0, 0, 0) : date.setHours(0, 0, 0, 0)
    const bucket = buckets.get(key) ?? { input: 0, output: 0, cached: 0, cacheInput: 0, count: 0 }
    bucket.input += h.input
    bucket.output += h.output
    addCacheUsage(bucket, h)
    bucket.count++
    buckets.set(key, bucket)
  }
  const slots = Array.from(buckets).sort(([a], [b]) => b - a)
  const max = slots.reduce((peak, [, item]) => Math.max(peak, item.input + item.output), 1)
  const step = Math.max(1, Math.ceil(slots.length / 7))
  const tick = (time: number) => {
    const d = new Date(time)
    const day = d.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })
    return hourly ? day + ' ' + d.getHours() + ':00' : day
  }
  return (
    <section className="usage-trend">
      <div className="sub">
        <h2>Token 使用趋势</h2>
        <div className="row wrap usage-trend-tools">
          <span className="legend">
            <i /> 输入
          </span>
          <span className="legend out">
            <i /> 输出
          </span>
          <Select
            label="粒度"
            value={granularity}
            onChange={(v) => setGranularity(v === '按天' ? '按天' : '按小时')}
            options={['按小时', '按天']}
          />
        </div>
      </div>
      {!slots.length ? (
        <p className="usage-empty-note">暂无数据</p>
      ) : (
        <>
          <div className="chartwrap">
            <div
              className="hist"
              style={{ '--n': slots.length } as CSSProperties}
              role="region"
              aria-label="各时段的 Token 用量"
            >
              {slots.map(([time, item], i) => {
                const total = item.input + item.output
                const date = tick(time)
                const tip = [
                  date,
                  `${item.count} 次请求`,
                  `输入 ${item.input} / 输出 ${item.output}`,
                  `缓存命中率 ${share(item.cached, item.cacheInput)}`,
                  cacheNote(item.cached, item.cacheInput),
                ].join(' · ')
                return (
                  <div className="bin" key={time} title={tip} tabIndex={0} aria-label={tip}>
                    <div style={{ height: (total / max) * 100 + '%' }}>
                      <i style={{ height: (item.input / (total || 1)) * 100 + '%' }} />
                    </div>
                    <small>{i % step ? '' : hourly ? date.split(' ')[1] : date}</small>
                  </div>
                )
              })}
            </div>
          </div>
          <small className="readout">输入包含缓存 · 移到柱形上查看各时段数据</small>
        </>
      )}
    </section>
  )
}

function Distribution({
  title,
  history,
  group,
  metric,
}: {
  title: string
  history: Record[]
  group: (h: Record) => string
  metric: Metric
}) {
  const unpriced = metric === '按估算费用' && history.some((h) => h.cost === null)
  const items = unpriced ? [] : distribution(history, group, metric === '按 Token' ? tokens : cost)
  items.sort((a, b) => b[1] - a[1])
  const total = items.reduce((sum, [, value]) => sum + value, 0)
  return (
    <div className="usage-dist-group">
      <div className="sub">
        <h2>{title}</h2>
      </div>
      {!items.length ? (
        <small className="usage-dist-empty">
          {unpriced ? '部分请求没有计价信息，暂时无法汇总' : '暂无数据'}
        </small>
      ) : (
        items.map(([name, n]) => (
          <div className="dist" key={name}>
            <div className="between">
              <span>{name}</span>
              <small>
                {metric === '按 Token' ? n.toLocaleString() : '$' + n.toFixed(4)} ·{' '}
                {share(n, total)}
              </small>
            </div>
            <div>
              <i style={{ width: (100 * n) / (total || 1) + '%' }} />
            </div>
          </div>
        ))
      )}
    </div>
  )
}

function LogTable({ history }: { history: Record[] }) {
  const { workspace } = useWorkspace()
  const [filters, setFilters] = useState<string[]>([])
  const [page, setPage] = useState(1)
  const [limit, setLimit] = useState(20)
  const [fields, setFields] = useState<Column[]>(allColumns)
  const [showColumns, setShowColumns] = useState(false)
  const [sort, setSort] = useState<'时间' | '模型'>('时间')
  const [asc, setAsc] = useState(false)
  const keys = new Map([
    ...workspace.keys.map((k) => [k.id, k.name] as const),
    ...history.map((h) => [h.keyId, h.keyName] as const),
  ])
  const options = [
    ['API 密钥', '全部密钥', Array.from(keys)],
    ['模型', '全部模型', Array.from(new Set(history.map((h) => h.model)))],
    ['分组', '全部分组', ['私人分组']],
    ['类型', '全部类型', ['流式', '非流式']],
    ['请求类别', '全部请求', Array.from(new Set(history.map(columns.请求类别)))],
    ['状态', '全部状态', Array.from(new Set(history.map(columns.状态)))],
    ['计费模式', '全部计费模式', ['未估算', '按量估算', 'ChatGPT 套餐']],
  ] as const
  const filtered = history
    .filter((h) =>
      filters.every(
        (val, i) =>
          !val ||
          [
            h.keyId,
            h.model,
            '私人分组',
            columns.类型(h),
            columns.请求类别(h),
            columns.状态(h),
            columns.计费模式(h),
          ][i] === val,
      ),
    )
    .sort(
      (a, b) =>
        (asc ? 1 : -1) * (sort === '时间' ? a.time - b.time : a.model.localeCompare(b.model)),
    )
  const pages = Math.max(1, Math.ceil(filtered.length / limit))
  const activePage = Math.min(page, pages)
  const rows = filtered.slice((activePage - 1) * limit, activePage * limit)
  const selectedCache = filters.some(Boolean) ? cacheTotals(filtered) : null
  const resetFilters = () => {
    setFilters([])
    setPage(1)
  }
  return (
    <section className="stack filters usage-logs">
      <div className="sub">
        <h2>请求明细</h2>
        <div className="row wrap usage-log-actions">
          <button className="btn small" onClick={resetFilters}>
            <RotateCcw />
            重置
          </button>
          <button className="btn small" onClick={() => setShowColumns(true)}>
            <LayoutGrid />
            列设置
          </button>
          <button
            className="btn small"
            disabled={!filtered.length}
            onClick={() =>
              download('usage.csv', exportUsage(filtered, fields), 'text/csv;charset=utf-8')
            }
          >
            <Download />
            导出 CSV
          </button>
        </div>
      </div>
      <div className="logfilter">
        {options.map(([label, empty, items], i) => (
          <div className="field" key={label}>
            <Select
              label={label}
              value={filters[i] || ''}
              onChange={(value) => {
                const next = filters.slice()
                next[i] = value
                setFilters(next)
                setPage(1)
              }}
              options={[
                { value: '', label: empty },
                ...items.map((item) =>
                  typeof item === 'string' ? item : { value: item[0], label: item[1] },
                ),
              ]}
            />
          </div>
        ))}
      </div>
      {selectedCache && (
        <small className="usage-filter-cache" aria-live="polite">
          筛选结果 · 缓存命中率{' '}
          <strong>{share(selectedCache.cached, selectedCache.cacheInput)}</strong> ·{' '}
          {cacheNote(selectedCache.cached, selectedCache.cacheInput)}
        </small>
      )}
      <div className="tablebox" role="region" aria-label="请求明细表" tabIndex={0}>
        <table>
          <thead>
            <tr>
              {fields.map((f) => (
                <th key={f}>
                  {f === '时间' || f === '模型' ? (
                    <button
                      type="button"
                      className="th-sort"
                      onClick={() => {
                        setAsc(sort === f ? !asc : true)
                        setSort(f)
                        setPage(1)
                      }}
                    >
                      {f} {sort === f ? (asc ? '↑' : '↓') : '↕'}
                    </button>
                  ) : (
                    f
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                {fields.map((f) => (
                  <td key={f}>
                    {f === '状态' ? (
                      <span
                        className={
                          'usage-status' + (row.status >= 200 && row.status < 300 ? ' success' : '')
                        }
                      >
                        {columns[f](row)}
                      </span>
                    ) : (
                      <span className="usage-cell">{columns[f](row)}</span>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && (
          <div className="empty">
            <Inbox size={26} aria-hidden="true" />
            <p>暂无使用记录</p>
          </div>
        )}
      </div>
      <div className="between wrap usage-log-foot">
        <div className="row wrap usage-limit">
          <small>共 {filtered.length} 条</small>
          <Select
            label="每页条数"
            value={String(limit)}
            onChange={(v) => {
              setLimit(Number(v))
              setPage(1)
            }}
            options={[10, 20, 50, 100].map((n) => ({ value: String(n), label: n + ' 条 / 页' }))}
          />
        </div>
        <div className="row pager">
          <button
            className="btn small"
            disabled={activePage === 1}
            onClick={() => setPage(activePage - 1)}
          >
            上一页
          </button>
          <small>
            {activePage} / {pages}
          </small>
          <button
            className="btn small"
            disabled={activePage === pages}
            onClick={() => setPage(activePage + 1)}
          >
            下一页
          </button>
        </div>
      </div>
      {showColumns && (
        <Modal title="列设置" onClose={() => setShowColumns(false)}>
          <div className="stack">
            <div className="grid-3">
              {allColumns.map((f) => (
                <label key={f} className="row">
                  <input
                    type="checkbox"
                    checked={fields.includes(f)}
                    disabled={fields.length === 1 && fields[0] === f}
                    onChange={(e) =>
                      setFields(
                        allColumns.filter((c) => (c === f ? e.target.checked : fields.includes(c))),
                      )
                    }
                  />
                  {f}
                </label>
              ))}
            </div>
            <div className="dialog-actions">
              <button className="btn" onClick={() => setFields(allColumns)}>
                恢复全部
              </button>
              <button className="btn primary" onClick={() => setShowColumns(false)}>
                完成
              </button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  )
}

type Interval = (typeof intervals)[number]
function UsageContent({
  interval,
  scope,
  names,
}: {
  interval: Interval
  scope: string
  names: Map<string, string>
}) {
  const { workspace } = useWorkspace()
  const [metric, setMetric] = useState<Metric>('按 Token')
  const history = within(workspace.history, interval, Date.now()).filter(
    (h) => !scope || (h.channelId ?? 'none') === scope,
  )
  const info = summary(history)
  const stats = [
    ['总请求数', info.requests.toLocaleString(), interval],
    [
      '总 Token',
      info.tokens.toLocaleString(),
      `输入 ${info.input.toLocaleString()} · 输出 ${info.output.toLocaleString()}`,
    ],
    [
      '估算费用',
      info.cost === null ? '—' : '$' + info.cost.toFixed(6),
      info.cost === null ? (!history.length ? '暂无记录' : '部分请求未计价') : '以上游账单为准',
    ],
    ['平均耗时', history.length ? info.duration + ' ms' : '—', '含网络与上游耗时'],
    ['缓存命中率', share(info.cached, info.cacheInput), cacheNote(info.cached, info.cacheInput)],
  ]
  return (
    <div className="usage">
      <div className="metrics stats">
        {stats.map(([title, n, sub]) => (
          <div className="usage-stat" key={title}>
            <span>{title}</span>
            <strong key={n}>{n}</strong>
            <small>{sub}</small>
          </div>
        ))}
      </div>
      <Trend history={history} />
      <section className="usage-dist-section">
        <div className="sub">
          <h2>使用分布</h2>
          <Choices
            items={['按 Token', '按估算费用']}
            value={metric}
            change={setMetric}
            label="分布统计方式"
            variant="seg"
          />
        </div>
        <div className="usage-distribution distributions">
          <Distribution title="模型分布" history={history} group={(h) => h.model} metric={metric} />
          <Distribution
            title="渠道分布"
            history={history}
            group={(h) => names.get(h.channelId ?? 'none') ?? '未记录渠道'}
            metric={metric}
          />
          <Distribution title="端点分布" history={history} group={columns.端点} metric={metric} />
        </div>
        {metric === '按估算费用' && (
          <small className="usage-dist-note">
            仅在全部请求都有计价信息时汇总费用；套餐不按 API 单价估算。
          </small>
        )}
      </section>
      <LogTable history={history} />
    </div>
  )
}

function UsageLoading() {
  return (
    <div className="usage usage-loading" role="status">
      <span className="loading-label">正在加载使用记录…</span>
      <div className="metrics stats" aria-hidden="true">
        {[0, 1, 2, 3, 4].map((i) => (
          <div className="skeleton-item" key={i}>
            <i />
            <span />
          </div>
        ))}
      </div>
      <div className="usage-loading-panel" aria-hidden="true">
        <Skeleton />
      </div>
    </div>
  )
}

export function Usage() {
  const { workspace, routePending } = useWorkspace()
  const [interval, setIntervalName] = useState<Interval>('近 24 小时')
  const [params, setParams] = useSearchParams()
  const scope = params.get('channel') ?? ''
  const names = usageChannels(workspace.channels, workspace.history)
  const missing = !!scope && !names.has(scope)
  return (
    <>
      <PageTitle title="使用记录">
        {workspace.history.some((h) => isPlanTask(h.task)) && <ManageUsage />}
        <Refresh />
        <Select
          label="统计渠道"
          className="usage-channel"
          value={scope}
          options={[
            { value: '', label: '全部渠道' },
            ...Array.from(names, ([value, label]) => ({ value, label })),
            ...(missing ? [{ value: scope, label: '未找到该渠道', disabled: true }] : []),
          ]}
          onChange={(value) => {
            const next = new URLSearchParams(params)
            if (value) next.set('channel', value)
            else next.delete('channel')
            setParams(next)
          }}
        />
        <div className="row usage-range">
          <Select
            label="时间范围"
            value={interval}
            onChange={(v) => {
              const next = intervals.find((t) => t === v)
              if (next) setIntervalName(next)
            }}
            options={intervals}
          />
        </div>
      </PageTitle>
      {routePending ? (
        <UsageLoading />
      ) : (
        <UsageContent key={scope} interval={interval} scope={scope} names={names} />
      )}
    </>
  )
}
