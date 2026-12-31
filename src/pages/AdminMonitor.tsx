import { useLayoutEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import {
  Activity,
  ArrowLeft,
  ChevronRight,
  CircleCheck,
  Database,
  Network,
  Timer,
} from 'lucide-react'
import { AdminRefresh, AdminState, AdminTable, adminTime } from '../components/AdminUI'
import { useAdminMonitor } from '../components/useAdminMonitor'
import { Choices, PageTitle, Select, TextLink } from '../components/ui'
import { useWorkspace } from '../components/Workspace'
import {
  canAdmin,
  diagnosticReasonLabels,
  monitorRanges,
  monitorSnapshotMs,
  monitorThresholds,
  type AdminMonitorData,
  type MonitorRange,
  type MonitorUpstream,
} from '../lib/workspace'
import { share } from '../lib/usage'
import '../styles/admin-analytics.css'
import '../styles/admin-monitor.css'

const rangeLabels: Record<MonitorRange, string> = {
  '5m': '近 5 分钟',
  '15m': '近 15 分钟',
  '1h': '近 1 小时',
  '24h': '近 24 小时',
  '7d': '近 7 天',
}
const rangeOptions = monitorRanges.map((value) => ({ value, label: rangeLabels[value] }))
const healthLabels: Record<MonitorUpstream['health'], string> = {
  none: '暂无样本',
  low: '样本较少',
  healthy: '正常',
  degraded: '表现下降',
  unhealthy: '异常',
}
const clock = new Intl.DateTimeFormat('zh-CN', { timeStyle: 'medium', hourCycle: 'h23' })
const day = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})
const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })
const compact = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 })
const count = (n: number) => number.format(n)
const rate = (n: number) => (n > 0 && n < 0.01 ? '<0.01' : count(n))
const ms = (n: number | null) => (n === null ? '—' : count(n) + ' ms')
const trendMetrics = ['请求量', 'Token', '首字延迟', '总耗时'] as const

function Summary({ totals: t, inFlight, upstreamId, peak }: AdminMonitorData) {
  const total = upstreamId ? '次尝试' : '次请求'
  const stats = [
    {
      icon: Network,
      label: '当前并发',
      value: count(inFlight),
      note: '调度时并发峰值 ' + (peak === null ? '—' : count(peak)),
    },
    {
      icon: Activity,
      label: '成功率',
      value: share(t.successes, t.requests),
      note: count(t.requests) + ' ' + total + ' · ' + count(t.requests - t.successes) + ' 次失败',
    },
    {
      icon: Timer,
      label: '平均首字延迟',
      value: ms(t.ttftMs),
      note: '平均总耗时 ' + ms(t.averageMs),
    },
    {
      icon: Database,
      label: '缓存命中率',
      value: share(t.cached, t.cacheInput),
      note: t.cacheInput ? '命中 ' + count(t.cached) + ' Token' : '暂无缓存明细',
    },
  ]
  return (
    <section className="stack" aria-label="实时指标">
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
          <dt>每分钟{upstreamId ? '尝试' : '请求'} · RPM</dt>
          <dd>{rate(t.rpm)}</dd>
        </div>
        <div>
          <dt>每分钟 Token · TPM</dt>
          <dd>{t.metered ? rate(t.tpm) : '—'}</dd>
        </div>
        <div>
          <dt>P95 总耗时</dt>
          <dd>{ms(t.p95Ms)}</dd>
        </div>
        <div>
          <dt>429 占比</dt>
          <dd>
            {share(t.rateLimited, t.requests)} <small>· {count(t.rateLimited)} 次</small>
          </dd>
        </div>
        <div>
          <dt>流式中断率</dt>
          <dd>
            {share(t.interrupted, t.streams)} <small>· {count(t.interrupted)} 次</small>
          </dd>
        </div>
      </dl>
    </section>
  )
}

