import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, Outlet, useLocation, useNavigate } from 'react-router'
import {
  Activity,
  ArrowLeft,
  ArrowUpRight,
  Bell,
  BellRing,
  Database,
  ChartColumn,
  ChevronRight,
  CirclePlay,
  CircleUserRound,
  Compass,
  FileClock,
  Gauge,
  KeyRound,
  LayoutGrid,
  LogOut,
  Menu,
  MessageSquare,
  Moon,
  Network,
  Server,
  Boxes,
  Palette,
  PanelLeft,
  RotateCcwClock,
  Search,
  Settings,
  ShieldCheck,
  ScrollText,
  ScanSearch,
  SquareTerminal,
  Sun,
  UserPlus,
  Users,
  Waypoints,
  X,
  type LucideIcon,
} from 'lucide-react'
import { useWorkspace } from './Workspace'
import { readLocal, saveLocal } from '../lib/browser'
import { useAdminPolling } from './useAdminMonitor'
import {
  alertSummarySchema,
  alertInterval,
  adminRoleLabels,
  canOpenAdminPage,
  type AdminAccess,
} from '../lib/workspace'
import { AppearancePanel } from './Appearance'
import { Modal, Wordmark } from './ui'
import { animateNavIcon, animateSettingsGear } from '../lib/nav-icon-motion'
import { Tour } from './Tour'

type Destination = [path: string, title: string, icon: LucideIcon, keywords: string]

const destinations: Destination[] = [
  ['/', '工作台', LayoutGrid, '首页 概览 dashboard'],
  ['/proxy', '我的 ISP', Network, '网络 代理 出口 线路 proxy'],
  ['/accounts', '我的号池', Users, '账号 授权 质检 accounts'],
  ['/channels', '渠道管理', Waypoints, '渠道 路由 上游 调度 channels routing'],
  ['/keys', 'API 密钥', KeyRound, '秘钥 key'],
  ['/chatgpt', 'ChatGPT 套餐', MessageSquare, '本机 对话 套餐 chatgpt'],
  ['/usage', '使用记录', ChartColumn, '用量 统计 费用 usage'],
  ['/iq-test', '智商测试', Activity, '模型 评测 benchmark'],
  ['/guide', '接入指南', SquareTerminal, '配置 文档 guide codex'],
  ['/tutorial', '教程视频', CirclePlay, '入门 tutorial'],
  ['/changelog', '更新日志', RotateCcwClock, '版本 发布 Changelog'],
  ['/invite', '邀请注册', UserPlus, '好友 invite CDK'],
  ['/settings', '个人设置', Settings, '账户 密码 安全 settings'],
]

const groups: { label?: string; paths: string[] }[] = [
  { paths: ['/'] },
  { label: '资源', paths: ['/proxy', '/accounts', '/channels', '/keys', '/chatgpt'] },
  { label: '使用与接入', paths: ['/usage', '/iq-test', '/guide'] },
  { label: '更多', paths: ['/tutorial', '/changelog', '/invite'] },
]

const adminDestinations: Destination[] = [
  ['/admin', '数据概览', LayoutGrid, '管理后台 实例 概览 dashboard'],
  ['/admin/users', '用户管理', Users, '成员 账号 资源'],
  ['/admin/administrators', '管理员管理', ShieldCheck, '角色 授权 撤销 权限'],
  ['/admin/quotas', '资源配额', Gauge, '额度 上限 账号 名额'],
  ['/admin/upstreams', '上游管理', Server, '供应商 服务 接口 地址 预设 upstream'],
  ['/admin/models', '模型管理', Boxes, '模型映射 别名 目录 model'],
  ['/admin/monitor', '运行监控', Activity, '实时 并发 延迟 上游健康 monitor'],
  ['/admin/cache', '缓存分析', Database, '缓存 会话 复用 账号 调度 cache'],
  ['/admin/alerts', '异常告警', BellRing, '规则 告警 通知 邮件 alerts'],
  ['/admin/diagnostics', '请求诊断', ScanSearch, '故障 调度 请求编号 错误 diagnostics'],
  ['/admin/usage', '全站用量', ChartColumn, '消耗 统计 费用'],
  ['/admin/requests', '请求日志', ScrollText, '模型 状态码 失败 记录'],
  ['/admin/invitations', '邀请与 CDK', UserPlus, '注册 来源 激活码'],
  ['/admin/audit', '操作审计', FileClock, '管理员 操作记录'],
]
const adminGroups = [
  {
    label: '管理后台',
    paths: ['/admin', '/admin/users', '/admin/administrators', '/admin/quotas'],
  },
  { label: '上游与模型', paths: ['/admin/upstreams', '/admin/models'] },
  {
    label: '用量与监控',
    paths: [
      '/admin/monitor',
      '/admin/diagnostics',
      '/admin/cache',
      '/admin/alerts',
      '/admin/usage',
      '/admin/requests',
    ],
  },
  { label: '注册与审计', paths: ['/admin/invitations', '/admin/audit'] },
]

