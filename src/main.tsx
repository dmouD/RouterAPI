import './styles/themes.css'
import './styles/base.css'
import './styles/demo.css'
import './styles/shell.css'
import { lazy, StrictMode, Suspense, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Link, Navigate, Route, Routes, useLocation } from 'react-router'
import { WorkspaceProvider, useSession } from './components/Workspace'
import { Shell } from './components/Shell'
import { Guide } from './pages/Guide'
import { Dashboard } from './pages/Dashboard'
import { LoadingBlock } from './components/ui'
import { Login } from './pages/Login'
import { Invite } from './pages/Invite'
import { Changelog } from './pages/Changelog'
import { Settings } from './pages/Settings'
import { Tutorial } from './pages/Tutorial'
import './styles/motion.css'

function loadPage(label: string, load: () => Promise<ComponentType>) {
  const Page = lazy(async () => ({ default: await load() }))
  return (
    <Suspense fallback={<LoadingBlock label={'正在加载' + label} />}>
      <Page />
    </Suspense>
  )
}

const proxy = loadPage(' ISP 监控', async () => (await import('./pages/Proxy')).ProxyPage)
const channels = loadPage('渠道', async () => (await import('./pages/Channels')).Channels)
const accounts = loadPage('号池', async () => (await import('./pages/Accounts')).Accounts)
const chatgpt = loadPage(' ChatGPT 套餐', async () => (await import('./pages/ChatGPT')).ChatGPTPage)
const keys = loadPage(' API 密钥', async () => (await import('./pages/Keys')).Keys)
const usage = loadPage('使用记录', async () => (await import('./pages/Usage')).Usage)
const benchmark = loadPage('智商测试', async () => (await import('./pages/Benchmark')).Benchmark)

function App() {
  const {
    session: { workspace },
  } = useSession()
  const location = useLocation()
  const from = location.state?.from
  const target = typeof from === 'string' && /^\/[a-z-]*$/.test(from) ? from : '/'
  const entry = workspace ? <Navigate to={target} replace /> : <Login key={location.pathname} />
  return (
    <Routes>
      <Route path="/login" element={entry} />
      <Route path="/i/:code" element={entry} />
      <Route
        element={
          workspace ? (
            <Shell key={workspace.user.id} />
          ) : (
            <Navigate to="/login" replace state={{ from: location.pathname }} />
          )
        }
      >
        <Route path="/guide" element={<Guide />} />
        <Route index element={<Dashboard />} />
        <Route path="/proxy" element={proxy} />
        <Route path="/chatgpt" element={chatgpt} />
        <Route path="/accounts" element={accounts} />
        <Route path="/channels" element={channels} />
        <Route path="/keys" element={keys} />
        <Route path="/usage" element={usage} />
        <Route path="/iq-test" element={benchmark} />
        <Route path="/invite" element={<Invite />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="/changelog" element={<Changelog />} />
        <Route path="/tutorial" element={<Tutorial />} />
        <Route
          path="*"
          element={
            <div className="empty">
              <h1>页面不存在</h1>
              <Link className="btn primary" to="/guide">
                查看接入指南
              </Link>
            </div>
          }
        />
      </Route>
    </Routes>
  )
}
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <WorkspaceProvider>
        <App />
      </WorkspaceProvider>
    </BrowserRouter>
  </StrictMode>,
)
