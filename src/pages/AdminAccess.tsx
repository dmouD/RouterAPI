import { useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { CircleCheck, FileClock, Ticket, UserPlus } from 'lucide-react'
import {
  AdminPager,
  AdminTable,
  AdminRefresh,
  AdminState,
  adminTime,
  useAdminQuery,
} from '../components/AdminUI'
import { IssueCdk } from '../components/IssueCdk'
import { useWorkspace } from '../components/Workspace'
import { Empty, PageTitle, Select } from '../components/ui'
import {
  adminActions,
  adminAuditSchema,
  adminInvitationsSchema,
  canAdmin,
  invitationViews,
  type AdminAction,
  type InvitationView,
} from '../lib/workspace'

const sources = {
  invited: { title: '邀请注册', icon: UserPlus },
  unused: { title: '待使用 CDK', icon: Ticket },
  used: { title: '已使用 CDK', icon: CircleCheck },
}

function MemberLink({ member }: { member: { id: string; email: string } }) {
  const {
    workspace: { user },
  } = useWorkspace()
  const identity = (
    <>
      <b>{member.email}</b>
      <small>{member.id.slice(0, 8)}</small>
    </>
  )
  if (!canAdmin(user, 'users')) return <span className="admin-person-link">{identity}</span>
  return (
    <Link to={'/admin/users/' + member.id} className="admin-person-link">
      {identity}
    </Link>
  )
}

export function AdminInvitations() {
  const {
    workspace: { user },
  } = useWorkspace()
  const [params, setParams] = useSearchParams()
  const view = invitationViews.find((v) => v === params.get('view')) ?? 'invited'
  const number = Number(params.get('page'))
  const page = Number.isInteger(number) && number > 0 && number <= 1_000_000 ? number : 1
  const go = (view: InvitationView, page = 1) => setParams({ view, page: String(page) })
  const query = useAdminQuery('invitations', { view, page }, adminInvitationsSchema)
  const { data } = query
  const invited = view === 'invited'
  function issued() {
    if (view === 'unused' && page === 1) query.reload()
    else go('unused')
  }
  return (
    <>
      <PageTitle title="邀请与 CDK">
        <AdminRefresh {...query} />
        {canAdmin(user, 'cdk') && <IssueCdk onIssued={issued} />}
      </PageTitle>
      <div className="admin-sources" role="group" aria-label="注册来源与激活码状态">
        {invitationViews.map((v) => {
          const { title, icon: Icon } = sources[v]
          return (
            <button type="button" key={v} aria-pressed={view === v} onClick={() => go(v)}>
              <Icon size={17} />
              <span>{title}</span>
              <strong>{data?.counts[v].toLocaleString() ?? '—'}</strong>
            </button>
          )
        })}
      </div>
      <section className="stack">
        <div className="stack-sm">
          <h2>{invited ? '邀请关系' : '签发记录'}</h2>
          <p>
            {invited
              ? '通过邀请链接注册的成员首次成功添加 API Key 账号后，计为已激活。'
              : '每个 CDK 仅供一人注册，激活码原文只在签发时显示一次。'}
          </p>
        </div>
        <AdminState {...query} />
        {data && (
          <>
            {data.items.length ? (
              <AdminTable
                layout="record"
                label={sources[view].title}
                rows={data.items}
                rowKey={({ member, created }, i) => member?.id ?? created + '-' + i}
                columns={[
                  [invited ? '邀请人' : '签发人', ({ source }) => <MemberLink member={source} />],
                  !invited && ['签发时间', ({ created }) => adminTime(created)],
                  view !== 'unused' && [
                    invited ? '受邀用户' : '注册用户',
                    ({ member }) => member && <MemberLink member={member} />,
                  ],
                  view !== 'unused' && [
                    '注册时间',
                    ({ member }) => adminTime(member?.joined ?? null),
                  ],
                  [
                    invited ? '激活状态' : 'CDK 状态',
                    ({ member }) => {
                      const active = invited ? member?.activated : !!member
                      const label = invited
                        ? active
                          ? '已激活'
                          : '未激活'
                        : active
                          ? '已使用'
                          : '待使用'
                      return <span className={active ? 'badge green' : 'badge'}>{label}</span>
                    },
                  ],
                ]}
              />
            ) : (
              <Empty
                icon={sources[view].icon}
                title={invited ? '暂无邀请记录' : '没有符合条件的激活码'}
              />
            )}
            <AdminPager {...data} onChange={(next) => go(view, next)} />
          </>
        )}
      </section>
    </>
  )
}

const labels: Record<AdminAction, string> = {
  overview: '查看数据概览',
  users: '查询用户列表',
  user: '查看用户详情',
  usage: '查看用量',
  requests: '查询请求日志',
  diagnostics: '查询请求诊断',
  diagnostic: '查看诊断详情',
  'alert-rule': '调整告警规则',
  'alert-action': '处理异常告警',
  'alert-email': '修改告警邮件订阅',
  invitations: '查询邀请与 CDK',
  note: '保存用户备注',
  'remove-note': '清除用户备注',
  cdk: '签发一次性 CDK',
  smtp: '发送 SMTP 测试邮件',
  administrators: '查询管理员列表',
  administrator: '查看管理权限',
  'grant-admin': '授予管理员权限',
  'edit-admin': '编辑管理员权限',
  'revoke-admin': '撤销管理员权限',
  quotas: '查询资源配额列表',
  quota: '查看用户资源配额',
  'update-quota': '调整资源配额',
  'reset-quota': '恢复默认配额',
  upstreams: '查看上游服务',
  'save-upstream': '保存上游配置',
  'delete-upstream': '删除上游',
  'check-upstream': '检测上游连接',
  models: '查看模型配置',
  'save-model': '保存模型配置',
  'delete-model': '删除模型配置',
}
const actionOptions = [
  { value: '', label: '全部操作' },
  ...adminActions.map((action) => ({ value: action, label: labels[action] })),
]

export function AdminAudit() {
  const [page, setPage] = useState(1)
  const [action, setAction] = useState<AdminAction>()
  const query = useAdminQuery('audit', { page, action }, adminAuditSchema)
  const { data } = query
  return (
    <>
      <PageTitle title="操作审计">
        <AdminRefresh {...query} />
      </PageTitle>
      <div className="between admin-audit-filter">
        <p>记录管理操作。展开详情可查看权限、配额、上游和模型的变更。</p>
        <Select
          aria-label="操作类型"
          value={action ?? ''}
          options={actionOptions}
          onChange={(value) => {
            setAction(adminActions.find((item) => item === value))
            setPage(1)
          }}
        />
      </div>
      <AdminState {...query} />
      {data && (
        <>
          {data.items.length ? (
            <AdminTable
              layout="record"
              label="审计记录"
              rows={data.items}
              rowKey={({ id }) => String(id)}
              columns={[
                ['时间', ({ time }) => adminTime(time)],
                ['管理员', ({ actor }) => <MemberLink member={actor} />],
                [
                  '操作',
                  ({ action, details }) =>
                    details ? (
                      <details className="admin-audit-details">
                        <summary>{labels[action]}</summary>
                        <p>{details}</p>
                      </details>
                    ) : (
                      labels[action]
                    ),
                ],
                ['关联用户', ({ target }) => (target ? <MemberLink member={target} /> : '—')],
              ]}
            />
          ) : (
            <Empty icon={FileClock} title="暂无匹配的操作记录" />
          )}
          <AdminPager {...data} onChange={setPage} />
        </>
      )}
    </>
  )
}
