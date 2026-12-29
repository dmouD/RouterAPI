import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router'
import { ShieldCheck, UserPlus } from 'lucide-react'
import {
  AdminPager,
  AdminRefresh,
  AdminState,
  AdminTable,
  adminTime,
  useAdminQuery,
} from '../components/AdminUI'
import { Empty, LoadError, Modal, PageTitle, Select } from '../components/ui'
import { useWorkspace } from '../components/Workspace'
import { ApiError, message, post } from '../lib/api'
import {
  administratorSchema,
  administratorsSchema,
  adminPermissionLabels,
  adminPermissions,
  adminPresetName,
  adminPresets,
  adminRoleLabels,
  normalizeAdminPermissions,
  type Administrator,
  type AdminPermission,
} from '../lib/workspace'
import '../styles/administrators.css'

const durations = [
  { value: 'day', label: '24 小时', days: 1 },
  { value: 'week', label: '7 天', days: 7 },
  { value: 'month', label: '30 天', days: 30 },
  { value: 'date', label: '指定日期和时间' },
  { value: 'permanent', label: '永久有效' },
]
const presets = Object.entries(adminPresets)

function PermissionChoices({
  permissions,
  change,
  disabled,
}: {
  permissions: AdminPermission[]
  change: (next: AdminPermission[]) => void
  disabled: boolean
}) {
  function toggle(permission: AdminPermission, checked: boolean) {
    // 取消查看权限时一并取消依赖它的编辑权限。
    const next = checked
      ? [...permissions, permission]
      : permissions.filter(
          (item) =>
            item !== permission &&
            !(permission === 'users' && item === 'notes') &&
            !(permission === 'invitations' && item === 'cdk'),
        )
    change(normalizeAdminPermissions(next))
  }
  return (
    <div className="stack-sm">
      <div className="administrator-permissions" role="group" aria-label="管理权限明细">
        {adminPermissions.map((permission) => (
          <label key={permission}>
            <input
              type="checkbox"
              disabled={disabled}
              checked={permissions.includes(permission)}
              onChange={(event) => toggle(permission, event.target.checked)}
            />
            {adminPermissionLabels[permission]}
          </label>
        ))}
      </div>
      <small aria-live="polite">
        {permissions.length ? '已选 ' + permissions.length + ' 项。' : '请至少选择一项权限。'}
        管理备注需要查看用户，签发 CDK 需要查看邀请记录。
        {(permissions.includes('upstreams') || permissions.includes('models')) &&
          '上游或模型配置影响全站，停用会中断相关调用。请只授予可信成员。'}
      </small>
    </div>
  )
}

type RoleDialogProps = {
  userId: string
  revoke?: boolean
  close: () => void
  onChange: () => void
}

function RoleDialog({ userId, revoke = false, close, onChange }: RoleDialogProps) {
  const query = useAdminQuery('administrator', { userId }, administratorSchema)
  const { data } = query
  const [removing, setRemoving] = useState(revoke)
  if (!data || data.role === 'owner' || (removing && data.role !== 'admin')) {
    return (
      <Modal title="管理权限" onClose={close}>
        <AdminState {...query} />
        {data && (
          <>
            <p>
              {data.role === 'owner'
                ? '超级管理员的权限受保护。'
                : '该用户已没有生效的管理员权限。'}
            </p>
            <div className="dialog-actions">
              <button type="button" className="btn" data-focus onClick={onChange}>
                返回并刷新
              </button>
            </div>
          </>
        )}
      </Modal>
    )
  }
  return (
    <RoleEditor
      key={removing ? 'revoke' : 'edit'}
      target={data}
      removing={removing}
      remove={() => setRemoving(true)}
      retry={query.reload}
      close={close}
      onChange={onChange}
    />
  )
}