function AlertBell() {
  const { data, error } = useAdminPolling('alert-summary', {}, alertSummarySchema, alertInterval)
  const n = data?.pending ?? 0
  const label = error ? '告警数量读取失败，查看异常告警' : '查看异常告警，' + n + ' 条待处理'
  return (
    <Link to="/admin/alerts" className="icon-button alert-bell" title={label} aria-label={label}>
      <Bell aria-hidden="true" />
      {n > 0 && <span aria-hidden="true">{n > 99 ? '99+' : n}</span>}
    </Link>
  )
}

function adminHome(user: AdminAccess) {
  return adminDestinations.find(([path]) => canOpenAdminPage(user, path))?.[0] ?? '/'
}

function isAdminPath(path: string) {
  return path === '/admin' || path.startsWith('/admin/')
}

function usePagePath() {
  return useLocation().pathname.replace(/\/$/, '').toLowerCase() || '/'
}

function Sidebar({ close, mini = false }: { close?: () => void; mini?: boolean }) {
  const pathname = usePagePath()
  const {
    workspace: { user },
  } = useWorkspace()
  const asideRef = useRef<HTMLElement>(null)
  const navRef = useRef<HTMLElement>(null)
  const highlightRef = useRef<HTMLElement>(null)
  const animated = useRef(false)

  useLayoutEffect(() => {
    const root = asideRef.current
    const nav = navRef.current
    const bar = highlightRef.current
    if (!root || !nav || !bar) return
    const align = (animate: boolean) => {
      const active = root.querySelector<HTMLElement>('.navlink[aria-current="page"]')
      if (!active) {
        bar.hidden = true
        return
      }
      bar.hidden = false
      const target = active.getBoundingClientRect()
      const origin = root.getBoundingClientRect()
      const x = target.left - origin.left
      const y = target.top - origin.top
      const key = `${x},${y},${target.width},${target.height}`
      if (bar.dataset.pos === key) return
      bar.dataset.pos = key
      if (!animate) bar.style.transition = 'none'
      bar.style.transform = `translate3d(${x}px, ${y}px, 0)`
      bar.style.width = target.width + 'px'
      bar.style.height = target.height + 'px'
      if (!animate) {
        bar.getBoundingClientRect()
        bar.style.transition = ''
      }
    }
    align(animated.current)
    animated.current = true
    const realign = () => align(false)
    const ro = new ResizeObserver(realign)
    ro.observe(root)
    ro.observe(nav)
    window.addEventListener('resize', realign)
    nav.addEventListener('scroll', realign, { passive: true })
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', realign)
      nav.removeEventListener('scroll', realign)
    }
  }, [pathname, mini])

  const admin = user.admin && isAdminPath(pathname)
  const visibleGroups = admin
    ? adminGroups
        .map((group) => ({
          ...group,
          paths: group.paths.filter((path) => canOpenAdminPage(user, path)),
        }))
        .filter((group) => group.paths.length)
    : groups
  const linkFor = (path: string) =>
    (admin ? adminDestinations : destinations).find(([p]) => p === path)!
  const activePath = admin && pathname.startsWith('/admin/users/') ? '/admin/users' : pathname
  const switchLabel = admin ? '返回工作空间' : '管理后台'

  return (
    <aside ref={asideRef} className={'side' + (close ? ' in-drawer' : '')}>
      <i ref={highlightRef} className="nav-highlight highlight" aria-hidden="true" />
      <div className="brand-row logorow">
        <Link to={admin ? adminHome(user) : '/'} className="brand" onClick={close}>
          <Wordmark />
        </Link>
        {close && (
          <button type="button" className="icon-button" aria-label="收起导航" onClick={close}>
            <X />
          </button>
        )}
      </div>
      <nav
        ref={navRef}
        className="rail"
        aria-label={admin ? '管理后台' : '工作空间'}
        onPointerOver={animateNavIcon}
        onFocus={animateNavIcon}
      >
        {visibleGroups.map((group) => (
          <div key={group.label ?? 'root'} className="rail-group">
            {group.label && <small>{group.label}</small>}
            {group.paths.map((path) => {
              const [, title, Icon] = linkFor(path)
              return (
                <Link
                  key={path}
                  to={path}
                  title={mini ? title : undefined}
                  aria-label={mini ? title : undefined}
                  className="navlink nav-item"
                  aria-current={activePath === path ? 'page' : undefined}
                  onClick={close}
                >
                  <Icon size={18} />
                  <span>{title}</span>
                </Link>
              )
            })}
          </div>
        ))}
      </nav>
      <div className="side-foot">
        {user.admin && (
          <Link
            to={admin ? '/' : adminHome(user)}
            className="navlink nav-item"
            title={mini ? switchLabel : undefined}
            aria-label={mini ? switchLabel : undefined}
            onClick={close}
          >
            {admin ? <ArrowLeft size={18} /> : <ShieldCheck size={18} />}
            <span>{switchLabel}</span>
          </Link>
        )}
        <Link
          to="/settings"
          className="navlink nav-item"
          aria-current={pathname === '/settings' ? 'page' : undefined}
          title={mini ? '个人设置' : undefined}
          aria-label={mini ? '个人设置' : undefined}
          onPointerEnter={(e) => animateSettingsGear(e.currentTarget, 'hover')}
          onClick={(e) => {
            animateSettingsGear(e.currentTarget, 'click')
            close?.()
          }}
        >
          <Settings size={18} />
          <span>个人设置</span>
        </Link>
        <Link to="/settings" className="profile" title={user.email} onClick={close}>
          <span className="avatar" aria-hidden="true">
            {user.email[0]?.toUpperCase()}
          </span>
          <span className="profile-text">
            <b>{user.admin ? adminRoleLabels[user.role] : '个人账户'}</b>
            <small>{user.email}</small>
          </span>
        </Link>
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
      className="nav-drawer"
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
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
  const {
    workspace: { user },
  } = useWorkspace()
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const pages = user.admin
    ? [...destinations, ...adminDestinations.filter(([path]) => canOpenAdminPage(user, path))]
    : destinations
  const matches = pages.filter(([path, name, , keywords]) =>
    [name, keywords, path].join(' ').toLowerCase().includes(query.trim().toLowerCase()),
  )
  useLayoutEffect(() => {
    list.current?.children[index]?.scrollIntoView({ block: 'nearest' })
  }, [index, query])
  return (
    <Modal title="快速跳转" className="page-search" onClose={close}>
      <div className="search-field">
        <Search size={17} />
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
      <div id="page-options" role="listbox" aria-label="页面" ref={list} className="search-results">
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
            <Icon size={17} />
            <span>{name}</span>
            <small>/{path === '/' ? '' : path.slice(1)}</small>
            <ArrowUpRight size={14} />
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
  const [palette, setPalette] = useState(false)
  const [userMenu, setUserMenu] = useState(false)
  const userMenuWrap = useRef<HTMLDivElement>(null)
  const userMenuBtn = useRef<HTMLButtonElement>(null)
  const {
    workspace: { user },
    dark,
    toggleTheme,
    perform,
    routePending,
  } = useWorkspace()
  const themeLabel = dark ? '切换为亮色模式' : '切换为暗色模式'
  const admin = user.admin && isAdminPath(pathname)
  const pages = admin ? adminDestinations : destinations
  const current =
    isAdminPath(pathname) && !canOpenAdminPage(user, pathname)
      ? '权限不足'
      : admin && /^\/admin\/users\/[^/]+$/.test(pathname)
        ? '用户详情'
        : (pages.find(([path]) => path === pathname)?.[1] ?? '页面不存在')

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

  useEffect(() => {
    if (!userMenu) return
    const onDown = (e: PointerEvent) => {
      if (!userMenuWrap.current?.contains(e.target as Node)) setUserMenu(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setUserMenu(false)
        userMenuBtn.current?.focus()
      }
    }
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('keydown', onKey)
    }
  }, [userMenu])

  useLayoutEffect(() => {
    window.scrollTo(0, 0)
    setDrawer(false)
    setSearch(false)
    setNews(false)
    setUserMenu(false)
    document.title = current + ' · RouterAPI'
  }, [pathname, current])

  return (
    <div className="workspace" data-mini={collapsed ? 'y' : 'n'}>
      <a href="#content" className="skip">
        跳转到主要内容
      </a>
      <Sidebar mini={collapsed} />
      {drawer && <Drawer close={() => setDrawer(false)} />}
      <div className="shell">
        <header className="topbar">
          <div className="crumbs headleft">
            <button
              type="button"
              className="icon-button menu-button"
              aria-label="展开导航"
              onClick={() => setDrawer(true)}
            >
              <Menu />
            </button>
            <button
              type="button"
              className="icon-button collapse-button"
              aria-label={collapsed ? '显示侧栏' : '隐藏侧栏'}
              aria-expanded={!collapsed}
              title={collapsed ? '显示侧栏' : '隐藏侧栏'}
              onClick={() => {
                saveLocal('navigation', collapsed ? 'expanded' : 'collapsed')
                setCollapsed(!collapsed)
              }}
            >
              <PanelLeft />
            </button>
            <Link to={admin ? adminHome(user) : '/'}>{admin ? '管理后台' : '工作空间'}</Link>
            <ChevronRight size={14} />
            <b key={current}>{current}</b>
          </div>
          <div className="top-actions tools">
            {canOpenAdminPage(user, '/admin/alerts') && <AlertBell />}
            <button
              type="button"
              className="icon-button"
              aria-label="快速跳转"
              title="查找页面 (Ctrl K)"
              onClick={() => setSearch(true)}
            >
              <Search />
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label="外观"
              title="外观与主题"
              onClick={() => setPalette(true)}
            >
              <Palette />
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label={themeLabel}
              title={themeLabel}
              onClick={toggleTheme}
            >
              {dark ? <Sun /> : <Moon />}
            </button>
            <div className="usermenu-wrap" ref={userMenuWrap}>
              <button
                type="button"
                ref={userMenuBtn}
                className="icon-button"
                aria-label="用户菜单"
                title="用户菜单"
                aria-expanded={userMenu}
                aria-haspopup="menu"
                onClick={() => setUserMenu(!userMenu)}
              >
                <CircleUserRound />
              </button>
              {userMenu && (
                <div className="dropdown user-menu" role="menu" aria-label="用户菜单">
                  <div className="user-menu-head">
                    <b>{user.admin ? adminRoleLabels[user.role] : '个人账户'}</b>
                    <small>{user.email}</small>
                  </div>
                  <Link role="menuitem" to="/settings" onClick={() => setUserMenu(false)}>
                    <Settings size={15} aria-hidden="true" />
                    <span>个人设置</span>
                  </Link>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setUserMenu(false)
                      setTour(true)
                    }}
                  >
                    <Compass size={15} aria-hidden="true" />
                    <span>操作引导</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setUserMenu(false)
                      setNews(true)
                    }}
                  >
                    <Bell size={15} aria-hidden="true" />
                    <span>系统公告</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="user-logout"
                    onClick={() => {
                      setUserMenu(false)
                      void perform('logout', {}, '已退出工作空间')
                    }}
                  >
                    <LogOut size={15} aria-hidden="true" />
                    <span>退出</span>
                  </button>
                </div>
              )}
            </div>
          </div>
          {routePending && <div className="loading-line route-progress" aria-hidden="true" />}
        </header>
        <main
          id="content"
          className={pathname === '/' ? 'page-sections p-home' : 'page-sections'}
          tabIndex={-1}
        >
          <Outlet />
        </main>
      </div>
      {search && <PageSearch close={() => setSearch(false)} />}
      {palette && (
        <Modal title="外观与主题" size="wide" onClose={() => setPalette(false)}>
          <AppearancePanel compact />
        </Modal>
      )}
      {news && (
        <Modal
          title="系统公告"
          onClose={() => {
            setNews(false)
            requestAnimationFrame(() => userMenuBtn.current?.focus())
          }}
        >
          <div className="stack">
            <h3>接入前请确认上游与用量</h3>
            <p>
              使用「操作引导」配置 ISP、上游账号与 API
              密钥。质检、模型测试和客户端请求会使用你的上游额度。
            </p>
            <Link className="text-link" to="/changelog" onClick={() => setNews(false)}>
              查看版本更新 <ChevronRight size={14} />
            </Link>
          </div>
        </Modal>
      )}
      {tour && <Tour close={() => setTour(false)} />}
    </div>
  )
}
