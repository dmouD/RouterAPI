import { useEffect, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react'
import type { ZodMiniType } from 'zod/mini'
import { ApiError, message, post } from '../lib/api'
import { adminTrafficSchema } from '../lib/workspace'
import { useWorkspace } from './Workspace'
import { LoadError, LoadingBlock } from './ui'
import '../styles/admin.css'

type Query =
  | 'overview'
  | 'users'
  | 'user'
  | 'usage'
  | 'requests'
  | 'monitor'
  | 'diagnostics'
  | 'diagnostic'
  | 'invitations'
  | 'audit'
  | 'administrators'
  | 'administrator'
  | 'quotas'
  | 'quota'
  | 'upstreams'
  | 'models'

export function AdminTraffic({ initial }: { initial: number }) {
  const { refresh } = useWorkspace()
  const [count, setCount] = useState<number | null>(initial)
  useEffect(() => {
    let timer: number
    let pending: AbortController | undefined
    async function read() {
      if (document.hidden || pending) return
      const request = new AbortController()
      pending = request
      try {
        const data = await post('admin/traffic', {}, adminTrafficSchema, request.signal)
        if (!request.signal.aborted) setCount(data.inFlight)
      } catch (e) {
        if (request.signal.aborted) return
        setCount(null)
        if (e instanceof ApiError && (e.status === 401 || e.status === 403)) void refresh()
      } finally {
        if (!request.signal.aborted) {
          pending = undefined
          timer = window.setTimeout(read, 5000)
        }
      }
    }
    function stop() {
      clearTimeout(timer)
      pending?.abort()
      pending = undefined
    }
    function visibility() {
      stop()
      if (!document.hidden) void read()
    }
    timer = window.setTimeout(read, 5000)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [refresh])
  return (
    <div>
      <dt title="本实例正在处理的网关和智商测试请求，页面可见时每 5 秒更新">在途请求 · 5 秒刷新</dt>
      <dd>{count === null ? '读取失败' : count.toLocaleString()}</dd>
    </div>
  )
}

export function useAdminQuery<T>(path: Query, body: object, schema: ZodMiniType<T>) {
  const { refresh } = useWorkspace()
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<{ key: string; data?: T; error?: string }>()
  // 每次切换用户或筛选条件都立即隐藏旧数据，不把后台查询写入浏览器存储。
  const key = JSON.stringify([path, body, revision])
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function load() {
      if (signal.aborted) return
      try {
        const data = await post('admin/' + path, body, schema, signal)
        if (!signal.aborted) setResult({ key, data })
      } catch (error) {
        if (signal.aborted) return
        setResult({ key, error: message(error) })
        if (error instanceof ApiError && (error.status === 401 || error.status === 403))
          void refresh()
      }
    }
    queueMicrotask(load)
    return () => controller.abort()
  }, [key, schema, refresh])
  const current = result?.key === key ? result : undefined
  return {
    data: current?.data,
    error: current?.error ?? '',
    loading: !current,
    reload: () => setRevision((n) => n + 1),
  }
}

type RefreshProps = { loading: boolean; reload: () => void }

export function AdminState({ loading, error, reload }: RefreshProps & { error: string }) {
  if (loading) return <LoadingBlock label="正在读取管理数据" />
  return error ? <LoadError issue={error} retry={reload} /> : null
}

export function AdminRefresh({ loading, reload }: RefreshProps) {
  return (
    <button type="button" className="btn small" onClick={reload} disabled={loading}>
      <RefreshCw size={14} /> 刷新
    </button>
  )
}

export function AdminPager({
  page,
  total,
  pageSize,
  onChange,
}: {
  page: number
  total: number
  pageSize: number
  onChange: (page: number) => void
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize))
  return (
    <nav className="between admin-pager" aria-label="分页">
      <small aria-live="polite">共 {total.toLocaleString()} 条</small>
      {(pages > 1 || page > 1) && (
        <div className="row">
          <button
            type="button"
            className="icon-button"
            aria-label="上一页"
            disabled={page <= 1}
            onClick={() => onChange(Math.min(page - 1, pages))}
          >
            <ChevronLeft />
          </button>
          <span aria-live="polite">
            {page} / {pages}
          </span>
          <button
            type="button"
            className="icon-button"
            aria-label="下一页"
            disabled={page >= pages}
            onClick={() => onChange(page + 1)}
          >
            <ChevronRight />
          </button>
        </div>
      )}
    </nav>
  )
}

const dateTime = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})
export function adminTime(value: number | null) {
  return value === null ? '—' : dateTime.format(value)
}

export function AdminTable<T>({
  label,
  layout = 'metrics',
  rows,
  rowKey,
  columns,
}: {
  layout?: 'metrics' | 'record'
  label: string
  rows: T[]
  rowKey: (row: T, i: number) => string
  columns: ([label: string, render: (row: T) => ReactNode] | false)[]
}) {
  const fields = columns.filter((field) => field !== false)
  return (
    <div
      className={'admin-table-wrap admin-' + layout + '-table'}
      role="region"
      aria-label={label}
      tabIndex={0}
    >
      <table className="admin-table">
        <thead>
          <tr>
            {fields.map(([name]) => (
              <th key={name} scope="col">
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={rowKey(row, i)}>
              {fields.map(([name, render]) => (
                <td key={name} data-label={name}>
                  {render(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
