import { startTransition, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router'
import {
  Activity,
  ArrowLeft,
  ChartColumn,
  ChartNoAxesCombined,
  CircleDollarSign,
  Database,
  Layers,
  Network,
  RotateCcw,
  Search,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react'
import {
  AdminPager,
  AdminTable,
  AdminTraffic,
  AdminRefresh,
  AdminState,
  adminTime,
  useAdminQuery,
} from '../components/AdminUI'
import { Choices, Empty, PageTitle, Select, TextLink } from '../components/ui'
import { useWorkspace } from '../components/Workspace'
import {
  canAdmin,
  adminOverviewSchema,
  adminRanges,
  adminRequestsSchema,
  adminUsageSchema,
  type AdminMetrics,
  type AdminOverviewData,
  type AdminRange,
  type AdminRequestsData,
  type AdminUsageData,
} from '../lib/workspace'
import { share } from '../lib/usage'
import '../styles/admin-analytics.css'

const rangeLabels: Record<AdminRange, string> = {
  today: '今日',
  '24h': '近 24 小时',
  '7d': '近 7 天',
  '30d': '近 30 天',
  all: '全部时间',
}
const rangeOptions = adminRanges.map((value) => ({ value, label: rangeLabels[value] }))
const scopeOptions = [
  { value: '', label: '全部账号' },
  { value: 'api', label: 'API Key' },
  { value: 'chatgpt', label: 'ChatGPT 套餐' },
]
const compact = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 2 })
const clock = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})
const usd = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 6,
})
const count = (n: number) => n.toLocaleString('zh-CN')
const short = (n: number) => (n >= 1000000 ? compact.format(n) : count(n))
const cost = (n: number | null) =>
  n === null ? '—' : n > 0 && n < 0.000001 ? '<$0.000001' : usd.format(n)
const duration = (n: number | null) => (n === null ? '—' : count(n) + ' ms')
const userPath = (id: string) => '/admin/users/' + encodeURIComponent(id)

function channel(id: string | null) {
  if (id === null) return '未记录渠道'
  if (id === 'default-api') return '默认 API'
  if (id === 'default-chatgpt') return '默认套餐'
  return '渠道 ' + id.slice(0, 8)
}

function Stat({
  icon: Icon,
  label,
  value,
  children,
}: {
  icon: LucideIcon
  label: string
  value: number | string
  children: ReactNode
}) {
  return (
    <div className="admin-stat">
      <span className="row">
        <Icon size={15} aria-hidden="true" />
        {label}
      </span>
      <strong title={typeof value === 'number' ? count(value) : undefined}>
        {typeof value === 'number' ? short(value) : value}
      </strong>
      <small>{children}</small>
    </div>
  )
}

function Trend({ trend, now }: Pick<AdminOverviewData, 'trend' | 'now'>) {
  const [metric, setMetric] = useState<'请求量' | 'Token'>('请求量')
  const [position, setPosition] = useState(trend.length - 1)
  const value = metric === '请求量' ? 'requests' : 'tokens'
  const peak = Math.max(0, ...trend.map((t) => t[value]))
  const selected = trend[position]
  const range =
    selected && clock.format(selected.time) + ' – ' + clock.format(trend[position + 1]?.time ?? now)
  const readout =
    selected &&
    `${range} · ${count(selected.requests)} 次请求 · ${count(selected.failures)} 次失败 · ${count(selected.tokens)} Token`
  return (
    <section className="panel admin-trend">
      <div className="between">
        <h2>近 24 小时趋势</h2>
        <Choices items={['请求量', 'Token']} value={metric} change={setMetric} label="趋势指标" />
      </div>
      {!peak || !selected ? (
        <div className="admin-chart-empty">
          <ChartColumn aria-hidden="true" />
          {metric === '请求量' ? '近 24 小时暂无请求' : '近 24 小时暂无 Token 用量'}
        </div>
      ) : (
        <>
          <div className="admin-plot">
            <div className="admin-plot-axis" aria-hidden="true">
              <span>{short(peak)}</span>
              <span>0</span>
            </div>
            <div className="admin-plot-bars">
              {trend.map((bucket, i) => (
                <i
                  key={bucket.time}
                  aria-hidden="true"
                  className={i === position ? 'selected' : ''}
                  style={{ height: (bucket[value] / peak) * 100 + '%' }}
                />
              ))}
              <input
                type="range"
                min={0}
                max={trend.length - 1}
                value={position}
                aria-label="查看每小时用量"
                aria-valuetext={readout}
                onChange={(e) => setPosition(e.currentTarget.valueAsNumber)}
                onPointerMove={(e) => {
                  if (e.pointerType !== 'mouse' || e.buttons) return
                  const box = e.currentTarget.getBoundingClientRect()
                  setPosition(
                    Math.min(
                      trend.length - 1,
                      Math.max(0, Math.floor(((e.clientX - box.left) * trend.length) / box.width)),
                    ),
                  )
                }}
              />
            </div>
            <div className="admin-plot-times" aria-hidden="true">
              {trend
                .filter((_, i) => i % 6 === 0)
                .map((t) => (
                  <span key={t.time}>{clock.format(t.time)}</span>
                ))}
              <span>{clock.format(now)} 止</span>
            </div>
          </div>
          <small className="admin-time-detail">{readout}</small>
        </>
      )}
    </section>
  )
}

