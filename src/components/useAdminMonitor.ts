import { useEffect, useRef, useState } from 'react'
import type { ZodMiniType } from 'zod/mini'
import { ApiError, message, post } from '../lib/api'
import { adminMonitorSchema, type MonitorRange } from '../lib/workspace'
import { useWorkspace } from './Workspace'

type Snapshot<T> = { key: string; data?: T; error?: string }
export function useAdminMonitor(range: MonitorRange, upstreamId: string | null) {
  const body = upstreamId === null ? { range } : { range, upstreamId }
  return useAdminPolling(
    'monitor',
    body,
    adminMonitorSchema,
    5000,
    (data) => range === data.range && upstreamId === data.upstreamId,
  )
}

export function useAdminPolling<T>(
  path: 'monitor' | 'cache' | 'alerts' | 'alert-summary',
  body: object,
  schema: ZodMiniType<T>,
  interval: number,
  valid?: (data: T) => boolean,
) {
  const { refresh } = useWorkspace()
  const [result, setResult] = useState<Snapshot<T>>()
  const read = useRef<() => void>(undefined)
  const key = JSON.stringify([path, body])

  useEffect(() => {
    let timer: number | undefined
    let pending: AbortController | undefined
    let disposed = false

    async function load() {
      if (disposed || document.hidden || pending) return
      clearTimeout(timer)
      const request = new AbortController()
      pending = request
      let repeat = true
      try {
        const data = await post(
          'admin/' + path,
          body,
          schema,
          AbortSignal.any([request.signal, AbortSignal.timeout(20_000)]),
        )
        if (valid && !valid(data)) throw new ApiError(502, '监控数据与所选范围不符，请重试。')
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
          if (repeat) timer = window.setTimeout(load, interval)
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
    function reload() {
      stop()
      void load()
    }
    read.current = reload
    if (path === 'alert-summary') window.addEventListener('routerapi-alert-update', reload)
    queueMicrotask(load)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      disposed = true
      read.current = undefined
      stop()
      window.removeEventListener('routerapi-alert-update', reload)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [key, path, schema, interval, refresh])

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
