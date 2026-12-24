import { useEffect, useState } from 'react'
import { message } from '../lib/api'
import { planStatus, type PlanState } from '../lib/chatgpt'
import { useWorkspace } from './Workspace'

export function usePlans() {
  const { workspace } = useWorkspace()
  const [personal, setPersonal] = useState<PlanState>()
  const [issue, setIssue] = useState('')
  const [attempt, setAttempt] = useState(0)
  function retry() {
    setIssue('')
    setAttempt((n) => n + 1)
  }
  useEffect(() => {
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
  }, [workspace, attempt])
  return {
    personal,
    issue,
    retry,
    loading: !personal && !issue,
    profiles: personal?.profiles ?? [],
  }
}
