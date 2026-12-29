import { useLayoutEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { Gauge, RotateCcw, Search, Users } from 'lucide-react'
import {
  AdminPager,
  AdminRefresh,
  AdminState,
  AdminTable,
  useAdminQuery,
} from '../components/AdminUI'
import { ResourceMeter } from '../components/ResourceMeter'
import { useWorkspace } from '../components/Workspace'
import { Empty, Modal, PageTitle } from '../components/ui'
import { ApiError, message, post } from '../lib/api'
import { quotaDraft, readQuotaDraft, sameOverrides } from '../lib/quota-form'
import {
  adminRoleLabels,
  canAdmin,
  defaultResourceOverrides,
  quotaFilters,
  resolveResourceLimits,
  resourceKinds,
  resourceLabels,
  resourceQuotaSchema,
  resourceQuotasSchema,
  type ResourceQuota,
} from '../lib/workspace'
import '../styles/admin-quotas.css'

const filters = {
  all: '全部用户',
  custom: '自定义配额',
  near: '即将用满',
  full: '已达上限',
  over: '超出上限',
}
const defaults = resolveResourceLimits(defaultResourceOverrides, 0)

function QuotaEditor({
  data,
  close,
  onSaved,
  reload,
  busy,
  setBusy,
}: {
  data: ResourceQuota
  close: () => void
  onSaved: () => void
  reload: () => void
  busy: boolean
  setBusy: (value: boolean) => void
}) {
  const { workspace, notify, refresh } = useWorkspace()
  const [draft, setDraft] = useState(() => quotaDraft(data.overrides))
  const [step, setStep] = useState<'edit' | 'update' | 'reset'>('edit')
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [stale, setStale] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  const reasonField = useRef<HTMLTextAreaElement>(null)
  const editing = step === 'edit'
  const reset = step === 'reset'
  const { limits, issue, kind } = readQuotaDraft(draft)
  const proposed = reset ? defaultResourceOverrides : limits
  const preview = proposed && resolveResourceLimits(proposed, data.limits.reward)
  const unchanged = !proposed || sameOverrides(proposed, data.overrides)
  useLayoutEffect(() => {
    if (editing) field.current?.focus({ preventScroll: true })
    else reasonField.current?.focus({ preventScroll: true })
  }, [editing])

  async function save() {
    if (busy || !reason.trim() || !proposed || unchanged || stale || !data.editable) return
    setBusy(true)
    setError('')
    const common = { userId: data.id, revision: data.revision, reason: reason.trim() }
    try {
      await post(
        reset ? 'admin/reset-quota' : 'admin/update-quota',
        reset ? common : { ...common, overrides: proposed },
        resourceQuotaSchema,
      )
      onSaved()
      notify(reset ? '已恢复默认资源配额' : '已更新资源配额')
      if (data.id === workspace.user.id) void refresh(true)
    } catch (e) {
      setError(message(e))
      if (e instanceof ApiError) {
        setStale(e.status === 409)
        if (e.status === 401 || e.status === 403) void refresh()
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault()
        if (editing) {
          if (data.editable && limits && !unchanged)
            setStep(sameOverrides(limits, defaultResourceOverrides) ? 'reset' : 'update')
        } else void save()
      }}
    >
      <div className="between quota-identity">
        <div>
          <b>{data.email}</b>
          <small title={data.id}>
            {adminRoleLabels[data.role]} · ID {data.id.slice(0, 8)}
          </small>
        </div>
        <span className="badge">{data.custom ? '自定义配额' : '默认配额'}</span>
      </div>
      {editing ? (
        <>
          {data.editable ? (
            <small>
              留空沿用默认值。渠道包含 2 个内置渠道，上限可设为 2 至 64。其他资源可设为 0 至
              1,000,000。
            </small>
          ) : (
            <div className="note">仅超级管理员可以调整管理员的资源配额。</div>
          )}
          <div className="quota-fields">
            {resourceKinds.map((key) => (
              <div className="quota-field" key={key}>
                <div>
                  <b>{resourceLabels[key]}</b>
                  <small>
                    已用 {data.used[key]} / {data.limits[key] ?? '不限'}
                  </small>
                </div>
                {data.editable && (
                  <>
                    <input
                      ref={key === 'accounts' ? field : undefined}
                      aria-label={resourceLabels[key] + '配额'}
                      aria-invalid={kind === key}
                      autoComplete="off"
                      inputMode="numeric"
                      placeholder={'默认 ' + (defaults[key] ?? '不限')}
                      value={draft[key]}
                      onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
                    />
                    <small>
                      生效上限 <b>{preview ? (preview[key] ?? '不限') : '—'}</b>
                    </small>
                  </>
                )}
              </div>
            ))}
          </div>
          <label className="checkline">
            <input
              type="checkbox"
              checked={!draft.accounts.trim() || draft.stackRewards}
              disabled={!data.editable || !draft.accounts.trim()}
              onChange={(event) => setDraft({ ...draft, stackRewards: event.target.checked })}
            />
            <span>
              API Key 账号叠加邀请奖励（当前 +{data.limits.reward}）
              {data.editable && (
                <small>
                  勾选时，即使基础名额为 0，邀请奖励也会生效。填写账号配额并取消勾选可固定最终上限。
                </small>
              )}
            </span>
          </label>
          {issue && (
            <p className="warning" role="alert">
              {issue}
            </p>
          )}
          <div className="dialog-actions">
            {data.editable && data.custom && (
              <button
                type="button"
                className="btn bare quota-reset"
                onClick={() => setStep('reset')}
              >
                <RotateCcw size={15} /> 恢复默认
              </button>
            )}
            <button type="button" className="btn" onClick={close}>
              {data.editable ? '取消' : '知道了'}
            </button>
            {data.editable && (
              <button type="submit" className="btn primary" disabled={unchanged}>
                核对变更
              </button>
            )}
          </div>
        </>
      ) : (
        preview && (
          <>
            <div className="stack-sm">
              <h3>{reset ? '恢复全部默认配额' : '确认资源配额变更'}</h3>
              {resourceKinds.map((key) => {
                const limit = preview[key]
                return (
                  <div key={key} className="between quota-change">
                    <span>{resourceLabels[key]}</span>
                    <b>
                      {data.limits[key] ?? '不限'} → {limit ?? '不限'}
                    </b>
                    {limit !== null && data.used[key] >= limit && (
                      <small>已使用 {data.used[key]}，调整后无法新增</small>
                    )}
                  </div>
                )
              })}
              <small>
                API Key 账号{preview.stackRewards ? '叠加邀请奖励' : '采用固定上限，不叠加邀请奖励'}
                。
              </small>
            </div>
            <p className="note">
              保存后立即生效。达到或超出上限时会限制新增，已保存的资源会保留，仍可编辑及重新授权。
            </p>
            <label className="field">
              调整原因
              <textarea
                ref={reasonField}
                aria-label="调整原因"
                rows={2}
                maxLength={200}
                autoComplete="off"
                placeholder="将写入操作审计，请勿填写密钥等敏感信息"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                disabled={busy}
                required
              />
            </label>
            {error && (
              <div role="alert" className="warning between">
                {error}
                {stale && (
                  <button className="text-link" type="button" onClick={reload}>
                    重新读取
                  </button>
                )}
              </div>
            )}
            <div className="dialog-actions">
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => {
                  if (stale) return close()
                  setError('')
                  setStep('edit')
                }}
              >
                {stale ? '取消' : '返回修改'}
              </button>
              <button
                type="submit"
                className="btn primary"
                disabled={busy || stale || !reason.trim()}
              >
                {busy ? '正在保存…' : reset ? '确认恢复默认' : '确认保存'}
              </button>
            </div>
          </>
        )
      )}
    </form>
  )
}

