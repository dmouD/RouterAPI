import { startTransition, useState } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router'
import { ArrowRight, RotateCcw, Search } from 'lucide-react'
import {
  AdminPager,
  AdminRefresh,
  AdminState,
  AdminTable,
  adminTime,
  useAdminQuery,
} from '../components/AdminUI'
import {
  DiagnosticDetails,
  DiagnosticStatus,
  diagnosticDuration,
  diagnosticUpstream,
} from '../components/DiagnosticDetails'
import { useWorkspace } from '../components/Workspace'
import { Empty, PageTitle, Select, TextLink } from '../components/ui'
import {
  adminDiagnosticsSchema,
  canAdmin,
  diagnosticReasonLabels,
  diagnosticReasons,
  switchReasons,
  switchLabels,
  monitorRanges,
  type AdminDiagnosticsData,
  type MonitorRange,
} from '../lib/workspace'
import '../styles/admin-diagnostics.css'

const rangeLabels: Record<MonitorRange, string> = {
  '5m': '近 5 分钟',
  '15m': '近 15 分钟',
  '1h': '近 1 小时',
  '24h': '近 24 小时',
  '7d': '近 7 天',
}
const rangeOptions = monitorRanges.map((value) => ({ value, label: rangeLabels[value] }))
const reasons = [
  { value: '', label: '全部原因' },
  ...diagnosticReasons.map((value) => ({ value, label: diagnosticReasonLabels[value] })),
]
const switches = [
  { value: '', label: '全部换号原因' },
  ...switchReasons.map((value) => ({ value, label: switchLabels[value] })),
]
const scopes = [
  { value: '', label: '全部账号' },
  { value: 'api', label: 'API Key' },
  { value: 'chatgpt', label: 'ChatGPT 套餐' },
]
const views = [
  { value: '', label: '全部请求' },
  { value: 'inference', label: '网关推理请求' },
  { value: 'health', label: '上游健康样本' },
]
const sources = [
  { value: '', label: '全部来源' },
  { value: 'gateway', label: '网关' },
  { value: 'benchmark', label: '智商测试' },
]
const statuses = [
  { value: '', label: '全部状态' },
  { value: 'success', label: '成功' },
  { value: 'failed', label: '失败' },
  { value: 'exact', label: '指定状态码' },
]

// 重复或空筛选值交给后端拒绝，避免错误链接被静默扩大为全站查询。
function read(params: URLSearchParams, key: string) {
  const values = params.getAll(key)
  return values.length > 1 ? '' : values[0]
}

function readFilters(params: URLSearchParams) {
  const status = read(params, 'status')
  return {
    range: read(params, 'range') ?? '24h',
    view: read(params, 'view'),
    reason: read(params, 'reason'),
    switchReason: read(params, 'switchReason'),
    scope: read(params, 'scope'),
    source: read(params, 'source'),
    userId: read(params, 'userId'),
    upstreamId: read(params, 'upstreamId'),
    status: status && /^[1-5]\d{2}$/.test(status) ? Number(status) : status,
  }
}

