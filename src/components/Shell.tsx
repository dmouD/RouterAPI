import { useLayoutEffect, useRef, useState } from 'react'
import { Link, NavLink, Outlet, useLocation } from 'react-router'
import {
  Activity,
  Bell,
  ChartColumn,
  ChevronRight,
  Compass,
  Key,
  LayoutGrid,
  LockKeyhole,
  LogOut,
  Menu,
  Moon,
  Network,
  Play,
  Settings,
  ShieldCheck,
  SquareTerminal,
  Sun,
  Tag,
  UserPlus,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react'
import { useWorkspace } from './Workspace'
import { Modal } from './ui'
import { Tour } from './Tour'
import mark from '../mark.svg'

const primary: [string, string, LucideIcon][] = [
  ['/', '工作台', LayoutGrid],
  ['/proxy', '我的 ISP', Network],
  ['/accounts', '我的号池', Users],
  ['/keys', 'API 密钥', Key],
  ['/usage', '使用记录', ChartColumn],
  ['/iq-test', '智商测试', Activity],
  ['/guide', '接入指南', SquareTerminal],
]
const secondary: [string, string, LucideIcon, string, string?][] = [
  ['/invite', '邀请注册', UserPlus, '分享专属链接 · 好友免码入驻', '免 CDK'],
  ['/changelog', 'Changelog', Tag, '版本发布与更新日志'],
  ['/tutorial', '教程视频', Play, '4 步上手与账号接入', 'HD'],
]

function usePagePath() {
  return useLocation().pathname.replace(/\/$/, '').toLowerCase() || '/'
}

function Sidebar({ close }: { close?: () => void }) {
  const pathname = usePagePath()
  const active = primary.findIndex(
    ([path]) => path === (pathname === '/chatgpt' ? '/accounts' : pathname),
  )
  const {
    workspace: { user },
  } = useWorkspace()
  return (
    <aside className="sidebar">
      <div className="row between">
        <Link to="/" className="brand" onClick={close}>
          <img src={mark} width="40" height="40" alt="" />
          <span>
            <b>RouterAPI</b>
            <small>我的专属 AI 工作空间</small>
          </span>
        </Link>
        {close && (
          <button className="icon-button" aria-label="收起导航" onClick={close}>
            <X />
          </button>
        )}
      </div>
      <div className="identity">
        <span className="symbol">
          <ShieldCheck />
        </span>
        <div>
          <b>私人工作空间</b>
          <small>专属账号 · 独立出口</small>
        </div>
      </div>
      <nav aria-label="工作空间导航">
        <div className="nav-heading">工作空间导航</div>
        <div className="nav-links">
          {active >= 0 && (
            <span
              aria-hidden="true"
              className="nav-highlight"
              style={{ transform: 'translateY(calc(' + active + ' * (100% + var(--nav-gap))))' }}
            />
          )}
          {primary.map(([path, title, Icon], i) => (
            <Link
              className={'nav-item' + (active === i ? ' active' : '')}
              aria-current={active === i ? 'page' : undefined}
              key={path}
              to={path}
              onClick={close}
            >
              <Icon />
              {title}
            </Link>
          ))}
        </div>
      </nav>
      <div className="sidebar-bottom">
        {secondary.map(([path, title, Icon, subtitle, badge]) => (
          <NavLink className="shortcut" to={path} key={path} onClick={close}>
            <span className="symbol">
              <Icon />
            </span>
            <span>
              <b>
                {title}
                {badge && <span className="micro-badge">{badge}</span>}
              </b>
              <small>{subtitle}</small>
            </span>
            <ChevronRight />
          </NavLink>
        ))}
        <div className="isolation">
          <b>
            <LockKeyhole />
            只属于你的账号池
          </b>
          <p>每个工作空间独立管理账号、密钥和出口。调度仅使用你的可用账号。</p>
        </div>
        <NavLink className="profile" title="个人设置" to="/settings" onClick={close}>
          <span className="symbol">{user.email[0].toUpperCase()}</span>
          <span>
            <b>{user.admin ? '管理员' : '个人账户'}</b>
            <small>{user.email}</small>
          </span>
          <Settings />
        </NavLink>
      </div>
    </aside>
  )
}

function Drawer({ close }: { close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label="导航菜单"
      className="drawer"
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <Sidebar close={close} />
    </dialog>
  )
}

export function Shell() {
  const pathname = usePagePath()
  const [drawer, setDrawer] = useState(false)
  const [news, setNews] = useState(false)
  const [tour, setTour] = useState(false)
  const { dark, toggleTheme, perform, routePending } = useWorkspace()
  const themeLabel = dark ? '切换为亮色模式' : '切换为暗色模式'
  const current =
    [...primary, ...secondary].find(([path]) => path === pathname)?.[1] ??
    (pathname === '/settings'
      ? '个人设置'
      : pathname === '/chatgpt'
        ? 'ChatGPT 套餐'
        : '页面不存在')
  useLayoutEffect(() => {
    window.scrollTo(0, 0)
    setDrawer(false)
    setNews(false)
    document.title = current + ' · RouterAPI'
  }, [pathname, current])
  return (
    <div className="workspace">
      <a href="#content" className="skip">
        跳转到主要内容
      </a>
      <Sidebar />
      {drawer && <Drawer close={() => setDrawer(false)} />}
      <div className="workspace-inner">
        <header className="topbar">
          <div className="crumbs">
            <button
              className="icon-button menu-button"
              aria-label="展开导航"
              onClick={() => setDrawer(true)}
            >
              <Menu />
            </button>
            <Link to="/">工作空间</Link>
            <ChevronRight />
            <b key={current}>{current}</b>
          </div>
          <div className="top-actions">
            <button
              className="tour-button"
              aria-label="打开配置引导"
              title="查看当前页及全流程配置气泡引导"
              onClick={() => setTour(true)}
            >
              <Compass />
              <span>操作引导</span>
            </button>
            <span className="pool-badge">
              <ShieldCheck />
              独立账号池
            </span>
            <button
              className="icon-button"
              aria-label="系统公告"
              title="查看全部公告"
              onClick={() => setNews(true)}
            >
              <Bell />
            </button>
            <button
              className="icon-button"
              aria-label={themeLabel}
              title={themeLabel}
              onClick={toggleTheme}
            >
              {dark ? <Sun /> : <Moon />}
            </button>
            <button
              className="logout"
              aria-label="退出"
              onClick={() => void perform('logout', {}, '已退出工作空间')}
            >
              <LogOut />
              <span>退出</span>
            </button>
          </div>
          {routePending && <div className="loading-line route-progress" aria-hidden="true" />}
        </header>
        <main id="content" className="page-sections" tabIndex={-1}>
          <Outlet />
        </main>
        <footer className="workspace-footer">
          <strong>PRIVATE POOL</strong>
          <span>RouterAPI · 自托管工作空间</span>
        </footer>
      </div>
      {news && (
        <Modal title="系统公告" onClose={() => setNews(false)}>
          <div className="stack">
            <h3>接入前请确认上游与用量</h3>
            <p>
              使用「操作引导」配置 ISP、上游账号与 API
              密钥。质检、模型测试和客户端请求会使用你的上游额度。
            </p>
            <Link className="text-link" to="/changelog" onClick={() => setNews(false)}>
              查看版本更新 <ChevronRight />
            </Link>
          </div>
        </Modal>
      )}
      {tour && <Tour close={() => setTour(false)} />}
    </div>
  )
}