function QuotaDialog({
  userId,
  close,
  onSaved,
}: {
  userId: string
  close: () => void
  onSaved: () => void
}) {
  const { data, loading, error, reload } = useAdminQuery('quota', { userId }, resourceQuotaSchema)
  const [busy, setBusy] = useState(false)
  return (
    <Modal
      title="用户资源配额"
      size="wide"
      className="quota-dialog"
      onClose={() => !busy && close()}
    >
      <AdminState loading={loading} error={error} reload={reload} />
      {data && (
        <QuotaEditor
          data={data}
          close={close}
          reload={reload}
          busy={busy}
          setBusy={setBusy}
          onSaved={onSaved}
        />
      )}
    </Modal>
  )
}

export function AdminQuotaButton({ userId }: { userId: string }) {
  const { workspace } = useWorkspace()
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  if (!canAdmin(workspace.user, 'quotas')) return null
  return (
    <>
      <button className="btn small" type="button" onClick={() => setOpen(true)}>
        <Gauge size={15} /> 资源配额
      </button>
      {open && <QuotaDialog userId={userId} close={close} onSaved={close} />}
    </>
  )
}

export function AdminQuotas() {
  const { workspace } = useWorkspace()
  const [params, setParams] = useSearchParams()
  const [draft, setDraft] = useState('')
  const [search, setSearch] = useState('')
  const [target, setTarget] = useState('')
  const filter = quotaFilters.find((item) => item === params.get('filter')) ?? 'all'
  const requested = Number(params.get('page'))
  const page =
    Number.isInteger(requested) && requested > 0 && requested <= 1_000_000 ? requested : 1
  const { data, loading, error, reload } = useAdminQuery(
    'quotas',
    { page, search, filter },
    resourceQuotasSchema,
  )
  const selected = useRef('')
  const form = useRef<HTMLFormElement>(null)
  useLayoutEffect(() => {
    if (!loading && selected.current) {
      const action = document.getElementById('quota-' + selected.current)
      ;(action ?? form.current?.querySelector('input'))?.focus({ preventScroll: true })
      selected.current = ''
    }
  }, [loading])
  function change(value: string, next = 1) {
    const query = new URLSearchParams()
    if (value !== 'all') query.set('filter', value)
    if (next > 1) query.set('page', String(next))
    setParams(query)
  }
  function reset() {
    setDraft('')
    setSearch('')
    change('all')
  }
  return (
    <div className="admin-stack">
      <PageTitle title="资源配额">
        <AdminRefresh loading={loading} reload={reload} />
      </PageTitle>
      <form
        className="admin-filters quota-filters"
        ref={form}
        onSubmit={(event) => {
          event.preventDefault()
          setSearch(draft.trim())
          change(filter)
        }}
      >
        <input
          type="search"
          autoComplete="off"
          maxLength={254}
          aria-label="搜索用户配额"
          placeholder="完整邮箱或用户 ID"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
        <button className="btn primary" type="submit">
          <Search size={15} /> 搜索
        </button>
        <button className="btn bare" type="button" onClick={reset}>
          重置
        </button>
      </form>
      <div className="admin-sources quota-summary" role="group" aria-label="配额状态">
        {quotaFilters.map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={filter === value}
            onClick={() => change(value)}
          >
            <span>{value === 'all' && search ? '匹配用户' : filters[value]}</span>
            <strong>{data?.counts[value].toLocaleString('zh-CN') ?? '—'}</strong>
          </button>
        ))}
      </div>
      <small>任一资源用到 80% 且所有资源均未满，计入「即将用满」。「已达上限」包含超额用户。</small>
      <AdminState loading={loading} error={error} reload={reload} />
      {data &&
        (data.items.length ? (
          <section className="stack quota-results">
            <small>已用数量 / 生效上限，含已停用资源。普通密钥和套餐密钥合并计数。</small>
            <AdminTable
              label="用户资源配额"
              rows={data.items}
              rowKey={(item) => item.id}
              columns={[
                [
                  '用户',
                  (item) => {
                    const identity = (
                      <>
                        <b>{item.email}</b>
                        <small title={item.id}>ID · {item.id.slice(0, 8)}</small>
                      </>
                    )
                    return canAdmin(workspace.user, 'users') ? (
                      <Link className="admin-person-link" to={'/admin/users/' + item.id}>
                        {identity}
                      </Link>
                    ) : (
                      <span className="quota-identity">{identity}</span>
                    )
                  },
                ],
                ...resourceKinds.map(
                  (kind): [string, (item: ResourceQuota) => React.JSX.Element] => [
                    resourceLabels[kind],
                    (item) => <ResourceMeter used={item.used[kind]} limit={item.limits[kind]} />,
                  ],
                ),
                [
                  '配置',
                  (item) => <span className="badge">{item.custom ? '自定义' : '默认'}</span>,
                ],
                [
                  '操作',
                  (item) => (
                    <button
                      className="btn small"
                      type="button"
                      id={'quota-' + item.id}
                      onClick={() => setTarget(item.id)}
                    >
                      {item.editable ? '调整配额' : '查看配额'}
                    </button>
                  ),
                ],
              ]}
            />
            <AdminPager
              page={data.page}
              pageSize={data.pageSize}
              total={data.total}
              onChange={(next) => change(filter, next)}
            />
          </section>
        ) : (
          <Empty
            icon={Users}
            title="未找到符合条件的用户"
            action={
              <button type="button" className="btn" onClick={reset}>
                查看全部用户
              </button>
            }
          >
            请检查完整邮箱、用户 ID 或配额状态。
          </Empty>
        ))}
      {target && (
        <QuotaDialog
          userId={target}
          close={() => setTarget('')}
          onSaved={() => {
            selected.current = target
            setTarget('')
            reload()
          }}
        />
      )}
    </div>
  )
}
