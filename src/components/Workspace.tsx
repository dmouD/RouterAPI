import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { CheckCircle2, AlertCircle, X } from 'lucide-react'
import { useLocation } from 'react-router'
import mark from '../mark.svg'
import type { Session } from '../lib/workspace'
import { getSession, message, submit } from '../lib/api'
import { readLocal, saveLocal } from '../lib/browser'

type Notice = { message: string; error: boolean }
type Context = {
  session: Session
  routePending: boolean
  notify: (message: string, error?: boolean) => void
  dark: boolean
  toggleTheme: () => void
  refresh: (broadcast?: boolean) => Promise<boolean>
  perform: (path: string, body?: object, success?: string) => Promise<boolean>
}
const WorkspaceContext = createContext<Context | null>(null)

export function useSession() {
  const ctx = useContext(WorkspaceContext)
  if (!ctx) throw Error('需要 WorkspaceProvider')
  return ctx
}
export function useWorkspace() {
  const ctx = useSession()
  const workspace = ctx.session.workspace
  if (!workspace) throw Error('需要登录工作空间')
  return { ...ctx, workspace }
}

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const [snapshot, setSnapshot] = useState<{ session: Session; path: string }>()
  const [dark, setDark] = useState(() => readLocal('theme') === 'dark')
  const [notice, setNotice] = useState<Notice | null>(null)
  const [failure, setFailure] = useState('')
  const { pathname } = useLocation()
  const channel = useRef<BroadcastChannel | null>(null)
  const pending = useRef<AbortController | null>(null)
  const notify = useCallback((message: string, error = false) => setNotice({ message, error }), [])
  const refresh = useCallback(async (broadcast = false) => {
    const path = window.location.pathname
    pending.current?.abort()
    const request = new AbortController()
    pending.current = request
    if (broadcast) channel.current?.postMessage('refresh')
    try {
      const session = await getSession(path, request.signal)
      if (request.signal.aborted) return false
      setSnapshot({ session, path })
      setFailure('')
      return true
    } catch (e) {
      if (!request.signal.aborted) setFailure(message(e))
      return false
    } finally {
      if (pending.current === request) pending.current = null
    }
  }, [])
  const perform = useCallback(
    async (path: string, body: object = {}, success?: string) => {
      try {
        await submit(path, body)
      } catch (e) {
        notify(message(e), true)
        await refresh()
        return false
      }
      if (success) notify(success)
      await refresh(true)
      return true
    },
    [refresh, notify],
  )
  useEffect(() => {
    function changed(event: StorageEvent) {
      if (event.key === 'routerapi.theme') setDark(readLocal('theme') === 'dark')
    }
    const sync = () => {
      if (!document.hidden && !pending.current) void refresh()
    }
    if ('BroadcastChannel' in window) {
      channel.current = new BroadcastChannel('routerapi-session')
      channel.current.onmessage = () => void refresh()
    }
    window.addEventListener('storage', changed)
    window.addEventListener('focus', sync)
    document.addEventListener('visibilitychange', sync)
    const timer = setInterval(sync, pathname === '/iq-test' || pathname === '/' ? 15000 : 60000)
    void refresh()
    return () => {
      pending.current?.abort()
      channel.current?.close()
      channel.current = null
      window.removeEventListener('focus', sync)
      window.removeEventListener('storage', changed)
      document.removeEventListener('visibilitychange', sync)
      clearInterval(timer)
    }
  }, [refresh, pathname])
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    saveLocal('theme', dark ? 'dark' : 'light')
  }, [dark])
  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(null), 3500)
    return () => clearTimeout(t)
  }, [notice])

  if (!snapshot || failure)
    return (
      <main className="empty workspace-status" role="status">
        <img src={mark} alt="" width="48" height="48" />
        <h1>RouterAPI</h1>
        <p>{failure || '正在连接工作空间…'}</p>
        {!failure && <div className="loading-line" aria-hidden="true" />}
        {failure && (
          <button type="button" className="btn" onClick={() => void refresh()}>
            重试连接
          </button>
        )}
      </main>
    )
  return (
    <WorkspaceContext.Provider
      value={{
        session: snapshot.session,
        routePending: snapshot.path !== pathname,
        dark,
        refresh,
        perform,
        toggleTheme: () => setDark(!dark),
        notify,
      }}
    >
      {children}
      <div aria-live="polite">
        {notice && (
          <div className={'toast' + (notice.error ? ' error' : '')} role="status">
            {notice.error ? <AlertCircle /> : <CheckCircle2 />}
            {notice.message}
            <button className="icon-button" aria-label="关闭消息" onClick={() => setNotice(null)}>
              <X />
            </button>
          </div>
        )}
      </div>
    </WorkspaceContext.Provider>
  )
}
