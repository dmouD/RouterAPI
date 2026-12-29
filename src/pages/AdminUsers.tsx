import { useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router'
import {
  ArrowLeft,
  ChartColumn,
  ChevronRight,
  Gauge,
  KeyRound,
  ListFilter,
  Network,
  Search,
  UserRound,
  Users,
  Waypoints,
} from 'lucide-react'
import {
  AdminPager,
  AdminRefresh,
  AdminState,
  adminTime,
  useAdminQuery,
} from '../components/AdminUI'
import { Empty, PageTitle, Select } from '../components/ui'
import { AdminNote } from '../components/AdminNote'
import { useWorkspace } from '../components/Workspace'
import {
  adminRoleLabels,
  adminUser,
  adminUsers,
  canAdmin,
  type AdminUser,
  type AdminUserSummary,
} from '../lib/workspace'
import { AdminRoleButton } from './Administrators'
import { AdminQuotaButton } from './AdminQuotas'
import { share } from '../lib/usage'
import '../styles/admin-users.css'

const number = new Intl.NumberFormat('zh-CN')
const sourceNames = {
  initial: '首次初始化',
  invite: '邀请注册',
  cdk: 'CDK 注册',
  unknown: '未记录',
}
const filters = [
  {
    field: 'role',
    label: '用户角色',
    options: [
      { value: 'all', label: '全部角色' },
      { value: 'admin', label: '管理员' },
      { value: 'user', label: '普通用户' },
    ],
  },
  {
    field: 'joined',
    label: '注册时间',
    options: [
      { value: 'all', label: '全部注册时间' },
      { value: '7d', label: '近 7 天注册' },
      { value: '30d', label: '近 30 天注册' },
    ],
  },
  {
    field: 'activity',
    label: '调用情况',
    options: [
      { value: 'all', label: '全部调用情况' },
      { value: 'today', label: '今日有调用' },
      { value: 'never', label: '从未调用' },
    ],
  },
] as const

function UserTable({ users, showUsage }: { users: AdminUserSummary[]; showUsage: boolean }) {
  return (
    <div className="admin-table-wrap admin-user-list">
      <table className="admin-table" aria-label="用户列表">
        <thead>
          <tr>
            <th>用户</th>
            <th>角色</th>
            <th>API / 套餐账号</th>
            {showUsage && (
              <>
                <th>今日请求</th>
                <th>今日 Token</th>
                <th>缓存命中率</th>
                <th>最近调用</th>
              </>
            )}
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          {users.map((user) => (
            <tr key={user.id}>
              <td className="admin-user-identity">
                <b>{user.email}</b>
                <small title={user.id}>ID · {user.id.slice(0, 8)}</small>
              </td>
              <td>
                <span className="badge">{adminRoleLabels[user.role]}</span>
              </td>
              <td data-label="API / 套餐账号">
                {user.accountCount} / {user.profileCount}
              </td>
              {showUsage && (
                <>
                  <td data-label="今日请求">
                    {user.todayRequests === undefined ? '—' : number.format(user.todayRequests)}
                  </td>
                  <td data-label="今日 Token">
                    {user.todayTokens === undefined ? '—' : number.format(user.todayTokens)}
                  </td>
                  <td data-label="缓存命中率">{share(user.cached ?? 0, user.cacheInput ?? 0)}</td>
                  <td data-label="最近调用">{adminTime(user.lastCall ?? null)}</td>
                </>
              )}
              <td>
                <Link className="text-link" to={'/admin/users/' + user.id}>
                  查看详情 <ChevronRight aria-hidden="true" />
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function AdminUsers() {
  const {
    workspace: { user },
  } = useWorkspace()
  const showUsage = canAdmin(user, 'usage')
  const visibleFilters = filters.filter(({ field }) => field !== 'activity' || showUsage)
  const [params, setParams] = useSearchParams()
  // 搜索内容可能是完整邮箱，只在当前页面和 POST 请求体内使用。
  const [draft, setDraft] = useState('')
  const [query, setQuery] = useState('')
  const selected = Object.fromEntries(
    visibleFilters.map(({ field, options }) => [
      field,
      options.find((item) => item.value === params.get(field))?.value ?? 'all',
    ]),
  )
  const requested = Number(params.get('page'))
  const page =
    Number.isInteger(requested) && requested > 0 && requested <= 1_000_000 ? requested : 1
  const { data, loading, error, reload } = useAdminQuery(
    'users',
    { ...selected, page, query },
    adminUsers,
  )
  function filter(values: Record<string, string>, next = 1) {
    const options = new URLSearchParams()
    for (const [key, value] of Object.entries(values)) {
      if (value !== 'all') options.set(key, value)
    }
    if (next > 1) options.set('page', String(next))
    setParams(options)
  }
  function reset() {
    setDraft('')
    setQuery('')
    filter({})
  }
  return (
    <div className="admin-stack">
      <PageTitle title="用户管理">
        <AdminRefresh loading={loading} reload={reload} />
      </PageTitle>
      <form
        className="admin-filters admin-users-search"
        onSubmit={(event) => {
          event.preventDefault()
          setQuery(draft.trim())
          filter(selected)
        }}
      >
        <input
          type="search"
          maxLength={254}
          autoComplete="off"
          aria-label="搜索用户"
          placeholder="完整邮箱或用户 ID"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
        <button className="btn primary" type="submit">
          <Search size={15} aria-hidden="true" /> 搜索
        </button>
        {visibleFilters.map(({ field, label, options }) => (
          <Select
            key={field}
            label={label}
            options={options}
            value={selected[field]}
            onChange={(value) => filter({ ...selected, [field]: value })}
          />
        ))}
        <button className="btn bare" type="button" onClick={reset}>
          重置
        </button>
      </form>
      <AdminState loading={loading} error={error} reload={reload} />
      {data &&
        (data.items.length ? (
          <section>
            <UserTable users={data.items} showUsage={showUsage} />
            <AdminPager
              page={data.page}
              pageSize={data.pageSize}
              total={data.total}
              onChange={(next) => filter(selected, next)}
            />
          </section>
        ) : (
          <Empty
            icon={Users}
            title="未找到用户"
            action={
              <button className="btn" onClick={reset}>
                查看全部用户
              </button>
            }
          >
            请检查完整邮箱、用户 ID 或筛选条件。
          </Empty>
        ))}
    </div>
  )
}

function UserProfile({ user }: { user: AdminUser }) {
  return (
    <section className="stack">
      <div className="between">
        <h2>基本信息</h2>
        <span className="badge">{adminRoleLabels[user.role]}</span>
      </div>
      <div className="identity admin-user-profile">
        <span className="symbol">
          <UserRound aria-hidden="true" />
        </span>
        <div>
          <b>{user.email}</b>
          <small>
            用户 ID · <code>{user.id}</code>
          </small>
        </div>
      </div>
      <dl className="admin-user-facts">
        <div>
          <dt>注册时间</dt>
          <dd>{adminTime(user.joined)}</dd>
        </div>
        <div>
          <dt>最近登录</dt>
          <dd>{adminTime(user.lastLogin)}</dd>
        </div>
        {user.lastCall !== undefined && (
          <div>
            <dt>最近调用</dt>
            <dd>{adminTime(user.lastCall)}</dd>
          </div>
        )}
        <div>
          <dt>注册来源</dt>
          <dd>
            {sourceNames[user.source]}
            {user.inviterId && (
              <Link to={'/admin/users/' + user.inviterId} className="text-link">
                邀请人 · {user.inviterId.slice(0, 8)}
              </Link>
            )}
          </dd>
        </div>
        <div>
          <dt>两步验证</dt>
          <dd>{user.totp ? '已开启' : '未开启'}</dd>
        </div>
        <div>
          <dt>有效登录会话</dt>
          <dd>{user.sessions}</dd>
        </div>
        {user.invited !== undefined && (
          <div>
            <dt>已邀请用户</dt>
            <dd>
              {user.invited} 人 · 已激活 {user.activated} 人
            </dd>
          </div>
        )}
      </dl>
    </section>
  )
}

function UserResources({ user }: { user: AdminUser }) {
  const { accounts, accountCount, profiles, profileCount, management, lines } = user
  const resources = [
    {
      icon: Users,
      name: 'API Key 账号',
      total: accountCount,
      detail: `正常 ${accounts.normal} · 已暂停 ${accounts.paused} · 其他 ${accountCount - accounts.normal - accounts.paused}`,
    },
    {
      icon: UserRound,
      name: 'ChatGPT 套餐账号',
      total: profileCount,
      detail: `已入池 ${profiles.pooled} · 其中已暂停 ${profiles.paused}`,
    },
    {
      icon: Gauge,
      name: '已绑定 Codex 额度管理',
      total: management.linked,
      detail: `同步异常 ${management.failed} · 最近成功同步 ${adminTime(management.lastSync)}`,
    },
    {
      icon: Network,
      name: 'ISP 线路',
      total: lines.total,
      detail: `检测正常 ${lines.healthy} · 异常 ${lines.total - lines.healthy}`,
    },
    ...[
      { icon: Waypoints, name: '渠道', data: user.channels },
      { icon: KeyRound, name: '工作空间密钥', data: user.keys },
    ].map(({ icon, name, data }) => ({
      icon,
      name,
      total: data.api + data.plan,
      detail: `API 启用 ${data.activeApi} / ${data.api} · 套餐启用 ${data.activePlan} / ${data.plan}`,
    })),
  ]
  return (
    <section>
      <div className="sub">
        <h2>账号资源</h2>
        <small>仅显示已记录的状态，不触发质检或线路检测。</small>
      </div>
      <div className="list admin-user-resources">
        {resources.map(({ icon: Icon, name, total, detail }) => (
          <div className="record" key={name}>
            <div className="identity">
              <Icon size={17} aria-hidden="true" />
              <b>{name}</b>
            </div>
            <small>{detail}</small>
            <span className="badge count">{total}</span>
          </div>
        ))}
      </div>
    </section>
  )
}

export function AdminUserDetail() {
  const { userId } = useParams()
  const {
    workspace: { user },
  } = useWorkspace()
  const showUsage = canAdmin(user, 'usage')
  const showRequests = canAdmin(user, 'requests')
  const { data, loading, error, reload } = useAdminQuery('user', { userId }, adminUser)
  return (
    <div className="admin-stack">
      <PageTitle title="用户详情">
        <Link className="btn" to="/admin/users">
          <ArrowLeft size={15} aria-hidden="true" /> 返回列表
        </Link>
        {userId && !error && user.role === 'owner' && (
          <AdminRoleButton key={userId} userId={userId} onChange={reload} />
        )}
        {data && canAdmin(user, 'quotas') && (
          <AdminQuotaButton key={'quota-' + data.id} userId={data.id} />
        )}
        <AdminRefresh loading={loading} reload={reload} />
      </PageTitle>
      <AdminState loading={loading} error={error} reload={reload} />
      {data && (
        <>
          <UserProfile user={data} />
          {(showUsage || showRequests) && (
            <section className="admin-user-usage stack">
              <div className="between">
                <h2>{showUsage ? '今日用量' : '今日请求'}</h2>
                <div className="row wrap">
                  {showUsage && (
                    <Link className="btn small" to={'/admin/usage?range=today&userId=' + data.id}>
                      <ChartColumn aria-hidden="true" /> 查看用量
                    </Link>
                  )}
                  {showRequests && (
                    <Link
                      className="btn small"
                      to={'/admin/requests?range=today&userId=' + data.id}
                    >
                      <ListFilter aria-hidden="true" /> 请求记录
                    </Link>
                  )}
                </div>
              </div>
              {showUsage && data.todayRequests !== undefined && data.todayTokens !== undefined && (
                <div className="metrics">
                  <div>
                    请求次数<strong>{number.format(data.todayRequests)}</strong>
                  </div>
                  <div>
                    总 Token<strong>{number.format(data.todayTokens)}</strong>
                  </div>
                  <div>
                    缓存 Token
                    <strong>
                      {data.cacheInput && data.cached !== undefined
                        ? number.format(data.cached)
                        : '—'}
                    </strong>
                  </div>
                  <div>
                    缓存命中率<strong>{share(data.cached ?? 0, data.cacheInput ?? 0)}</strong>
                  </div>
                </div>
              )}
            </section>
          )}
          <UserResources user={data} />
          {canAdmin(user, 'notes') && <AdminNote key={data.id} user={data} />}
        </>
      )}
    </div>
  )
}
