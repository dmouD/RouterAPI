import { useState } from 'react'
import { Link } from 'react-router'
import { ArrowRight, KeyRound, Layers } from 'lucide-react'
import {
  planOutlet,
  planPoolOrderMeta,
  planPoolPolicyMeta,
  poolModels,
  type PlanProfile,
} from '../lib/chatgpt'
import type { PlanPoolOrder, PlanPoolPolicy } from '../lib/workspace'
import { useWorkspace } from './Workspace'
import { Modal } from './ui'
import { ManageUsage } from './PlanChat'
import '../styles/plan-pool.css'

export function PoolSummary({
  profiles,
  remote = false,
  policy,
  order,
}: {
  profiles: PlanProfile[]
  remote?: boolean
  policy?: PlanPoolPolicy
  order?: PlanPoolOrder
}) {
  const { workspace } = useWorkspace()
  const activePolicy = policy ?? workspace.user.planPolicy
  const activeOrder = order ?? workspace.user.planOrder
  const members = profiles.filter((p) => p.pool)
  const pausedList = members.filter((p) => p.pool?.paused)
  const paused = pausedList[0]
  const poolStopped = activePolicy === 'pool_pause' && pausedList.length > 0
  const keys = workspace.keys.filter((k) => k.scope === 'chatgpt' && k.active)
  const models = poolModels(profiles, workspace.lines, activePolicy)
  if (!members.length && !keys.length) return null
  const statusText = poolStopped
    ? '分配已暂停'
    : !models.length
      ? paused
        ? '可用账号均已暂停'
        : '未就绪'
      : keys.length
        ? '可调用'
        : '待创建密钥'
  const statusTone =
    poolStopped || (!models.length && !!paused)
      ? ' warn'
      : models.length && keys.length
        ? ''
        : ' off'
  return (
    <section className="plan-pool-strip">
      <div className="plan-pool-info">
        <div className="row wrap plan-pool-title">
          <Layers size={16} aria-hidden="true" />
          <strong>{remote ? 'ChatGPT 套餐号池（远程已启用）' : '本机套餐号池'}</strong>
          <span className={'status' + statusTone}>
            <i />
            {statusText}
          </span>
        </div>
        <small>
          {members.length} 个账号 · {models.length} 个可用模型 · {keys.length} 把已启用的套餐密钥 ·
          分配：{planPoolOrderMeta[activeOrder].label} · 异常：
          {planPoolPolicyMeta[activePolicy].label}（<Link to="/settings">调整</Link>）
        </small>
      </div>
      <div className="row wrap plan-pool-actions">
        {!keys.length && (
          <Link className="btn small" to="/keys?scope=chatgpt">
            <KeyRound /> 创建套餐密钥
          </Link>
        )}
        <Link className="btn small" to="/guide?scope=chatgpt">
          接入指南 <ArrowRight />
        </Link>
      </div>
      {paused && (
        <div className="warning plan-pool-warning" role="status">
          {poolStopped ? (
            <>
              {paused.label}{' '}
              {paused.pool?.paused === 429 ? '达到套餐或应用限额' : '主授权或使用权限异常'}
              。号池已按「整池熔断」停止分配，请核对后手动处理。 <ManageUsage />
            </>
          ) : (
            <>
              {pausedList.map((p) => p.label).join('、')} 已暂停调度（
              {paused.pool?.paused === 429 ? '限额/限流' : '授权异常'}
              ）。{models.length ? '其余正常入池账号仍可继续服务，' : '当前已无可用账号，'}
              被暂停账号需核对后手动恢复。 <ManageUsage />
            </>
          )}
        </div>
      )}
    </section>
  )
}

export function PoolChange({
  profile,
  join,
  remote = false,
  close,
}: {
  profile: PlanProfile
  join: boolean
  remote?: boolean
  close: () => void
}) {
  const { perform, workspace } = useWorkspace()
  const outlet = planOutlet(profile, workspace.lines, remote)
  const [busy, setBusy] = useState(false)
  const models = profile.checks?.filter((c) => c.status === 200).map((c) => c.model) ?? []
  const title = join ? (profile.pool ? '恢复套餐调度' : '加入套餐号池') : '移出套餐号池'
  async function apply() {
    setBusy(true)
    const done = await perform(
      'chatgpt/pool',
      { id: profile.id, join, confirm: true },
      join ? '已启用套餐号池调度' : '已移出套餐号池',
    )
    setBusy(false)
    if (done) close()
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
            <p>
              你签发的所有套餐密钥都可以调用这个账号。新请求将按当前分配方式在符合条件的账号中调度，消耗所选账号的
              ChatGPT 额度或点数。
            </p>
            <div className="note">
              仅开放通过质检的模型
              <br />
              <b>{models.join('、')}</b>
            </div>
            {profile.pool?.paused ? (
              <div className="warning">
                恢复前请确认账号权限和可用额度已恢复。 <ManageUsage />
              </div>
            ) : null}
            <small>只加入你本人授权使用的账号。</small>
            <p className="muted">套餐出口 · {outlet.label}</p>
            {outlet.issue && <p className="warning">{outlet.issue}</p>}
          </>
        ) : (
          <p>
            所有套餐密钥将停止使用这个账号，正在进行的套餐 API
            请求会中断。保留主授权、管理授权、质检和用量记录。
          </p>
        )}
        <div className="dialog-actions">
          <button className="btn" data-focus disabled={busy} onClick={close}>
            取消
          </button>
          <button
            disabled={busy || (join && (!models.length || !!outlet.issue))}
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
