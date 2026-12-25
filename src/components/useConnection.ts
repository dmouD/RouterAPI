import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { ApiError, message } from '../lib/api'
import {
  checkProgress,
  discardConnection,
  generateLink,
  lockExit,
  saveConnection,
  submitConnectionCallback,
  type Progress,
} from '../lib/connection'
import type { Line } from '../lib/workspace'
import { useWorkspace } from './Workspace'

type Action =
  'lock' | 'generate' | 'newAccount' | 'callback' | 'refresh' | 'poll' | 'save' | 'manage'
type Pending = {
  progress: Progress
  line: Line
  url?: string
  previousDiagnostic?: Progress['diagnostic']
}

export function useConnection(close: () => void, profileId?: string) {
  const { refresh, notify } = useWorkspace()
  const [saved, setSaved] = useState<{ id: string; email: string }>()
  const [pending, setPending] = useState<Pending>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<Action>()
  const active = useRef<string | undefined>(undefined)
  const request = useRef<symbol | undefined>(undefined)

  function reset(reason = '') {
    request.current = undefined
    if (active.current) discardConnection(active.current)
    active.current = undefined
    setBusy(undefined)
    setPending(undefined)
    setError(reason)
  }

  useEffect(() => {
    const discard = () => {
      request.current = undefined
      if (active.current) discardConnection(active.current)
      active.current = undefined
    }
    const leave = () => {
      discard()
      setPending(undefined)
      setBusy(undefined)
    }
    window.addEventListener('pagehide', leave)
    return () => {
      window.removeEventListener('pagehide', leave)
      discard()
    }
  }, [])

  async function run(action: Action, payload?: Line | string) {
    if (request.current) return
    const operation = Symbol()
    request.current = operation
    if (action !== 'poll') {
      setBusy(action)
      setError('')
    }
    try {
      if (action === 'lock' && payload && typeof payload !== 'string') {
        const line = payload
        const progress = await lockExit(line, profileId)
        if (request.current !== operation) return discardConnection(progress.flow)
        active.current = progress.flow
        setPending({ progress, line })
        void refresh(true)
      } else if (pending) {
        const { flow } = pending.progress
        if (action === 'save' || action === 'manage') {
          const { id } = await saveConnection(flow)
          if (request.current !== operation) return
          active.current = undefined
          setPending(undefined)
          if (action === 'manage') setSaved({ id, email: pending.progress.email ?? '' })
          else {
            close()
            notify('已保存 ChatGPT 主授权。')
          }
          void refresh(true)
        } else if (action === 'callback' && typeof payload === 'string') {
          const result = await submitConnectionCallback(flow, payload)
          if (request.current !== operation) return
          setError('')
          setPending({
            line: pending.line,
            progress: result,
            url: result.phase === 'waiting' ? pending.url : undefined,
            previousDiagnostic: result.phase === 'waiting' ? pending.previousDiagnostic : undefined,
          })
        } else {
          const result =
            action === 'generate' || action === 'newAccount'
              ? await generateLink(flow, action === 'newAccount')
              : await checkProgress(flow)
          if (request.current !== operation) return
          setError('')
          const url =
            result.phase !== 'waiting' || result.opened
              ? undefined
              : 'url' in result && typeof result.url === 'string'
                ? result.url
                : pending.url
          // OpenAI 可能在下一次登录时停在授权页，保留上一次已脱敏的诊断供查阅。
          const previousDiagnostic =
            result.phase === 'waiting' && action !== 'newAccount'
              ? (pending.progress.diagnostic ?? pending.previousDiagnostic)
              : undefined
          setPending({ line: pending.line, progress: result, url, previousDiagnostic })
        }
      }
    } catch (e) {
      if (request.current !== operation) return
      if (e instanceof ApiError && (e.status === 410 || e.status === 401)) reset(message(e))
      else setError(message(e))
      if (action === 'lock' || !active.current || action === 'save') void refresh(true)
    } finally {
      if (request.current === operation) {
        request.current = undefined
        setBusy(undefined)
      }
    }
  }

  const phase = pending?.progress.phase
  const manual = !!pending?.progress.manual
  const until = pending?.progress.until
  const poll = useEffectEvent(() => {
    if (!document.hidden) void run('poll')
  })
  const expire = useEffectEvent(() => {
    if (busy !== 'save' && busy !== 'manage') reset('连接窗口已过期，请重新核对出口并生成链接。')
  })
  useEffect(() => {
    if (!until) return
    const timer = setTimeout(expire, Math.max(0, until - Date.now()))
    return () => clearTimeout(timer)
  }, [until])
  useEffect(() => {
    if (phase !== 'checking' && !(phase === 'waiting' && !manual)) return
    const sync = () => poll()
    const interval = setInterval(sync, 2000)
    window.addEventListener('focus', sync)
    document.addEventListener('visibilitychange', sync)
    return () => {
      clearInterval(interval)
      window.removeEventListener('focus', sync)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [phase, manual])
  return { pending, saved, error, busy, run, reset }
}
