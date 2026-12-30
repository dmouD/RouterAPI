import { useEffect, useRef, useState } from 'react'
import { ApiError, message, post } from '../lib/api'
import { adminMonitorSchema, type AdminMonitorData, type MonitorRange } from '../lib/workspace'
import { useWorkspace } from './Workspace'

type Snapshot = { key: string; data?: AdminMonitorData; error?: string }

export function useAdminMonitor(range: MonitorRange, upstreamId: string | null) {
  const { refresh } = useWorkspace()
  const [result, setResult] = useState<Snapshot>()
  const read = useRef<() => void>(undefined)
  const key = JSON.stringify([range, upstreamId])

  useEffect(() => {
    let timer: number | undefined
    let pending: AbortController | undefined
    let disposed = false
    const body = upstreamId === null ? { range } : { range, upstreamId }

    async function load() {
      if (disposed || document.hidden || pending) return
      clearTimeout(timer)
      const request = new AbortController()
      pending = request
      let repeat = true
      try {
        const data = await post(
          'admin/monitor',
          body,
          adminMonitorSchema,
          AbortSignal.any([request.signal, AbortSignal.timeout(20_000)]),
        )
        if (range !== data.range || upstreamId !== data.upstreamId)
          throw new ApiError(502, '监控数据与所选范围不符，请重试。')
        if (!request.signal.aborted) setResult({ key, data })
      } catch (error) {
        if (request.signal.aborted) return
        // 服务暂时不可用时保留同一筛选下的读数。权限或请求失效时必须立即清除。
        if (error instanceof ApiError && error.status < 500) {
          repeat = false
          setResult({ key, error: message(error) })
          if (error.status === 401 || error.status === 403) void refresh()
        } else {
          setResult((last) => ({
            key,
            error: message(error),
            data: last?.key === key ? last.data : undefined,
          }))
        }
      } finally {
        if (!request.signal.aborted) {
          pending = undefined
          if (repeat) timer = window.setTimeout(load, 5000)
        }
      }
    }
    function stop() {
      clearTimeout(timer)
      pending?.abort()
      pending = undefined
    }
    function visibility() {
      if (document.hidden) stop()
      else void load()
    }
    read.current = load
    queueMicrotask(load)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      disposed = true
      read.current = undefined
      stop()
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [key, range, upstreamId, refresh])

  const current = result?.key === key ? result : undefined
  return {
    data: current?.data,
    loading: !current,
    error: current?.error
      ? current.error + (current.data ? ' 正在显示上次成功读取的数据。' : '')
      : '',
    reload: () => read.current?.(),
  }
}