function Trend({ trend, range, now, upstreamId }: AdminMonitorData) {
  const [metric, change] = useState<(typeof trendMetrics)[number]>('请求量')
  const [cursor, move] = useState<number>()
  const values = trend.map((row) => {
    if (metric === '请求量') return row.requests
    if (metric === 'Token') return row.metered ? row.tokens : null
    return metric === '首字延迟' ? row.ttftMs : row.averageMs
  })
  const peak = Math.max(...values.map((n) => n ?? 0), 0)
  const format = range === '7d' || range === '24h' ? day : clock
  const pos = Math.min(cursor ?? trend.length - 1, trend.length - 1)
  const row = trend[pos]
  const unit = upstreamId ? '尝试' : '请求'
  const amount =
    row &&
    (metric === '请求量'
      ? row.requests
        ? count(row.requests) + ' 次' + unit
        : '暂无' + unit
      : metric === 'Token'
        ? row.metered
          ? count(row.tokens) + ' Token'
          : '暂无用量报告'
        : '平均' + metric + ' ' + ms(values[pos]))
  const readout =
    row &&
    format.format(row.time) + ' – ' + format.format(trend[pos + 1]?.time ?? now) + ' · ' + amount
  const success =
    metric === '请求量' && row?.successes ? '成功 ' + count(row.successes) + ' 次' : ''
  const failure =
    metric === '请求量' && row && row.requests > row.successes
      ? '失败 ' + count(row.requests - row.successes) + ' 次'
      : ''
  return (
    <section className="panel admin-trend monitor-trend">
      <div className="between">
        <h2>运行趋势</h2>
        <Choices label="趋势指标" items={trendMetrics} value={metric} change={change} />
      </div>
      {!row || !values.some((v) => v !== null) || (metric === '请求量' && !peak) ? (
        <div className="admin-chart-empty">
          <Activity aria-hidden="true" />
          所选时段暂无{metric}数据
        </div>
      ) : (
        <>
          <div className="admin-plot">
            <div className="admin-plot-axis" aria-hidden="true">
              <span>{compact.format(peak)}</span>
              <span>0</span>
            </div>
            <div className="admin-plot-bars">
              {trend.map((bucket, i) => (
                <i
                  key={i}
                  aria-hidden="true"
                  className={pos === i ? 'selected' : ''}
                  style={{ height: ((values[i] ?? 0) / (peak || 1)) * 100 + '%' }}
                >
                  {metric === '请求量' && bucket.requests > bucket.successes && (
                    <span
                      style={{ height: (1 - bucket.successes / bucket.requests) * 100 + '%' }}
                    />
                  )}
                </i>
              ))}
              <input
                type="range"
                min={0}
                max={trend.length - 1}
                value={pos}
                aria-label="查看时间段指标"
                aria-valuetext={[readout, success, failure].filter(Boolean).join(' · ')}
                onChange={(e) => move(e.currentTarget.valueAsNumber)}
                onPointerMove={(e) => {
                  if (e.pointerType !== 'mouse' || e.buttons) return
                  const box = e.currentTarget.getBoundingClientRect()
                  move(
                    Math.min(
                      trend.length - 1,
                      Math.max(0, Math.floor(((e.clientX - box.left) * trend.length) / box.width)),
                    ),
                  )
                }}
              />
            </div>
            <div className="admin-plot-times" aria-hidden="true">
              <span>{format.format(trend[0].time)}</span>
              <span>{format.format(trend[Math.floor(trend.length / 2)].time)}</span>
              <span>{format.format(now)}</span>
            </div>
          </div>
          <div className="between monitor-readout">
            <small>{readout}</small>
            {(success || failure) && (
              <small className="row wrap monitor-outcomes">
                {success && <span>{success}</span>}
                {failure && <span className="monitor-failure">{failure}</span>}
              </small>
            )}
          </div>
        </>
      )}
    </section>
  )
}

