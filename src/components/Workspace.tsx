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
import {
  appearanceStorageKey,
  appearanceThemes,
  defaultAppearance,
  parseAppearance,
  resolveDarkMode,
  type AppearancePrefs,
} from '../lib/appearance'

type Notice = { message: string; error: boolean }
type Context = {
  session: Session
  routePending: boolean
  notify: (message: string, error?: boolean) => void
  dark: boolean
  toggleTheme: () => void
  appearance: AppearancePrefs
  updateAppearance: (patch: Partial<AppearancePrefs>) => void
  resetAppearance: () => void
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

function mediaMatches(query: string) {
  return typeof window.matchMedia === 'function' && window.matchMedia(query).matches
}

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const [snapshot, setSnapshot] = useState<{ session: Session; path: string }>()
  const [appearance, setAppearance] = useState<AppearancePrefs>(() =>
    parseAppearance(readLocal('appearance'), readLocal('theme')),
  )
  const [systemDark, setSystemDark] = useState(() => mediaMatches('(prefers-color-scheme: dark)'))
  const [systemReduced, setSystemReduced] = useState(() =>
    mediaMatches('(prefers-reduced-motion: reduce)'),
  )
  const dark = resolveDarkMode(appearance.mode, systemDark)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [failure, setFailure] = useState('')
  const { pathname } = useLocation()
  const channel = useRef<BroadcastChannel | null>(null)
  const pending = useRef<AbortController | null>(null)
  const notify = useCallback((message: string, error = false) => setNotice({ message, error }), [])
  const updateAppearance = useCallback((patch: Partial<AppearancePrefs>) => {
    setAppearance((current) => ({ ...current, ...patch }))
  }, [])
  const resetAppearance = useCallback(() => setAppearance({ ...defaultAppearance }), [])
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
      if (event.key === appearanceStorageKey || event.key === null) {
        setAppearance(parseAppearance(readLocal('appearance'), readLocal('theme')))
      }
    }
    const channels = pathname.replace(/\/$/, '').toLowerCase() === '/channels'
    const sync = () => {
      if (channels && document.querySelector('dialog[open]')) return
      if (!document.hidden && !pending.current) void refresh()
    }
    if ('BroadcastChannel' in window) {
      channel.current = new BroadcastChannel('routerapi-session')
      channel.current.onmessage = () => void refresh()
    }
    window.addEventListener('storage', changed)
    window.addEventListener('focus', sync)
    document.addEventListener('visibilitychange', sync)
    const interval = channels ? 10000 : pathname === '/iq-test' || pathname === '/' ? 15000 : 60000
    const timer = setInterval(sync, interval)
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

  // 临时委派到期时主动向服务端复核，仍以服务端时间和登录状态为准。
  useEffect(() => {
    const expires = snapshot?.session.workspace?.user.expires
    if (!expires) return
    const delay = expires - Date.now()
    if (delay < 0 || delay > 2_147_483_646) return
    const timer = window.setTimeout(() => void refresh(), delay + 1)
    return () => window.clearTimeout(timer)
  }, [snapshot, refresh])

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const color = window.matchMedia('(prefers-color-scheme: dark)')
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const onColor = () => setSystemDark(color.matches)
    const onMotion = () => setSystemReduced(motion.matches)
    color.addEventListener('change', onColor)
    motion.addEventListener('change', onMotion)
    return () => {
      color.removeEventListener('change', onColor)
      motion.removeEventListener('change', onMotion)
    }
  }, [])

  useLayoutEffect(() => {
    const root = document.documentElement
    const mode = dark ? 'dark' : 'light'
    root.dataset.theme = mode
    root.dataset.mode = mode
    root.dataset.palette = (appearanceThemes[appearance.theme] ?? appearanceThemes[2]).key
    root.dataset.density = appearance.density === 'compact' ? '1' : '0'
    root.dataset.still = systemReduced || appearance.motion === 'reduced' ? 'yes' : 'no'
    const encoded = JSON.stringify(appearance)
    if (readLocal('appearance') !== encoded) saveLocal('appearance', encoded)
  }, [appearance, dark, systemReduced])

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
        appearance,
        updateAppearance,
        resetAppearance,
        refresh,
        perform,
        toggleTheme: () => updateAppearance({ mode: dark ? 'light' : 'dark' }),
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
