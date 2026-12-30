import { useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import {
  Activity,
  ArrowLeftRight,
  Database,
  FileChartColumn,
  Link2,
  MessagesSquare,
} from 'lucide-react'
import { AdminPager, AdminRefresh, AdminState, AdminTable } from '../components/AdminUI'
import { PageTitle, Select, TextLink } from '../components/ui'
import { useAdminPolling } from '../components/useAdminMonitor'
import { useWorkspace } from '../components/Workspace'
import {
  adminCacheSchema,
  cacheScopes,
  canAdmin,
  monitorRanges,
  switchLabels,
  type AdminCacheData,
  type CacheScope,
  type MonitorRange,
} from '../lib/workspace'
import { share } from '../lib/usage'
import '../styles/admin-analytics.css'
import '../styles/admin-monitor.css'
import '../styles/admin-cache.css'

const rangeNames: Record<MonitorRange, string> = {
  '5m': '近 5 分钟',
  '15m': '近 15 分钟',
  '1h': '近 1 小时',
  '24h': '近 24 小时',
  '7d': '近 7 天',
}
const scopes: Record<CacheScope, string> = {
  all: '全部账号',
  api: 'API Key',
  chatgpt: 'ChatGPT 套餐',
}
const count = (n: number) => n.toLocaleString('zh-CN')
const clock = new Intl.DateTimeFormat('zh-CN', { timeStyle: 'medium', hourCycle: 'h23' })
const day = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})
function Overview({ active, totals: t }: AdminCacheData) {
  const events = (n: number) => (t.tracked ? count(n) : '—')
  const stats = [
    {
      icon: Database,
      label: '缓存命中率',
      value: share(t.cached, t.cacheInput),
      note: t.cacheInput ? '命中 ' + count(t.cached) + ' Token' : '暂无缓存明细',
    },
    {
      icon: Link2,
      label: '会话绑定复用率',
      value: share(t.reused, t.opportunities),
      note: t.opportunities
        ? count(t.reused) + ' / ' + count(t.opportunities) + ' 次可复用'
        : '暂无可复用绑定',
    },
    {
      icon: FileChartColumn,
      label: '缓存报告覆盖率',
      value: share(t.reported, t.inputs),
      note: t.inputs
        ? count(t.reported) + ' / ' + count(t.inputs) + ' 次有输入用量'
        : '暂无有效输入用量',
    },
    {
      icon: MessagesSquare,
      label: '当前活跃会话',
      value: count(active),
      note: '本实例未过期的绑定',
    },
  ]
  return (
    <section className="stack" aria-label="缓存与会话指标">
      <div className="admin-stats">
        {stats.map(({ icon: Icon, label, value, note }) => (
          <div key={label} className="admin-stat">
            <span className="row">
              <Icon size={15} aria-hidden="true" />
              {label}
            </span>
            <strong>{value}</strong>
            <small>{note}</small>
          </div>
        ))}
      </div>
      <dl className="admin-readings">
        <div>
          <dt>自动调度的会话请求</dt>
          <dd>
            {count(t.tracked)} <small>/ {count(t.requests)} 次请求</small>
          </dd>
        </div>
        <div>
          <dt>新建会话</dt>
          <dd>{events(t.created)}</dd>
        </div>
        <div>
          <dt>绑定过期</dt>
          <dd>{events(t.expired)}</dd>
        </div>
        <div>
          <dt>账号切换</dt>
          <dd>{events(t.accountChanges)}</dd>
        </div>
        <div>
          <dt>渠道切换</dt>
          <dd>{events(t.channelChanges)}</dd>
        </div>
      </dl>
    </section>
  )
}