function Filters({
  filters,
  model,
  apply,
  reset,
}: {
  filters: ReturnType<typeof readFilters>
  model: string
  apply: (params: URLSearchParams, model: string) => void
  reset: () => void
}) {
  const [exact, setExact] = useState(typeof filters.status === 'number')
  return (
    <form
      className="diagnostic-filters"
      aria-label="筛选请求"
      onSubmit={(event) => {
        event.preventDefault()
        const values = new FormData(event.currentTarget)
        const next = new URLSearchParams()
        for (const key of [
          'range',
          'view',
          'scope',
          'source',
          'reason',
          'switchReason',
          'upstreamId',
          'userId',
          'status',
        ]) {
          const value = String(values.get(key === 'status' && exact ? 'code' : key) ?? '').trim()
          if (value) next.set(key, value)
        }
        apply(next, String(values.get('model') ?? '').trim())
      }}
    >
      <div className="admin-filters">
        <Select label="时间范围" name="range" options={rangeOptions} defaultValue={filters.range} />
        <Select label="统计范围" name="view" options={views} defaultValue={filters.view} />
        <Select label="账号类型" name="scope" options={scopes} defaultValue={filters.scope} />
        <Select label="请求来源" name="source" options={sources} defaultValue={filters.source} />
        <Select
          label="请求状态"
          name="status"
          options={statuses}
          defaultValue={typeof filters.status === 'number' ? 'exact' : filters.status}
          onChange={(v) => setExact(v === 'exact')}
        />
        {exact && (
          <input
            type="text"
            aria-label="状态码"
            name="code"
            maxLength={3}
            required
            inputMode="numeric"
            placeholder="状态码"
            title="请输入 100 至 599 的状态码"
            pattern="[1-5][0-9]{2}"
            defaultValue={typeof filters.status === 'number' ? filters.status : ''}
          />
        )}
        <Select
          className="diagnostic-reason"
          label="处理原因"
          name="reason"
          options={reasons}
          defaultValue={filters.reason}
        />
      </div>
      <div className="admin-filters">
        <Select
          label="换号原因"
          name="switchReason"
          options={switches}
          defaultValue={filters.switchReason}
        />
        <input
          type="search"
          name="model"
          aria-label="模型"
          autoComplete="off"
          maxLength={200}
          defaultValue={model}
          pattern={String.raw`[a-zA-Z0-9._:\/\-]*`}
          title="模型名称支持字母、数字、点、下划线、冒号、斜杠和连字符"
          placeholder="客户端或上游模型"
        />
        <input
          type="search"
          name="userId"
          aria-label="用户 ID"
          autoComplete="off"
          maxLength={32}
          pattern="[a-f0-9]{32}"
          title="请输入完整的 32 位用户 ID"
          placeholder="用户 ID"
          defaultValue={filters.userId}
        />
        <input
          type="search"
          name="upstreamId"
          aria-label="上游 ID"
          autoComplete="off"
          maxLength={64}
          pattern={String.raw`[a-zA-Z0-9][a-zA-Z0-9_\-]{0,63}`}
          title="请输入完整的上游 ID"
          placeholder="上游 ID"
          defaultValue={filters.upstreamId}
        />
        <div className="row">
          <button type="submit" className="btn primary">
            <Search size={15} aria-hidden="true" />
            查询
          </button>
          <button type="button" className="btn" onClick={reset}>
            <RotateCcw size={15} aria-hidden="true" />
            重置
          </button>
        </div>
      </div>
    </form>
  )
}

function DiagnosticTable({
  data,
  open,
}: {
  data: AdminDiagnosticsData
  open: (id: string) => void
}) {
  return (
    <AdminTable<AdminDiagnosticsData['items'][number]>
      label="请求诊断列表"
      layout="record"
      rows={data.items}
      rowKey={(row) => row.id}
      columns={[
        [
          '时间 / 编号',
          (row) => (
            <div>
              {adminTime(row.time)}
              <small title={row.id}>
                <code>{row.id.slice(0, 8)}…</code>
              </small>
            </div>
          ),
        ],
        [
          '用户 / 来源',
          (row) => (
            <div title={row.userId ?? undefined}>
              {row.email ?? '未关联'}
              <small>
                {row.source === 'benchmark' ? '智商测试' : '网关'}
                {row.scope === 'api' ? ' · API Key' : row.scope === 'chatgpt' ? ' · 套餐' : ''}
              </small>
            </div>
          ),
        ],
        [
          '模型 / 上游',
          (row) => (
            <div className="diagnostic-model">
              <span title={row.model ?? undefined}>{row.model ?? '—'}</span>
              <small title={row.upstreamId ?? undefined}>
                {diagnosticUpstream(row.upstreamId)}
              </small>
            </div>
          ),
        ],
        [
          '处理结果',
          (row) => (
            <div>
              <DiagnosticStatus {...row} />
              <small>{row.attemptCount ? row.attemptCount + ' 次账号尝试' : '未尝试账号'}</small>
            </div>
          ),
        ],
        [
          '耗时',
          (row) => (
            <div>
              {diagnosticDuration(row.duration)}
              <small>首字 {diagnosticDuration(row.ttft)}</small>
            </div>
          ),
        ],
        [
          '操作',
          (row) => (
            <button
              type="button"
              className="text-link"
              aria-haspopup="dialog"
              aria-label={'查看诊断详情 ' + row.id.slice(0, 8)}
              onClick={() => open(row.id)}
            >
              详情
              <ArrowRight aria-hidden="true" />
            </button>
          ),
        ],
      ]}
    />
  )
}

