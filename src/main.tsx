import './styles/themes.css'
import './styles/base.css'
import './styles/demo.css'
import './styles/shell.css'
import { lazy, StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Link, Navigate, Route, Routes, useLocation } from 'react-router'
import { WorkspaceProvider, useSession } from './components/Workspace'
import { Shell } from './components/Shell'
import { Guide } from './pages/Guide'
import { Dashboard } from './pages/Dashboard'
import { LoadingBlock } from './components/ui'
import { ChatGPTPage } from './pages/ChatGPT'
import { Accounts } from './pages/Accounts'
import { Keys } from './pages/Keys'
import { Usage } from './pages/Usage'
import { Benchmark } from './pages/Benchmark'
import { Login } from './pages/Login'
import { Invite } from './pages/Invite'
import { Changelog } from './pages/Changelog'
import { Settings } from './pages/Settings'
import { Tutorial } from './pages/Tutorial'
import './styles/motion.css'

const ProxyPage = lazy(async () => ({ default: (await import('./pages/Proxy')).ProxyPage }))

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
        <Route
          path="/proxy"
          element={
            <Suspense fallback={<LoadingBlock label="正在加载 ISP 监控" />}>
              <ProxyPage />
            </Suspense>
          }
        />
        <Route path="/chatgpt" element={<ChatGPTPage />} />
        <Route path="/accounts" element={<Accounts />} />
        <Route path="/keys" element={<Keys />} />
        <Route path="/usage" element={<Usage />} />
        <Route path="/iq-test" element={<Benchmark />} />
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
