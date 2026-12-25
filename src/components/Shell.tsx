import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router'
import {
  Activity,
  ArrowUpRight,
  Bell,
  ChartColumn,
  ChevronRight,
  Compass,
  Key,
  Layers,
  LayoutGrid,
  LogOut,
  Menu,
  MessageSquare,
  Moon,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  Search,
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
import { readLocal, saveLocal } from '../lib/browser'
import { Modal, Wordmark } from './ui'
import { Tour } from './Tour'

type Destination = [path: string, title: string, icon: LucideIcon, keywords: string]

const primary: Destination[] = [
  ['/', '工作台', LayoutGrid, '首页 概览 dashboard'],
  ['/proxy', '我的 ISP', Network, '网络 代理 出口 线路 proxy'],
  ['/accounts', '我的号池', Users, '账号 授权 质检 accounts'],
  ['/keys', 'API 密钥', Key, '秘钥 key'],
  ['/usage', '使用记录', ChartColumn, '用量 统计 费用 usage'],
  ['/iq-test', '智商测试', Activity, '模型 评测 benchmark'],
  ['/guide', '接入指南', SquareTerminal, '配置 文档 guide codex'],
]
const secondary: Destination[] = [
  ['/invite', '邀请注册', UserPlus, '好友 invite CDK'],
  ['/tutorial', '教程视频', Play, '入门 tutorial'],
  ['/changelog', '更新日志', Tag, '版本 发布 Changelog'],
]
const destinations: Destination[] = [
  ...primary,
  ...secondary,
  ['/chatgpt', 'ChatGPT 套餐', MessageSquare, '本机 对话'],
  ['/settings', '个人设置', Settings, '账户 密码 安全 settings'],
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
      <div className="brand-row">
        <Link to="/" className="brand" onClick={close}>
          <Wordmark />
        </Link>
        {close && (
          <button className="icon-button" aria-label="收起导航" onClick={close}>
            <X />
          </button>
        )}
      </div>
      <nav aria-label="工作空间导航">
        <div className="nav-heading">工作空间</div>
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
              aria-current={pathname === path ? 'page' : undefined}
              key={path}
              to={path}
              onClick={close}
            >
              <Icon />
              {title}
            </Link>
          ))}
        </div>
        <div className="nav-heading">更多资源</div>
        {secondary.map(([path, title, Icon]) => (
          <NavLink className="nav-item" to={path} key={path} onClick={close}>
            <Icon />
            {title}
          </NavLink>
        ))}
      </nav>
      <div className="sidebar-bottom">
        <div className="isolation">
          <ShieldCheck />
          <span>
            私人工作空间<small>账号与出口独立管理</small>
          </span>
        </div>
        <NavLink className="profile" title="个人设置" to="/settings" onClick={close}>
          <span className="symbol" aria-hidden="true">
            {user.email[0].toUpperCase()}
          </span>
          <span>
            <b>{user.admin ? '管理员' : '个人账户'}</b>
            <small>{user.email}</small>
          </span>
          <Settings aria-label="个人设置" role="img" />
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

function PageSearch({ close }: { close: () => void }) {
  const navigate = useNavigate()
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const matches = destinations.filter(([path, name, , keywords]) =>
    [name, keywords, path].join(' ').toLowerCase().includes(query.trim().toLowerCase()),
  )
  useLayoutEffect(() => {
    list.current?.children[index]?.scrollIntoView({ block: 'nearest' })
  }, [index, query])
  return (
    <Modal title="快速跳转" className="page-search" onClose={close}>
      <div className="search-field">
        <Search />
        <input
          data-focus
          aria-label="搜索页面"
          placeholder="输入页面名或关键词"
          role="combobox"
          aria-expanded="true"
          aria-controls="page-options"
          aria-autocomplete="list"
          aria-activedescendant={matches.length ? 'page-option-' + index : undefined}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            setIndex(0)
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || !matches.length) return
            if (event.key === 'Enter') {
              event.preventDefault()
              navigate(matches[index][0])
              close()
            } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              const step = event.key === 'ArrowDown' ? 1 : -1
              setIndex((i) => (i + step + matches.length) % matches.length)
            }
          }}
        />
      </div>
      <div id="page-options" role="listbox" aria-label="页面" ref={list}>
        {matches.map(([path, name, Icon], i) => (
          <Link
            id={'page-option-' + i}
            role="option"
            aria-selected={index === i}
            tabIndex={-1}
            key={path}
            to={path}
            onClick={close}
          >
            <Icon />
            {name}
            <ArrowUpRight />
          </Link>
        ))}
      </div>
      {!matches.length && <p role="status">没有找到匹配的页面</p>}
      <small>↑ ↓ 选择页面　Enter 打开　Esc 关闭</small>
    </Modal>
  )
}

export function Shell() {
  const pathname = usePagePath()
  const [drawer, setDrawer] = useState(false)
  const [collapsed, setCollapsed] = useState(() => readLocal('navigation') === 'collapsed')
  const [search, setSearch] = useState(false)
  const [news, setNews] = useState(false)
  const [tour, setTour] = useState(false)
  const { dark, toggleTheme, perform, routePending } = useWorkspace()
  const themeLabel = dark ? '切换为亮色模式' : '切换为暗色模式'
  const current = destinations.find(([path]) => path === pathname)?.[1] ?? '页面不存在'

  useEffect(() => {
    function openSearch(event: KeyboardEvent) {
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'k' &&
        !event.isComposing &&
        !document.querySelector('dialog[open]') &&
        !(
          event.target instanceof HTMLElement &&
          (event.target.isContentEditable || event.target.matches('input, textarea, select'))
        )
      ) {
        event.preventDefault()
        setSearch(true)
      }
    }
    window.addEventListener('keydown', openSearch)
    return () => window.removeEventListener('keydown', openSearch)
  }, [])
  useLayoutEffect(() => {
    window.scrollTo(0, 0)
    setDrawer(false)
    setSearch(false)
    setNews(false)
    document.title = current + ' · RouterAPI'
  }, [pathname, current])
  return (
    <div className={collapsed ? 'workspace collapsed' : 'workspace'}>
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
            <button
              className="icon-button collapse-button"
              aria-label={collapsed ? '显示侧栏' : '隐藏侧栏'}
              aria-expanded={!collapsed}
              title={collapsed ? '显示侧栏' : '隐藏侧栏'}
              onClick={() => {
                saveLocal('navigation', collapsed ? 'expanded' : 'collapsed')
                setCollapsed(!collapsed)
              }}
            >
              {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
            </button>
            <Link to="/">工作空间</Link>
            <ChevronRight />
            <b key={current}>{current}</b>
          </div>
          <div className="top-actions">
            <button
              className="jump-button"
              aria-label="快速跳转"
              aria-keyshortcuts="Control+k Meta+k"
              onClick={() => setSearch(true)}
            >
              <Search />
              <span>快速跳转</span>
              <kbd>{/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'}</kbd>
            </button>
            <button
              className="tour-button"
              aria-label="打开配置引导"
              title="查看当前页及全流程配置气泡引导"
              onClick={() => setTour(true)}
            >
              <Compass />
              <span>操作引导</span>
            </button>
            <span className="action-divider" />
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
          <span className="row">
            <Layers />
            RouterAPI
          </span>
          <span>自托管工作空间</span>
        </footer>
      </div>
      {search && <PageSearch close={() => setSearch(false)} />}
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