export function AdminDiagnostics() {
  const {
    workspace: { user },
  } = useWorkspace()
  const [params, setParams] = useSearchParams()
  const location = useLocation()
  const navigate = useNavigate()
  const [model, setModel] = useState('')
  const [revision, setRevision] = useState(0)
  const filters = readFilters(params)
  const page = Number(read(params, 'page') ?? 1)
  const requestId = read(params, 'requestId')
  const query = useAdminQuery(
    'diagnostics',
    { ...filters, page, model: model || undefined },
    adminDiagnosticsSchema,
  )
  const { data } = query
  function open(id: string) {
    const next = new URLSearchParams(params)
    next.set('requestId', id)
    setParams(next, { state: 'diagnostic-list' })
  }
  function close() {
    if (location.state === 'diagnostic-list') {
      void navigate(-1)
    } else {
      const next = new URLSearchParams(params)
      next.delete('requestId')
      setParams(next, { replace: true })
    }
  }
  function apply(next: URLSearchParams, model: string) {
    startTransition(() => {
      // 自由输入的模型检索词保留在本页内存中，不写入 URL。
      setModel(model)
      setParams(next)
    })
  }
  return (
    <div className="admin-stack diagnostic-page">
      <PageTitle title="请求诊断">
        {canAdmin(user, 'requests') && <TextLink to="/admin/requests">请求日志</TextLink>}
        <AdminRefresh {...query} />
      </PageTitle>
      <form
        className="between diagnostic-lookup"
        aria-label="按编号定位"
        onSubmit={(event) => {
          event.preventDefault()
          open(String(new FormData(event.currentTarget).get('requestId')).trim())
        }}
      >
        <div>
          <h2>按编号定位</h2>
          <small>
            可用响应头 <code>x-routerapi-request-id</code> 查找近 7 天的请求，不受下方筛选限制。
          </small>
        </div>
        <div className="row">
          <input
            type="search"
            name="requestId"
            aria-label="请求编号"
            pattern="[a-f0-9]{32}"
            required
            autoComplete="off"
            maxLength={32}
            title="请输入 32 位小写十六进制请求编号"
            placeholder="粘贴 32 位请求编号"
          />
          <button className="btn" type="submit">
            <Search size={15} aria-hidden="true" />
            定位
          </button>
        </div>
      </form>
      <Filters
        key={JSON.stringify([filters, model, revision])}
        filters={filters}
        model={model}
        apply={apply}
        reset={() => {
          setRevision((n) => n + 1)
          apply(new URLSearchParams(), '')
        }}
      />
      {filters.view === 'health' && (
        <small>
          按上游尝试的时间和原因筛选，同一请求只显示一次。状态为请求最终结果，换号后成功的请求也可能包含失败尝试。
        </small>
      )}
      <AdminState {...query} />
      {data && (
        <>
          {data.items.length ? (
            <DiagnosticTable data={data} open={open} />
          ) : (
            <Empty icon={Search} title="没有符合条件的请求">
              诊断记录保留 7 天。请检查筛选条件或调整时间范围。
            </Empty>
          )}
          <AdminPager
            {...data}
            onChange={(page) => {
              const next = new URLSearchParams(params)
              next.set('page', String(page))
              setParams(next)
            }}
          />
        </>
      )}
      {requestId !== undefined && <DiagnosticDetails requestId={requestId} close={close} />}
    </div>
  )
}
