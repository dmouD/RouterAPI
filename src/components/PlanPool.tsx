import { useState } from 'react'
import { Link } from 'react-router'
import { planOutlet, planPoolOrderMeta, planPoolPolicyMeta, type PlanProfile } from '../lib/chatgpt'
import { planCatalog } from '../lib/key-permissions'
import { resourceFull } from '../lib/quota-form'
import {
  allowsModel,
  channelAllowsOutlet,
  defaultChannelId,
  keyModels,
  type PlanPoolOrder,
  type PlanPoolPolicy,
} from '../lib/workspace'
import { message, submit } from '../lib/api'
import { useWorkspace } from './Workspace'
import { Modal, Select } from './ui'
import { ManageUsage } from './PlanChat'
import '../styles/plan-pool.css'

export function PoolSummary({
  profiles,
  policy,
  order,
}: {
  profiles: PlanProfile[]
  policy: PlanPoolPolicy
  order: PlanPoolOrder
}) {
  const { workspace } = useWorkspace()
  const keysFull = resourceFull(workspace.user, 'keys')
  const members = profiles.filter((p) => p.pool)
  const paused = members.filter((p) => p.pool?.paused)
  const keys = workspace.keys.filter((k) => k.scope === 'chatgpt' && k.active)
  const { paused: stopped, blocked, models } = planCatalog(workspace, profiles, policy)
  const hasAccess = keys.some((k) => keyModels(workspace.channels, k).length)
  const usable = workspace.channels.filter(
    (c) => c.scope === 'chatgpt' && c.enabled && c.availableModels.length,
  )
  const suggested =
    usable.length === 1 && usable[0].id !== defaultChannelId('chatgpt') ? usable[0] : undefined
  const overrides = workspace.channels.some(
    (c) => c.scope === 'chatgpt' && (c.order !== 'inherit' || c.policy !== 'inherit'),
  )
  const status = stopped
    ? '分配已暂停'
    : !models.length
      ? paused.length && paused.length === members.length
        ? '可用账号均已暂停'
        : '未就绪'
      : hasAccess
        ? '可调用'
        : keys.length
          ? '待调整密钥权限'
          : keysFull
            ? '密钥名额已满'
            : '待创建密钥'
  const tone = !models.length ? ' warn' : hasAccess ? '' : ' off'
  return (
    <section className="plan-pool-strip" aria-label="套餐号池状态">
      <div className="between wrap">
        <div className="row wrap">
          <span className={'status' + tone}>
            <i />
            {status}
          </span>
          <small>
            {members.length} 个入池账号 · {models.length} 个可用模型 · {keys.length} 把套餐密钥 ·
            分配方式 {planPoolOrderMeta[order].label} · 异常处理 {planPoolPolicyMeta[policy].label}
            （<Link to="/settings">调整</Link>）
            {overrides && <Link to="/channels">部分渠道使用独立策略</Link>}
          </small>
        </div>
        <div className="row wrap">
          {!!keys.length && !hasAccess && !!models.length && (
            <Link className="text-link" to="/keys">
              调整密钥权限
            </Link>
          )}
          {!keys.length && keysFull && (
            <Link className="text-link" to="/keys">
              密钥配额已满
            </Link>
          )}
          {!keys.length && !keysFull && (
            <Link
              className="text-link"
              to={
                '/keys?scope=chatgpt' +
                (suggested ? '&channel=' + encodeURIComponent(suggested.id) : '')
              }
            >
              创建套餐密钥
            </Link>
          )}
          <Link className="text-link" to="/chatgpt">
            管理 ChatGPT 套餐
          </Link>
        </div>
      </div>
      {!!paused.length && (
        <div className="warning plan-pool-warning" role="status">
          {paused
            .map((p) => p.label + (p.pool?.paused === 429 ? '（限额或限流）' : '（授权异常）'))
            .join('、')}{' '}
          已暂停调度。
          {blocked.length > 0 &&
            '渠道「' + blocked.map((c) => c.name).join('、') + '」已按整池熔断策略停止分配。'}
          请核对后手动恢复。 <ManageUsage />
        </div>
      )}
    </section>
  )
}

