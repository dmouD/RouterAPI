import { useState } from 'react'
import {
  ChartColumn,
  CircleDollarSign,
  Clock3,
  FileText,
  Box,
  Inbox,
  LayoutGrid,
} from 'lucide-react'
import { ManageUsage } from '../components/PlanChat'
import { useWorkspace } from '../components/Workspace'
import { Choices, Modal, PageTitle, Refresh, Skeleton } from '../components/ui'
import {
  allColumns,
  columns,
  cost,
  distribution,
  exportUsage,
  intervals,
  summary,
  tokens,
  within,
  type Column,
} from '../lib/usage'
import { isPlanTask, type Usage as Record } from '../lib/workspace'
import { download } from '../lib/browser'
import '../styles/usage.css'

function Distribution({
  title,
  history,
  group,
  trend = false,
}: {
  title: string
  history: Record[]
  group: (h: Record) => string
  trend?: boolean
}) {
  const [metric, setMetric] = useState<'按 Token' | '按估算费用'>('按 Token')
  const unpriced = metric === '按估算费用' && history.some((h) => h.cost === null)
  const items = unpriced ? [] : distribution(history, group, metric === '按 Token' ? tokens : cost)
  const max = Math.max(...items.map(([, value]) => value), 0)
  return (
    <section className="panel plot">
      <div className="row between wrap">
        <h3>{title}</h3>
        {!trend && (
          <Choices
            items={['按 Token', '按估算费用']}
            value={metric}
            change={setMetric}
            label={title + '单位'}
          />
        )}
      </div>
      {!items.length ? (
        <p>{unpriced ? '部分请求没有计价信息，暂时无法汇总' : '暂无数据'}</p>
      ) : (
        <div className="bars">
          {items.map(([name, n]) => (
            <div key={name}>
              <div className="row between">
                <span>{name}</span>
                <b>{metric === '按 Token' ? n.toLocaleString() : '$' + n.toFixed(6)}</b>
              </div>
              <div className="track">
                <div style={{ transform: 'scaleX(' + n / (max || 1) + ')' }} />
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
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
    ['API 密钥', '请选择', Array.from(keys)],
    ['模型', '请选择', Array.from(new Set(history.map((h) => h.model)))],
    ['分组', '请选择', ['私人分组']],
    ['类型', '请选择', ['流式', '非流式']],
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
  return (
    <>
      <div className="panel log-filters">
        <div className="filter-fields">
          {options.map(([label, empty, items], i) => (
            <label className="field" key={label}>
              {label}
              <select
                value={filters[i] || ''}
                onChange={(e) => {
                  const next = filters.slice()
                  next[i] = e.target.value
                  setFilters(next)
                  setPage(1)
                }}
              >
                <option value="">{empty}</option>
                {items.map((item) =>
                  typeof item === 'string' ? (
                    <option key={item}>{item}</option>
                  ) : (
                    <option key={item[0]} value={item[0]}>
                      {item[1]}
                    </option>
                  ),
                )}
              </select>
            </label>
          ))}
        </div>
        <div className="row wrap refresh-small">
          <Refresh>刷新</Refresh>
          <button
            className="btn small"
            onClick={() => {
              setFilters([])
              setPage(1)
            }}
          >
            重置
          </button>
          <button className="btn small" onClick={() => setShowColumns(true)}>
            <LayoutGrid />
            列设置
          </button>
          <button
            className="btn green small"
            onClick={() =>
              download('usage.csv', exportUsage(filtered, fields), 'text/csv;charset=utf-8')
            }
          >
            导出 CSV
          </button>
        </div>
      </div>
      <div className="panel logs">
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                {fields.map((f) => (
                  <th key={f}>
                    {f === '时间' || f === '模型' ? (
                      <button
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
                    <td key={f}>{columns[f](row)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!rows.length && (
          <div className="empty">
            <Inbox />
            暂无使用记录
          </div>
        )}
        <div className="panel-foot">
          <div className="row wrap">
            共 {filtered.length} 条记录{' '}
            <label className="row">
              每页
              <select
                aria-label="每页条数"
                value={limit}
                onChange={(e) => {
                  setLimit(Number(e.target.value))
                  setPage(1)
                }}
              >
                {[10, 20, 50, 100].map((n) => (
                  <option key={n} value={n}>
                    {n} 条
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="row">
            <button
              className="btn small"
              disabled={activePage === 1}
              onClick={() => setPage(activePage - 1)}
            >
              上一页
            </button>
            {activePage} / {pages}
            <button
              className="btn small"
              disabled={activePage === pages}
              onClick={() => setPage(activePage + 1)}
            >
              下一页
            </button>
          </div>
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
    </>
  )
}

function UsageContent() {
  const { workspace } = useWorkspace()
  const [interval, setIntervalName] = useState<(typeof intervals)[number]>('近 24 小时')
  const [granularity, setGranularity] = useState('按小时')
  const history = within(workspace.history, interval, Date.now())
  const info = summary(history)
  const stats = [
    ['总请求数', info.requests, '所选范围内', FileText],
    [
      '总 Token',
      info.tokens,
      `输入: ${info.input} / 输出: ${info.output} / 缓存: ${info.cached}`,
      Box,
    ],
    [
      '估算费用',
      info.cost === null ? '—' : '$' + info.cost.toFixed(6),
      info.cost === null ? '缺少单价或用量' : '以上游账单为准',
      CircleDollarSign,
    ],
    ['平均耗时', info.duration + 'ms', '含代理与上游耗时', Clock3],
  ] as const
  return (
    <div className="usage">
      <div className="grid-4">
        {stats.map(([title, n, info, Icon]) => (
          <section className="panel usage-stat" key={title}>
            <span className="symbol">
              <Icon />
            </span>
            <div>
              <small>{title}</small>
              <strong key={n}>{n}</strong>
              <small>{info}</small>
            </div>
          </section>
        ))}
      </div>
      <div className="panel range row between wrap">
        <label className="row">
          时间范围
          <select
            value={interval}
            onChange={(e) => setIntervalName(intervals[e.target.selectedIndex])}
          >
            {intervals.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </label>
        <label className="row">
          粒度
          <select value={granularity} onChange={(e) => setGranularity(e.target.value)}>
            <option>按小时</option>
            <option>按天</option>
          </select>
        </label>
      </div>
      <div className="grid-2">
        <Distribution title="模型分布" history={history} group={(h) => h.model} />
        <Distribution title="分组使用分布" history={history} group={columns.分组} />
        <Distribution title="端点分布" history={history} group={columns.端点} />
        <Distribution
          title="Token 使用趋势"
          history={history.slice().reverse()}
          trend
          group={(h) => {
            const date = new Date(h.time)
            return (
              date.toLocaleDateString('zh-CN') +
              (granularity === '按小时' ? ` ${date.getHours()}:00` : '')
            )
          }}
        />
      </div>
      <LogTable history={history} />
    </div>
  )
}

function UsageLoading() {
  return (
    <div className="usage usage-loading" role="status">
      <Skeleton layout="summary" />
      <div className="panel range row">
        <span className="loading-label">正在加载使用记录…</span>
      </div>
      <div className="grid-2" aria-hidden="true">
        {[0, 1, 2, 3].map((i) => (
          <div className="panel plot" key={i}>
            <Skeleton />
          </div>
        ))}
      </div>
    </div>
  )
}

export function Usage() {
  const { workspace, routePending } = useWorkspace()
  return (
    <>
      <PageTitle
        icon={ChartColumn}
        eyebrow="USAGE ANALYTICS"
        title="使用记录"
        description="查看账号池请求与本机对话的用量、耗时和状态。ChatGPT 套餐不按 API 单价估算。"
      >
        {workspace.history.some((h) => isPlanTask(h.task)) && (
          <div className="row wrap">
            <span className="muted">ChatGPT 套餐</span>
            <ManageUsage />
          </div>
        )}
      </PageTitle>
      {routePending ? <UsageLoading /> : <UsageContent />}
    </>
  )
}