function RoleEditor({
  target,
  removing,
  remove,
  retry,
  close,
  onChange,
}: {
  target: Administrator
  removing: boolean
  remove: () => void
  retry: () => void
  close: () => void
  onChange: () => void
}) {
  const { workspace, refresh, notify } = useWorkspace()
  const editing = target.role === 'admin'
  const [permissions, setPermissions] = useState<AdminPermission[]>(
    editing ? target.permissions : [...adminPresets['只读管理员']],
  )
  const [duration, setDuration] = useState(
    editing ? (target.expires ? 'keep' : 'permanent') : 'week',
  )
  const [date, setDate] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState(false)
  const title = removing ? '撤销管理员权限' : editing ? '编辑管理员权限' : '授予管理员权限'
  const unchanged =
    editing &&
    (duration === 'keep' || (duration === 'permanent' && !target.expires)) &&
    permissions.length === target.permissions.length &&
    permissions.every((permission) => target.permissions.includes(permission))

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || conflict) return
    const form = new FormData(event.currentTarget)
    // 二次验证信息只读取一次，即使校验失败也不留在表单中。
    for (const field of event.currentTarget.querySelectorAll<HTMLInputElement>('input[name]')) {
      field.value = ''
    }
    const days = durations.find(({ value }) => value === duration)?.days
    const expires = days
      ? Date.now() + days * 86_400_000
      : duration === 'keep'
        ? target.expires
        : duration === 'date'
          ? new Date(date).getTime()
          : null
    if (editing && target.expires && target.expires <= Date.now()) {
      setError('原授权已到期，请重新读取后再操作。')
      setConflict(true)
      return
    }
    if (
      !removing &&
      expires !== null &&
      (!Number.isFinite(expires) || expires <= Date.now() || expires > 253402300799999)
    ) {
      setError('请选择将来的日期和时间，最晚到 9999 年。')
      return
    }
    const proof = {
      userId: target.id,
      version: target.version,
      reason: reason.trim(),
      password: form.get('password'),
      otp: form.get('otp') ?? '',
    }
    setError('')
    setBusy(true)
    try {
      await post(
        removing ? 'admin/revoke-administrator' : 'admin/save-administrator',
        removing ? proof : { ...proof, permissions, expires },
        administratorSchema,
      )
      notify(removing ? '已撤销管理员权限' : editing ? '已更新管理员权限' : '已授予管理员权限')
      onChange()
    } catch (e) {
      setError(message(e))
      if (e instanceof ApiError) {
        if (e.status === 409) setConflict(true)
        if (e.status === 401 || e.status === 403) void refresh()
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title={title}
      className="administrator-dialog"
      onClose={() => {
        if (!busy) close()
      }}
    >
      <form className="stack" autoComplete="off" onSubmit={save}>
        <div className="administrator-fields stack">
          <div className="between">
            <div>
              <b>{target.email}</b>
              <small>
                用户 ID · <code>{target.id}</code>
              </small>
            </div>
            <span className="badge">{adminRoleLabels[target.role]}</span>
          </div>
          {removing ? (
            <p className="warning">
              该用户将立即失去以下管理权限，所有设备都需要重新登录。个人资源和用量记录会保留。
              <br />
              {target.permissions.map((permission) => adminPermissionLabels[permission]).join('、')}
            </p>
          ) : (
            <>
              <div className="administrator-options">
                <div className="field">
                  权限预设
                  <Select
                    data-focus
                    disabled={busy}
                    label="权限预设"
                    options={[...presets.map(([name]) => name), '自定义']}
                    value={adminPresetName(permissions)}
                    onChange={(name) =>
                      setPermissions([...(presets.find(([key]) => key === name)?.[1] ?? [])])
                    }
                  />
                </div>
                <div className="field">
                  授权有效期
                  <Select
                    label="授权有效期"
                    disabled={busy}
                    options={
                      editing && target.expires
                        ? [{ value: 'keep', label: '保留原期限' }, ...durations]
                        : durations
                    }
                    value={duration}
                    onChange={setDuration}
                  />
                </div>
              </div>
              {duration === 'date' && (
                <label className="field">
                  到期时间（本地时间）
                  <input
                    type="datetime-local"
                    max="9999-12-31T23:59"
                    value={date}
                    onChange={(event) => setDate(event.target.value)}
                    required
                    disabled={busy}
                  />
                </label>
              )}
              {duration === 'keep' && <small>到期于 {adminTime(target.expires)}</small>}
              {!editing && target.expires !== null && (
                <div className="stack-sm">
                  <small>
                    上次授权于 {adminTime(target.expires)} 到期，权限包括
                    {target.permissions
                      .map((permission) => adminPermissionLabels[permission])
                      .join('、')}
                    。
                  </small>
                  <button
                    type="button"
                    className="text-link"
                    disabled={busy}
                    onClick={() => setPermissions(target.permissions)}
                  >
                    选用上次的权限
                  </button>
                </div>
              )}
              <PermissionChoices
                permissions={permissions}
                change={setPermissions}
                disabled={busy}
              />
              <small>
                保存后，该用户的所有设备都需要重新登录。临时授权到期后自动恢复为普通用户。
              </small>
            </>
          )}
          <label className="field">
            操作原因
            <input
              required
              maxLength={200}
              disabled={busy}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="将写入审计，请勿输入敏感信息"
            />
          </label>
          <div className={workspace.user.totp ? 'grid-2' : undefined}>
            <label className="field">
              你的登录密码
              <input type="password" name="password" disabled={busy} required maxLength={256} />
            </label>
            {workspace.user.totp && (
              <label className="field">
                两步验证码
                <input
                  name="otp"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  disabled={busy}
                  required
                />
              </label>
            )}
          </div>
        </div>
        {conflict ? (
          <LoadError issue={error} retry={retry} />
        ) : (
          error && (
            <p role="alert" className="warning">
              {error}
            </p>
          )
        )}
        <div className="dialog-actions">
          {editing && !removing && (
            <button type="button" className="btn bare danger" onClick={remove} disabled={busy}>
              撤销权限
            </button>
          )}
          <button
            type="button"
            className="btn"
            disabled={busy}
            data-focus={removing || undefined}
            onClick={close}
          >
            取消
          </button>
          <button
            type="submit"
            className={removing ? 'btn danger' : 'btn primary'}
            disabled={
              busy ||
              conflict ||
              !reason.trim() ||
              (!removing && (!permissions.length || unchanged))
            }
          >
            {busy ? '提交中…' : removing ? '确认撤销' : editing ? '保存修改' : '确认授权'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export function AdminRoleButton({ userId, onChange }: { userId: string; onChange: () => void }) {
  const {
    workspace: { user },
  } = useWorkspace()
  const [open, setOpen] = useState(false)
  if (user.role !== 'owner' || user.id === userId) return null
  return (
    <>
      <button type="button" className="btn small" onClick={() => setOpen(true)}>
        <ShieldCheck size={15} aria-hidden="true" /> 管理权限
      </button>
      {open && (
        <RoleDialog
          key={userId}
          userId={userId}
          close={() => setOpen(false)}
          onChange={() => {
            setOpen(false)
            onChange()
          }}
        />
      )}
    </>
  )
}

export function Administrators() {
  const [params, setParams] = useSearchParams()
  const requested = Number(params.get('page'))
  const page =
    Number.isInteger(requested) && requested > 0 && requested <= 1_000_000 ? requested : 1
  const query = useAdminQuery('administrators', { page }, administratorsSchema)
  const { data, reload } = query
  const [dialog, setDialog] = useState<{ userId: string; revoke?: boolean }>()
  const grant = useRef<HTMLAnchorElement>(null)
  const selected = useRef('')

  useLayoutEffect(() => {
    if (!query.loading && selected.current) {
      const action = document.getElementById('administrator-' + selected.current)
      const next = action ?? grant.current
      next?.focus({ preventScroll: true })
      selected.current = ''
    }
  }, [query.loading])

  // 授权到期时重新向服务端确认角色，不打断正在进行的编辑。
  useEffect(() => {
    if (dialog || !data) return
    const now = Date.now()
    const expiry = Math.min(
      ...data.items.flatMap(({ role, expires }) =>
        role === 'admin' && expires !== null && expires > now ? [expires] : [],
      ),
    )
    if (!Number.isFinite(expiry)) return
    const timer = window.setTimeout(reload, Math.min(expiry - now + 1, 2_147_483_647))
    return () => window.clearTimeout(timer)
  }, [data, dialog, reload])

  return (
    <div className="admin-stack">
      <PageTitle title="管理员管理">
        <AdminRefresh {...query} />
        <Link ref={grant} to="/admin/users?role=user" className="btn primary">
          <UserPlus size={15} aria-hidden="true" /> 选择用户授权
        </Link>
      </PageTitle>
      <p>在用户详情中选择「管理权限」即可授权。只有超级管理员可以分配和撤销权限。</p>
      <AdminState {...query} />
      {data && (
        <>
          {data.items.length ? (
            <AdminTable
              layout="record"
              label="管理员列表"
              rows={data.items}
              rowKey={({ id }) => id}
              columns={[
                [
                  '用户',
                  ({ email, id }) => (
                    <Link className="admin-person-link" to={'/admin/users/' + id}>
                      <b>{email}</b>
                      <small title={id}>ID · {id.slice(0, 8)}</small>
                    </Link>
                  ),
                ],
                [
                  '管理权限',
                  ({ role, permissions }) => (
                    <span className={role === 'admin' ? 'badge green' : 'badge'}>
                      {role === 'owner'
                        ? adminRoleLabels.owner
                        : role === 'admin'
                          ? adminPresetName(permissions)
                          : '已到期'}
                    </span>
                  ),
                ],
                [
                  '最近授权',
                  ({ updated, grantedBy, role }) => (
                    <div className="administrator-updated">
                      {role === 'owner' ? '实例初始化' : adminTime(updated)}
                      <small>{grantedBy}</small>
                    </div>
                  ),
                ],
                ['有效期', ({ expires }) => (expires === null ? '永久有效' : adminTime(expires))],
                [
                  '操作',
                  ({ id, role }) =>
                    role === 'owner' ? (
                      <small>受保护</small>
                    ) : (
                      <div className="row wrap">
                        <button
                          type="button"
                          className="btn small"
                          id={'administrator-' + id}
                          onClick={() => setDialog({ userId: id })}
                        >
                          {role === 'admin' ? '编辑' : '重新授权'}
                        </button>
                        {role === 'admin' && (
                          <button
                            type="button"
                            className="btn small danger"
                            onClick={() => setDialog({ userId: id, revoke: true })}
                          >
                            撤销
                          </button>
                        )}
                      </div>
                    ),
                ],
              ]}
            />
          ) : (
            <Empty icon={ShieldCheck} title="暂无管理员记录" />
          )}
          <AdminPager {...data} onChange={(next) => setParams({ page: String(next) })} />
        </>
      )}
      {dialog && (
        <RoleDialog
          {...dialog}
          close={() => setDialog(undefined)}
          onChange={() => {
            selected.current = dialog.userId
            setDialog(undefined)
            reload()
          }}
        />
      )}
    </div>
  )
}