function Failures({ data, diagnostics }: { data: AdminMonitorData; diagnostics?: string }) {
  const failures = data.totals.requests - data.totals.successes
  return (
    <section className="panel admin-trend monitor-errors">
      <div className="between">
        <h2>失败原因</h2>
        <small>共 {count(failures)} 次</small>
      </div>
      {!data.errors.length ? (
        <div className="admin-chart-empty">
          {data.totals.requests ? (
            <CircleCheck aria-hidden="true" />
          ) : (
            <Activity aria-hidden="true" />
          )}
          {data.totals.requests ? '所选时段没有失败记录' : '所选时段暂无样本'}
        </div>
      ) : (
        <ol aria-label="失败次数分布" tabIndex={data.errors.length > 4 ? 0 : undefined}>
          {data.errors.map(({ reason, count: n }) => (
            <li key={reason}>
              {diagnostics ? (
                <Link className="text-link" to={diagnostics + '&reason=' + reason}>
                  {diagnosticReasonLabels[reason]}
                </Link>
              ) : (
                <span>{diagnosticReasonLabels[reason]}</span>
              )}
              <strong>{count(n)} 次</strong>
              <div aria-hidden="true">
                <i style={{ width: (n / (failures || 1)) * 100 + '%' }} />
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}

function Health({ upstream }: { upstream: MonitorUpstream }) {
  return (
    <span className="row wrap">
      <span className="monitor-health" data-health={upstream.health}>
        {healthLabels[upstream.health]}
      </span>
      {!upstream.enabled && <small>已停用</small>}
    </span>
  )
}

function HealthTable({ upstreams, range }: AdminMonitorData) {
  const {
    workspace: { user },
  } = useWorkspace()
  return (
    <section>
      <div className="sub">
        <h2>上游健康</h2>
        {canAdmin(user, 'upstreams') && <TextLink to="/admin/upstreams">上游管理</TextLink>}
      </div>
      <AdminTable
        label="上游健康统计"
        rows={upstreams}
        rowKey={(r) => r.id}
        columns={[
          [
            '上游服务',
            (r) => (
              <Link
                className="text-link monitor-name"
                aria-label={'查看 ' + r.name + ' 的健康统计'}
                to={'/admin/monitor?' + new URLSearchParams({ range, upstreamId: r.id })}
              >
                {r.name}
                <ChevronRight aria-hidden="true" />
              </Link>
            ),
          ],
          ['健康状态', (r) => <Health upstream={r} />],
          ['当前并发', (r) => count(r.inFlight)],
          ['尝试次数', (r) => count(r.requests)],
          ['成功率', (r) => share(r.successes, r.requests)],
          ['平均首字延迟', (r) => ms(r.ttftMs)],
          ['P95 总耗时', (r) => ms(r.p95Ms)],
          ['缓存命中率', (r) => share(r.cached, r.cacheInput)],
        ]}
      />
    </section>
  )
}

function Models({ models }: AdminMonitorData) {
  return (
    <section>
      <div className="sub">
        <h2>上游模型表现</h2>
        <small>按尝试次数显示前 10 名</small>
      </div>
      {models.length ? (
        <AdminTable
          label="上游模型统计"
          rows={models}
          rowKey={(r) => r.model}
          columns={[
            ['实际模型', (r) => <span className="monitor-name">{r.model}</span>],
            ['尝试次数', (r) => count(r.requests)],
            ['成功率', (r) => share(r.successes, r.requests)],
            ['平均首字延迟', (r) => ms(r.ttftMs)],
            ['P95 总耗时', (r) => ms(r.p95Ms)],
            ['Token', (r) => (r.metered ? count(r.tokens) : '—')],
            ['缓存命中率', (r) => share(r.cached, r.cacheInput)],
          ]}
        />
      ) : (
        <p>选定时段内没有可统计的模型调用。</p>
      )}
    </section>
  )
}

export function AdminMonitor() {
  const {
    workspace: { user },
  } = useWorkspace()
  const [params, setParams] = useSearchParams()
  const range = monitorRanges.find((value) => value === params.get('range')) ?? '15m'
  const upstreamId = params.getAll('upstreamId').length > 1 ? '' : params.get('upstreamId')
  const query = useAdminMonitor(range, upstreamId)
  const { data } = query
  const selected = data?.upstreams.find((u) => u.id === upstreamId)
  const diagnostics =
    canAdmin(user, 'diagnostics') && data
      ? '/admin/diagnostics?' +
        new URLSearchParams(
          upstreamId ? { range, upstreamId, view: 'health' } : { range, view: 'inference' },
        )
      : undefined
  useLayoutEffect(() => {
    window.scrollTo(0, 0)
  }, [upstreamId])
  return (
    <div className="admin-stack monitor-page">
      <PageTitle title="运行监控">
        <small>{data && clock.format(data.now) + ' 更新 · '}每 5 秒刷新</small>
        <AdminRefresh {...query} />
      </PageTitle>
      <div className="between">
        <div className="admin-filters">
          {upstreamId !== null && (
            <Link className="text-link" to={'/admin/monitor?range=' + range}>
              <ArrowLeft aria-hidden="true" />
              返回网关总览
            </Link>
          )}
          <Select
            label="时间范围"
            options={rangeOptions}
            value={range}
            onChange={(range) => setParams(upstreamId === null ? { range } : { range, upstreamId })}
          />
          {selected && (
            <>
              <strong>{selected.name}</strong>
              <Health upstream={selected} />
            </>
          )}
        </div>
        {diagnostics && <TextLink to={diagnostics}>请求诊断</TextLink>}
      </div>
      <AdminState {...query} />
      {data && (
        <>
          {selected && (
            <small>
              所选时段内最近成功 {adminTime(selected.lastSuccess)} · 最近失败{' '}
              {adminTime(selected.lastFailure)}
            </small>
          )}
          {data.impact && (data.impact.failed > 0 || data.impact.recovered > 0) && (
            <p className="note">
              {data.impact.failed > 0 && (
                <>
                  {count(data.impact.failed)} 个请求最终失败，涉及 {count(data.impact.users)}{' '}
                  位用户、{count(data.impact.channels)} 个渠道。
                </>
              )}
              {data.impact.recovered > 0 && (
                <>
                  {data.impact.failed > 0 ? '另有 ' : ''}
                  {count(data.impact.recovered)} 个请求切换账号后成功。
                </>
              )}
            </p>
          )}
          <Summary {...data} />
          <div className="admin-charts">
            <Trend {...data} />
            <Failures data={data} diagnostics={diagnostics} />
          </div>
          {upstreamId === null ? <HealthTable {...data} /> : <Models {...data} />}
          <details className="monitor-help">
            <summary>统计范围与健康等级</summary>
            <p>
              网关总览包含推理请求、智商测试调用和调度前的拒绝。上游只统计收到响应的有效尝试，排除本地拒绝、线路故障、客户端取消、账号权限、明确的账号或套餐额度不足、输出达到上限和内容过滤。监控不会主动请求模型。
            </p>
            <p>当前并发包含网关内的智商测试。调度时并发峰值取自已结束请求分配名额时的读数。</p>
            <p>
              请求和尝试按开始时间归入时段。页面可见时每 5
              秒更新并发数，当前时段的历史统计在请求量较大时最多缓存{' '}
              {monitorSnapshotMs[range] / 1000} 秒。
            </p>
            <p>
              上游样本不足 {monitorThresholds.samples} 次时不评级。成功率达到{' '}
              {monitorThresholds.healthy}% 为正常，低于 {monitorThresholds.degraded}%
              为异常，其余为表现下降。
            </p>
            <p>
              RPM 和 TPM 为所选时段的每分钟平均值。Token
              仅统计已报告的用量，缓存命中率仅计有缓存明细的输入。首字延迟只统计收到有效输出的流式请求。P95
              表示 95% 的样本耗时不超过该值。
            </p>
          </details>
        </>
      )}
    </div>
  )
}
