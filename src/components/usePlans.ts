import { useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import { message } from '../lib/api'
import { planStatus, quotaSnapshots, type PlanState } from '../lib/chatgpt'
import { useWorkspace } from './Workspace'

// 只读取本实例的快照，打开多个页面不会增加 Codex 额度查询次数。
export function useQuotaSync(
  state: PlanState | undefined,
  setState: Dispatch<SetStateAction<PlanState | undefined>>,
) {
  useEffect(() => {
    if (!state?.profiles.some((p) => p.management?.nextAt)) return
    const stop = new AbortController()
    let reading = false
    async function sync() {
      if (document.hidden || reading || stop.signal.aborted) return
      reading = true
      try {
        const latest = await quotaSnapshots(
          AbortSignal.any([stop.signal, AbortSignal.timeout(10000)]),
        )
        if (stop.signal.aborted) return
        const quotas = new Map(latest.profiles.map((p) => [p.id, p.management]))
        // 不覆盖此间的切换账号、手动刷新或断开授权操作。
        setState((current) => {
          if (!current || current !== state) return current
          const profiles = current.profiles.map((p) => ({ ...p, management: quotas.get(p.id) }))
          return { ...current, profiles }
        })
      } catch {
        // 短暂断网时保留带同步时间的快照，下一轮再试。
      } finally {
        reading = false
      }
    }
    const timer = setInterval(sync, 5000)
    document.addEventListener('visibilitychange', sync)
    return () => {
      stop.abort()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [state, setState])
}

export function usePlans({ syncQuota = false, enabled = true } = {}) {
  const { workspace } = useWorkspace()
  const [personal, setPersonal] = useState<PlanState>()
  useQuotaSync(enabled && syncQuota ? personal : undefined, setPersonal)
  const [issue, setIssue] = useState('')
  const [attempt, setAttempt] = useState(0)
  function retry() {
    setIssue('')
    setAttempt((n) => n + 1)
  }
  useEffect(() => {
    if (!enabled) {
      setPersonal(undefined)
      setIssue('')
      return
    }
    let active = true
    void planStatus()
      .then((state) => {
        if (!active) return
        setPersonal(state)
        setIssue('')
      })
      .catch((e) => {
        if (!active) return
        setPersonal(undefined)
        setIssue(message(e))
      })
    return () => {
      active = false
    }
  }, [workspace, attempt, enabled])
  return {
    personal,
    issue,
    retry,
    loading: enabled && !personal && !issue,
    profiles: personal?.profiles ?? [],
  }
}