export function PoolChange({
  profile,
  join,
  remote = false,
  initialChannelId,
  close,
}: {
  profile: PlanProfile
  join: boolean
  remote?: boolean
  initialChannelId?: string
  close: (saved?: boolean) => void
}) {
  const { workspace, notify, refresh } = useWorkspace()
  const outlet = planOutlet(profile, workspace.lines, remote)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const channels = workspace.channels.filter((c) => c.scope === 'chatgpt')
  const bound = channels.find((c) => c.accountIds.includes(profile.id))
  const [restoring] = useState(!!profile.pool)
  const [channelId, setChannelId] = useState(
    restoring ? (bound?.id ?? '') : (initialChannelId ?? defaultChannelId('chatgpt')),
  )
  const channel = channels.find((c) => c.id === channelId)
  const changed = restoring !== !!profile.pool || (restoring && channelId !== bound?.id)
  const models = profile.checks?.filter((c) => c.status === 200).map((c) => c.model) ?? []
  const available = channel ? models.filter((m) => allowsModel(channel.models, m)) : []
  const invalid =
    busy || changed || (join && (!models.length || !!outlet.issue || !channel?.enabled))
  const title = join ? (profile.pool ? '恢复套餐调度' : '加入套餐号池') : '移出套餐号池'
  async function apply() {
    if (invalid) return
    setBusy(true)
    setError('')
    try {
      await submit('chatgpt/pool', {
        id: profile.id,
        join,
        confirm: true,
        channelId: join ? channelId : undefined,
      })
      await refresh(true)
      close(true)
      notify(join ? '已启用套餐号池调度' : '已移出套餐号池')
    } catch (e) {
      setError(message(e))
      await refresh()
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title={title}
      description={profile.label + ' · ' + profile.email}
      onClose={() => {
        if (!busy) close()
      }}
    >
      <div className="stack">
        {join ? (
          <>
            <div className="field">
              套餐渠道
              <Select
                label="套餐渠道"
                value={channelId}
                disabled={busy || restoring}
                onChange={(id) => {
                  setChannelId(id)
                  setError('')
                }}
                options={[
                  ...(!channel ? [{ value: channelId, label: '渠道不可用', disabled: true }] : []),
                  ...channels.map((c) => ({
                    value: c.id,
                    label: c.name + (!c.enabled ? ' · 已停用' : ''),
                    disabled: !c.enabled,
                  })),
                ]}
              />
              {restoring && <small>恢复调度会保留原渠道。</small>}
            </div>
            <p>
              只有获准使用此渠道和对应模型的套餐密钥才能调用这个账号。调用会消耗你的 ChatGPT
              额度或点数。
            </p>
            {!channel?.enabled ? (
              <div className="warning" role="alert">
                渠道不可用，请先在 <Link to="/channels">渠道管理</Link> 核对状态。
              </div>
            ) : available.length ? (
              <div className="note">
                此渠道允许且已通过质检的模型
                <br />
                <b>{available.join('、')}</b>
              </div>
            ) : (
              <div className="warning" role="status">
                当前没有符合渠道白名单的已质检模型，入池后暂时无法调度。
              </div>
            )}
            {profile.pool?.paused ? (
              <div className="warning">
                恢复前请确认账号权限和可用额度已恢复。 <ManageUsage />
              </div>
            ) : null}
            <small>只加入你本人授权使用的账号。</small>
            <p className="muted">套餐出口 · {outlet.label}</p>
            {outlet.issue && <p className="warning">{outlet.issue}</p>}
            {channel?.enabled &&
              !outlet.issue &&
              !channelAllowsOutlet(channel, profile, workspace.lines) && (
                <p className="warning" role="status">
                  当前出口不符合本渠道要求，入池后暂时无法调度。请调整账号线路或渠道出口策略。
                </p>
              )}
          </>
        ) : (
          <p>
            这个账号将移出「{bound?.name ?? '当前渠道'}」，正在进行的套餐 API
            请求会中断。保留主授权、管理授权、质检和用量记录。
          </p>
        )}
        {(changed || error) && (
          <p className="warning" role="alert">
            {changed ? '账号入池状态已变化，请关闭窗口后重新操作。' : error}
          </p>
        )}
        <div className="dialog-actions">
          <button className="btn" data-focus disabled={busy} onClick={() => close()}>
            取消
          </button>
          <button
            disabled={invalid}
            className={'btn ' + (join ? 'primary' : 'danger')}
            onClick={() => void apply()}
          >
            {busy ? '处理中…' : join ? (profile.pool ? '确认恢复' : '确认加入') : '确认移出'}
          </button>
        </div>
      </div>
    </Modal>
  )
}
