import './styles/themes.css'
import './styles/base.css'
import './styles/demo.css'
import './styles/shell.css'
import { lazy, StrictMode, Suspense, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Link, Navigate, Outlet, Route, Routes, useLocation } from 'react-router'
import { WorkspaceProvider, useSession } from './components/Workspace'
import { canOpenAdminPage } from './lib/workspace'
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
const overview = loadPage(
  '数据概览',
  async () => (await import('./pages/AdminAnalytics')).AdminOverview,
)
const adminUsers = loadPage('用户管理', async () => (await import('./pages/AdminUsers')).AdminUsers)
const administrators = loadPage(
  '管理员管理',
  async () => (await import('./pages/Administrators')).Administrators,
)
const quotas = loadPage('资源配额', async () => (await import('./pages/AdminQuotas')).AdminQuotas)
const adminUpstreams = loadPage(
  '上游管理',
  async () => (await import('./pages/AdminUpstreams')).AdminUpstreams,
)
const adminModels = loadPage(
  '模型管理',
  async () => (await import('./pages/AdminModels')).AdminModels,
)
const adminUser = loadPage(
  '用户详情',
  async () => (await import('./pages/AdminUsers')).AdminUserDetail,
)
const adminUsage = loadPage(
  '全站用量',
  async () => (await import('./pages/AdminAnalytics')).AdminUsage,
)
const monitor = loadPage(
  '运行监控',
  async () => (await import('./pages/AdminMonitor')).AdminMonitor,
)
const cache = loadPage('缓存分析', async () => (await import('./pages/AdminCache')).AdminCache)
const alerts = loadPage('异常告警', async () => (await import('./pages/AdminAlerts')).AdminAlerts)
const diagnostics = loadPage(
  '请求诊断',
  async () => (await import('./pages/AdminDiagnostics')).AdminDiagnostics,
)
const requests = loadPage(
  '请求日志',
  async () => (await import('./pages/AdminAnalytics')).AdminRequests,
)
const invitations = loadPage(
  '邀请与 CDK',
  async () => (await import('./pages/AdminAccess')).AdminInvitations,
)
const audit = loadPage('操作审计', async () => (await import('./pages/AdminAccess')).AdminAudit)

function AdminOnly() {
  const { session } = useSession()
  const { pathname } = useLocation()
  const user = session.workspace?.user
  // 同一用户从其他标签页重新登录且权限改变时，丢弃之前的查询结果和未提交的表单。
  if (user && canOpenAdminPage(user, pathname))
    return <Outlet key={[user.role, ...user.permissions].join('/')} />
  return (
    <section className="empty">
      <h1>权限不足</h1>
      <p>当前账号没有此项管理权限，请联系超级管理员。</p>
      <Link to="/" className="btn primary">
        返回工作空间
      </Link>
    </section>
  )
}

function App() {
  const {
    session: { workspace },
  } = useSession()
  const location = useLocation()
  const from = location.state?.from
  const target =
    typeof from === 'string' &&
    /^\/(?:[a-z-]*|admin(?:\/(?:users(?:\/[a-f0-9]{32})?|administrators|quotas|upstreams|models|usage|requests|monitor|cache|alerts|diagnostics|invitations|audit))?\/?(?:\?[^#]*)?)$/i.test(
      from,
    )
      ? from
      : '/'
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
            <Navigate
              to="/login"
              replace
              state={{
                from:
                  location.pathname +
                  (location.pathname.startsWith('/admin/') ? location.search : ''),
              }}
            />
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
        <Route element={<AdminOnly />}>
          <Route path="/admin" element={overview} />
          <Route path="/admin/users" element={adminUsers} />
          <Route path="/admin/users/:userId" element={adminUser} />
          <Route path="/admin/administrators" element={administrators} />
          <Route path="/admin/quotas" element={quotas} />
          <Route path="/admin/upstreams" element={adminUpstreams} />
          <Route path="/admin/models" element={adminModels} />
          <Route path="/admin/usage" element={adminUsage} />
          <Route path="/admin/requests" element={requests} />
          <Route path="/admin/monitor" element={monitor} />
          <Route path="/admin/cache" element={cache} />
          <Route path="/admin/alerts" element={alerts} />
          <Route path="/admin/diagnostics" element={diagnostics} />
          <Route path="/admin/invitations" element={invitations} />
          <Route path="/admin/audit" element={audit} />
        </Route>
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