function Leaders({ topUsers, today }: Pick<AdminOverviewData, 'topUsers' | 'today'>) {
  const total = today.input + today.output
  return (
    <section className="panel admin-leaders">
      <div className="between">
        <h2>今日 Token 排行</h2>
        <TextLink to="/admin/users">用户管理</TextLink>
      </div>
      {!topUsers.length ? (
        <div className="admin-chart-empty">
          <Users aria-hidden="true" />
          今日暂无活跃用户
        </div>
      ) : (
        <ol>
          {topUsers.map((user, i) => (
            <li key={user.userId}>
              <Link to={userPath(user.userId)} title={user.email + ' · ' + user.userId}>
                <small>{i + 1}</small>
                <span>
                  {user.email} <small>· {user.userId.slice(0, 8)}</small>
                </span>
                <b title={count(user.tokens) + ' Token · ' + count(user.requests) + ' 次请求'}>
                  {short(user.tokens)}
                </b>
                <div aria-hidden="true">
                  <i style={{ width: (user.tokens / (total || 1)) * 100 + '%' }} />
                </div>
              </Link>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}

export function AdminOverview() {
  const {
    workspace: { user },
  } = useWorkspace()
  const showLeaders = canAdmin(user, 'users') && canAdmin(user, 'usage')
  const query = useAdminQuery('overview', {}, adminOverviewSchema)
  const { data } = query
  return (
    <div className="admin-stack">
      <PageTitle title="数据概览">
        {data && <small>{adminTime(data.now)} 更新</small>}
        <AdminRefresh {...query} />
      </PageTitle>
      <AdminState {...query} />
      {data && (
        <>
          <section className="admin-stats" aria-label="全站统计">
            <Stat icon={Users} label="注册用户" value={data.totalUsers}>
              今日活跃 {count(data.activeUsers)} · 新增 {count(data.newUsers)}
            </Stat>
            <Stat icon={Network} label="上游账号" value={data.apiAccounts + data.planAccounts}>
              API Key {count(data.apiAccounts)} · 套餐 {count(data.planAccounts)}
            </Stat>
            <Stat icon={Activity} label="今日请求" value={data.today.requests}>
              成功率 {share(data.today.successes, data.today.requests)}
            </Stat>
            <Stat icon={Layers} label="今日 Token" value={data.today.input + data.today.output}>
              缓存命中率 {share(data.today.cached, data.today.cacheInput)}
            </Stat>
          </section>
          <div className={showLeaders ? 'admin-charts' : undefined}>
            <Trend trend={data.trend} now={data.now} />
            {showLeaders && <Leaders topUsers={data.topUsers} today={data.today} />}
          </div>
          <section>
            <div className="sub">
              <h2>运行情况</h2>
              <div className="row wrap">
                {canAdmin(user, 'usage') && (
                  <TextLink to="/admin/usage?range=today">今日用量</TextLink>
                )}
                {canAdmin(user, 'requests') && <TextLink to="/admin/requests">请求日志</TextLink>}
              </div>
            </div>
            <dl className="admin-readings">
              <AdminTraffic initial={data.inFlight} />
              <div>
                <dt>今日平均耗时</dt>
                <dd>{duration(data.today.averageMs)}</dd>
              </div>
              <div>
                <dt>今日套餐请求</dt>
                <dd>{count(data.today.planRequests)}</dd>
              </div>
              <div>
                <dt>今日 API 已估算费用</dt>
                <dd>{cost(data.today.knownCost)}</dd>
              </div>
              <div>
                <dt>今日未计价 API 请求</dt>
                <dd>{count(data.today.unpricedRequests)}</dd>
              </div>
            </dl>
          </section>
        </>
      )}
    </div>
  )
}

function useFilters() {
  const [params, setParams] = useSearchParams()
  // 空值、重复值都交给服务端拒绝，不能静默扩大成全站查询。
  const ids = params.getAll('userId')
  const userId = ids.length > 1 ? '' : (params.get('userId') ?? undefined)
  const range = adminRanges.find((key) => key === params.get('range')) ?? '24h'
  const scope =
    scopeOptions.find((option) => option.value === params.get('scope'))?.value || undefined
  const body = { userId, range, scope }
  function update(patch: Record<string, string>) {
    const next = new URLSearchParams(params)
    next.delete('page')
    for (const [key, value] of Object.entries(patch)) {
      if (value) next.set(key, value)
      else next.delete(key)
    }
    setParams(next)
  }
  const base = new URLSearchParams({ range })
  if (userId !== undefined) base.set('userId', userId)
  if (scope) base.set('scope', scope)
  return { params, body, base, update }
}

function Filters({
  filters,
  email,
}: {
  filters: ReturnType<typeof useFilters>
  email?: string | null
}) {
  const {
    workspace: { user },
  } = useWorkspace()
  const {
    body: { userId, range, scope },
    update,
  } = filters
  return (
    <>
      {userId !== undefined && (
        <div className="between admin-analytics-user">
          {email && (
            <>
              {canAdmin(user, 'users') && (
                <Link to={userPath(userId)} className="text-link">
                  <ArrowLeft aria-hidden="true" />
                  返回用户详情
                </Link>
              )}
              <strong title={userId}>
                {email} · {userId.slice(0, 8)}
              </strong>
            </>
          )}
          <button type="button" className="btn small bare" onClick={() => update({ userId: '' })}>
            <X aria-hidden="true" />
            清除用户筛选
          </button>
        </div>
      )}
      <Select
        label="时间范围"
        value={range}
        options={rangeOptions}
        onChange={(range) => update({ range })}
      />
      <Select
        label="账号类型"
        value={scope ?? ''}
        options={scopeOptions}
        onChange={(scope) => update({ scope })}
      />
    </>
  )
}

function UserLink({ userId, email }: { userId: string; email: string }) {
  const {
    workspace: { user },
  } = useWorkspace()
  if (!canAdmin(user, 'users'))
    return (
      <span className="admin-user-link">
        {email} <small>· {userId.slice(0, 8)}</small>
      </span>
    )
  return (
    <Link className="text-link admin-user-link" to={userPath(userId)} title={userId}>
      {email} <small>· {userId.slice(0, 8)}</small>
    </Link>
  )
}

function Status({ status }: { status: number }) {
  return (
    <span className={'badge ' + (status >= 200 && status < 300 ? 'green' : 'admin-failed')}>
      {status}
    </span>
  )
}

function Metrics({ totals: t }: { totals: AdminMetrics }) {
  return (
    <section className="admin-stats" aria-label="用量统计">
      <Stat icon={Activity} label="请求次数" value={t.requests}>
        成功率 {share(t.successes, t.requests)} · 平均 {duration(t.averageMs)}
      </Stat>
      <Stat icon={Layers} label="总 Token" value={t.input + t.output}>
        输入 {count(t.input)} · 输出 {count(t.output)}
      </Stat>
      <Stat icon={Database} label="缓存命中率" value={share(t.cached, t.cacheInput)}>
        {t.cacheInput ? `命中 ${count(t.cached)} / ${count(t.cacheInput)}` : '暂无可统计的输入'}
      </Stat>
      <Stat icon={CircleDollarSign} label="API 已估算费用" value={cost(t.knownCost)}>
        {count(t.unpricedRequests)} 次 API 未计价 · {count(t.planRequests)} 次套餐
      </Stat>
    </section>
  )
}

type UsageRow = AdminUsageData['models' | 'channels' | 'keys'][number]
type UsageTab = '模型' | '渠道' | '密钥'

function Breakdown({
  data,
  tab,
  setTab,
}: {
  data: AdminUsageData
  tab: UsageTab
  setTab: (tab: UsageTab) => void
}) {
  const rows = tab === '模型' ? data.models : tab === '渠道' ? data.channels : data.keys
  const keyTab = tab === '密钥'
  return (
    <section>
      <div className="sub">
        <h2>{keyTab ? '密钥调用排行' : 'Token 用量排行'}</h2>
        <Choices
          items={data.userId ? ['模型', '渠道', '密钥'] : ['模型', '渠道']}
          value={tab}
          change={setTab}
          label="统计维度"
        />
      </div>
      {rows.length ? (
        <AdminTable<UsageRow>
          label={tab + '用量前 10 名'}
          rows={rows}
          rowKey={(row, i) =>
            'keyPrefix' in row
              ? row.keyPrefix + '-' + i
              : 'model' in row
                ? row.model
                : row.userId + '-' + row.channelId
          }
          columns={[
            [
              keyTab ? '密钥 ID 前 8 位' : tab,
              (row) => {
                if ('keyPrefix' in row) return <code>{row.keyPrefix}</code>
                if ('model' in row)
                  return (
                    <span className="admin-model" title={row.model}>
                      {row.model}
                    </span>
                  )
                return (
                  <>
                    <span title={row.channelId ?? undefined}>{channel(row.channelId)}</span>
                    {!data.userId && (
                      <small>
                        <UserLink {...row} />
                      </small>
                    )}
                  </>
                )
              },
            ],
            ['总 Token', (row) => count(row.input + row.output)],
            ['请求次数', (row) => count(row.requests)],
            ['成功率', (row) => share(row.successes, row.requests)],
            ['输入', (row) => count(row.input)],
            ['输出', (row) => count(row.output)],
            ['缓存命中率', (row) => share(row.cached, row.cacheInput)],
            ['平均耗时', (row) => duration(row.averageMs)],
            ['已估算费用', (row) => cost(row.knownCost)],
          ]}
        />
      ) : (
        <Empty icon={ChartNoAxesCombined} title="所选范围内暂无工作空间密钥调用" />
      )}
      <small className="admin-metric-note">
        {keyTab
          ? '按工作空间密钥调用次数展示前 10 名，仅显示密钥 ID 的前 8 位。'
          : '按 Token 展示前 10 名。'}
        缓存命中率仅统计已报告缓存的输入，费用只汇总有价格和用量的 API 请求。
      </small>
    </section>
  )
}

export function AdminUsage() {
  const {
    workspace: { user },
  } = useWorkspace()
  const showRequests = canAdmin(user, 'requests')
  const filters = useFilters()
  const [tab, setTab] = useState<UsageTab>('模型')
  const query = useAdminQuery('usage', filters.body, adminUsageSchema)
  const { data } = query
  const requests = '/admin/requests?' + filters.base
  return (
    <div className="admin-stack">
      <PageTitle title="全站用量">
        <AdminRefresh {...query} />
      </PageTitle>
      <div className="admin-filters">
        <Filters filters={filters} email={data?.email} />
        {showRequests && <TextLink to={requests}>请求日志</TextLink>}
      </div>
      <AdminState {...query} />
      {data &&
        (data.totals.requests ? (
          <>
            <Metrics totals={data.totals} />
            <section className="admin-status-list">
              <h2>常见状态码</h2>
              {data.statuses.map((item) => {
                const status = (
                  <>
                    <Status status={item.status} />
                    {count(item.requests)} 次
                  </>
                )
                return showRequests ? (
                  <Link key={item.status} className="row" to={requests + '&status=' + item.status}>
                    {status}
                  </Link>
                ) : (
                  <span key={item.status} className="row">
                    {status}
                  </span>
                )
              })}
            </section>
            <Breakdown
              data={data}
              tab={!data.userId && tab === '密钥' ? '模型' : tab}
              setTab={setTab}
            />
          </>
        ) : (
          <Empty icon={ChartNoAxesCombined} title="所选范围内暂无用量" />
        ))}
    </div>
  )
}

const requestStatusOptions = [
  { value: '', label: '全部状态' },
  { value: 'success', label: '成功' },
  { value: 'failed', label: '失败' },
  { value: 'exact', label: '指定状态码' },
]

export function AdminRequests() {
  const {
    workspace: { user },
  } = useWorkspace()
  const filters = useFilters()
  const { body, params, update } = filters
  const requested = Number(params.get('page'))
  const page = Number.isInteger(requested) && requested > 0 && requested <= 1000000 ? requested : 1
  const raw = params.get('status') ?? ''
  const status =
    raw === 'success' || raw === 'failed' ? raw : /^[1-5]\d{2}$/.test(raw) ? Number(raw) : undefined
  const [model, setModel] = useState('')
  const [exact, setExact] = useState(false)
  const custom = exact || typeof status === 'number'
  const query = useAdminQuery(
    'requests',
    { ...body, page, model: model || undefined, status },
    adminRequestsSchema,
  )
  const { data } = query
  return (
    <div className="admin-stack">
      <PageTitle title="请求日志">
        {canAdmin(user, 'diagnostics') && (
          <TextLink
            to={
              '/admin/diagnostics' +
              (body.userId ? '?' + new URLSearchParams({ userId: body.userId }) : '')
            }
          >
            请求诊断
          </TextLink>
        )}
        <AdminRefresh {...query} />
      </PageTitle>
      <form
        className="admin-filters admin-log-filters"
        onSubmit={(event) => {
          event.preventDefault()
          const values = new FormData(event.currentTarget)
          // 模型搜索只保留在内存。与路由筛选同时提交，以免多查一次旧页码或旧状态。
          startTransition(() => {
            setModel(String(values.get('model') ?? '').trim())
            setExact(false)
            update(custom ? { status: String(values.get('code')) } : {})
          })
        }}
      >
        <Filters filters={filters} email={data?.email} />
        <Select
          label="请求状态"
          value={custom ? 'exact' : raw}
          options={requestStatusOptions}
          onChange={(value) => {
            setExact(value === 'exact')
            if (value !== 'exact') update({ status: value })
          }}
        />
        {custom && (
          <input
            name="code"
            key={raw}
            type="text"
            inputMode="numeric"
            pattern="[1-5][0-9]{2}"
            maxLength={3}
            required
            defaultValue={typeof status === 'number' ? status : ''}
            aria-label="状态码"
            placeholder="状态码"
            title="请输入 100 至 599 的状态码"
          />
        )}
        <input
          name="model"
          type="search"
          maxLength={200}
          pattern={String.raw`\s*[a-zA-Z0-9._:\/\-]*\s*`}
          title="模型名称仅支持字母、数字、句点、下划线、冒号、斜杠和连字符"
          autoComplete="off"
          aria-label="模型"
          placeholder="搜索模型"
        />
        <div className="row admin-log-actions">
          <button type="submit" className="btn primary">
            <Search size={15} aria-hidden="true" />
            查询
          </button>
          <button
            type="reset"
            className="btn"
            onClick={() => {
              startTransition(() => {
                setModel('')
                setExact(false)
                update({ range: '', scope: '', status: '' })
              })
            }}
          >
            <RotateCcw size={15} aria-hidden="true" />
            重置
          </button>
        </div>
      </form>
      <AdminState {...query} />
      {data && (
        <>
          <section>
            <div className="sub">
              <h2>
                请求明细 <span className="badge count">{count(data.total)} 条</span>
              </h2>
              {canAdmin(user, 'usage') && (
                <TextLink to={'/admin/usage?' + filters.base}>用量统计</TextLink>
              )}
            </div>
            {data.items.length ? (
              <AdminTable<AdminRequestsData['items'][number]>
                label="请求明细表"
                rows={data.items}
                rowKey={(row) => row.id}
                columns={[
                  ['时间', (row) => adminTime(row.time)],
                  !data.userId && ['用户', (row) => <UserLink {...row} />],
                  [
                    '模型 / 渠道',
                    (row) => (
                      <>
                        <span className="admin-model" title={row.model}>
                          {row.model}
                        </span>
                        <small title={row.channelId ?? undefined}>{channel(row.channelId)}</small>
                      </>
                    ),
                  ],
                  [
                    '类型',
                    (row) => (
                      <>
                        {row.scope === 'api' ? 'API Key' : 'ChatGPT 套餐'}
                        <small>{row.stream ? '流式' : '非流式'}</small>
                      </>
                    ),
                  ],
                  ['状态码', (row) => <Status status={row.status} />],
                  ['耗时', (row) => duration(row.duration)],
                  ['输入', (row) => count(row.input)],
                  ['输出', (row) => count(row.output)],
                  [
                    '缓存命中率',
                    (row) => (row.cached === null ? '—' : share(row.cached, row.input)),
                  ],
                  ['已估算费用', (row) => (row.scope === 'chatgpt' ? '套餐' : cost(row.cost))],
                  canAdmin(user, 'diagnostics') && [
                    '诊断',
                    (row) =>
                      row.diagnosticId ? (
                        <Link
                          className="text-link"
                          to={'/admin/diagnostics?requestId=' + row.diagnosticId}
                        >
                          查看诊断
                        </Link>
                      ) : (
                        '—'
                      ),
                  ],
                ]}
              />
            ) : (
              <Empty icon={Search} title="没有符合条件的请求" />
            )}
          </section>
          <AdminPager
            page={data.page}
            total={data.total}
            pageSize={data.pageSize}
            onChange={(p) => update({ page: String(p) })}
          />
        </>
      )}
    </div>
  )
}