function Trend({ trend, range, now }: AdminCacheData) {
  const [cursor, move] = useState<number>()
  const fmt = ['24h', '7d'].includes(range) ? day : clock
  const last = trend.reduce((pos, r, i) => (r.cacheInput > 0 || r.opportunities > 0 ? i : pos), -1)
  const pos = Math.min(cursor ?? last, trend.length - 1)
  const reading = trend[pos]
  const text =
    reading &&
    fmt.format(reading.time) +
      ' – ' +
      fmt.format(trend[pos + 1]?.time ?? now) +
      ' · 命中 ' +
      share(reading.cached, reading.cacheInput) +
      ' · 复用 ' +
      share(reading.reused, reading.opportunities) +
      ' · 切换账号 ' +
      count(reading.accountChanges) +
      ' 次'
  return (
    <section className="panel admin-trend cache-trend">
      <div className="between">
        <h2>命中与复用趋势</h2>
        <div className="row">
          <small>缓存命中</small>
          <small>绑定复用</small>
        </div>
      </div>
      {last < 0 ? (
        <div className="admin-chart-empty">
          <Activity aria-hidden="true" />
          所选时段暂无比率样本
        </div>
      ) : (
        <>
          <div className="admin-plot">
            <div className="admin-plot-axis" aria-hidden="true">
              <span>100%</span>
              <span>0</span>
            </div>
            <div className="admin-plot-bars">
              {trend.map((r, i) => (
                <div key={i} aria-hidden="true" data-selected={pos === i}>
                  <span
                    style={
                      r.cacheInput ? { height: (100 * r.cached) / r.cacheInput + '%' } : undefined
                    }
                  />
                  <span
                    style={
                      r.opportunities
                        ? { height: (100 * r.reused) / r.opportunities + '%' }
                        : undefined
                    }
                  />
                </div>
              ))}
              <input
                type="range"
                min={0}
                max={trend.length - 1}
                value={pos}
                aria-label="查看时段命中与复用"
                aria-valuetext={text}
                onChange={(e) => move(e.currentTarget.valueAsNumber)}
                onPointerMove={(e) => {
                  if (e.pointerType !== 'mouse' || e.buttons) return
                  const box = e.currentTarget.getBoundingClientRect()
                  move(
                    Math.max(
                      0,
                      Math.min(
                        trend.length - 1,
                        Math.floor(((e.clientX - box.left) / box.width) * trend.length),
                      ),
                    ),
                  )
                }}
              />
            </div>
            <div className="admin-plot-times" aria-hidden="true">
              <span>{fmt.format(trend[0].time)}</span>
              <span>{fmt.format(trend[Math.floor(trend.length / 2)].time)}</span>
              <span>{fmt.format(now)}</span>
            </div>
          </div>
          <small>{text}</small>
        </>
      )}
    </section>
  )
}
function Reasons({ totals: t, reasons, diagnostics }: AdminCacheData & { diagnostics?: string }) {
  return (
    <section className="panel admin-trend monitor-errors cache-reasons">
      <div className="between">
        <h2>账号切换原因</h2>
        <small>{t.tracked ? '共 ' + count(t.accountChanges) + ' 次' : '暂无会话样本'}</small>
      </div>
      {!reasons.length ? (
        <div className="admin-chart-empty">
          <ArrowLeftRight aria-hidden="true" />
          {t.tracked ? '所选时段未发生账号切换' : '暂无可分析的切换记录'}
        </div>
      ) : (
        <ol aria-label="账号切换分布" tabIndex={reasons.length > 4 ? 0 : undefined}>
          {reasons.map(({ reason, count: n }) => (
            <li key={reason}>
              {diagnostics ? (
                <Link className="text-link" to={diagnostics + '&switchReason=' + reason}>
                  {switchLabels[reason]}
                </Link>
              ) : (
                <span>{switchLabels[reason]}</span>
              )}
              <span>{count(n)} 次</span>
              <div aria-hidden="true">
                <i style={{ width: (100 * n) / t.accountChanges + '%' }} />
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}
function Models({ models }: AdminCacheData) {
  const [requested, setPage] = useState(1)
  const pageSize = 20
  const page = Math.min(requested, Math.max(1, Math.ceil(models.length / pageSize)))
  return (
    <section className="stack">
      <div className="between">
        <h2>按模型分析</h2>
        <small>按客户端模型名汇总 · 仅统计网关推理</small>
      </div>
      {models.length ? (
        <>
          <AdminTable
            label="模型缓存分析"
            rows={models.slice((page - 1) * pageSize, page * pageSize)}
            rowKey={(r) => r.model}
            columns={[
              ['模型', (r) => <span className="monitor-name">{r.model}</span>],
              ['请求', (r) => count(r.requests)],
              ['输入 Token', (r) => (r.inputs ? count(r.input) : '—')],
              ['缓存 Token', (r) => (r.reported ? count(r.cached) : '—')],
              ['命中率', (r) => share(r.cached, r.cacheInput)],
              ['报告覆盖率', (r) => share(r.reported, r.inputs)],
              ['绑定复用率', (r) => share(r.reused, r.opportunities)],
              ['账号切换', (r) => (r.tracked ? count(r.accountChanges) : '—')],
            ]}
          />
          {models.length > pageSize && (
            <AdminPager page={page} pageSize={pageSize} total={models.length} onChange={setPage} />
          )}
        </>
      ) : (
        <p>所选时段内暂无已分配上游的网关推理请求。</p>
      )}
    </section>
  )
}

export function AdminCache() {
  const {
    workspace: { user },
  } = useWorkspace()
  const [params, setParams] = useSearchParams()
  const range = monitorRanges.find((r) => r === params.get('range')) ?? '24h'
  const scope = cacheScopes.find((s) => s === params.get('scope')) ?? 'all'
  const query = useAdminPolling(
    'cache',
    { range, scope },
    adminCacheSchema,
    30_000,
    (d) => d.range === range && d.scope === scope,
  )
  const data = query.data
  const diagnostics = new URLSearchParams({ range, view: 'inference', source: 'gateway' })
  if (scope !== 'all') diagnostics.set('scope', scope)
  const destination = canAdmin(user, 'diagnostics')
    ? '/admin/diagnostics?' + diagnostics
    : undefined
  return (
    <div className="admin-stack monitor-page cache-page">
      <PageTitle title="缓存分析">
        <small>{data && clock.format(data.now) + ' 更新 · '}每 30 秒刷新</small>
        <AdminRefresh {...query} />
      </PageTitle>
      <div className="between">
        <div className="admin-filters">
          <Select
            label="时间范围"
            options={monitorRanges.map((value) => ({ value, label: rangeNames[value] }))}
            value={range}
            onChange={(range) => setParams({ range, scope })}
          />
          <Select
            label="账号类型"
            options={cacheScopes.map((value) => ({ value, label: scopes[value] }))}
            value={scope}
            onChange={(scope) => setParams({ range, scope })}
          />
        </div>
        {destination && <TextLink to={destination}>请求诊断</TextLink>}
      </div>
      <AdminState {...query} />
      {data && (
        <>
          <Overview {...data} />
          <div className="admin-charts">
            <Trend key={range + scope} {...data} />
            <Reasons {...data} diagnostics={destination} />
          </div>
          <Models key={range + scope} {...data} />
          <details className="monitor-help">
            <summary>如何理解缓存和会话指标</summary>
            <p>
              缓存命中率按已报告缓存明细的输入 Token
              加权。覆盖率按有正输入用量的请求计数。明确报告零命中会计入样本，缺少数据时显示 —。
            </p>
            <p>
              绑定复用率按自动调度时已有绑定的首次选择计算。复用账号无法保证 Prompt Cache
              命中。新会话、空闲 60
              分钟后再次访问、显式指定账号、按请求轮询和无会话标识的请求不参与复用率计算。
            </p>
            <p>
              活跃会话是当前内存中的有效绑定，重启会清空。过期仅统计再次访问时检测到的过期绑定。切换统计包含同一请求内的换号，历史记录缺少调度事件时不推算。页面不展示会话标识或对话内容。
            </p>
          </details>
        </>
      )}
    </div>
  )
}
