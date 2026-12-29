import { useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { ArrowRight } from 'lucide-react'
import { message, submit } from '../lib/api'
import { describeOutlet } from '../lib/outlet'
import { chatCompatibility, protocolNames } from '../lib/key-permissions'
import { channelAllowsOutlet, plans, type Account } from '../lib/workspace'
import { useWorkspace } from './Workspace'
import { Modal, Refresh, Select } from './ui'

export function Expiry({ date }: { date: string }) {
  if (!date) return null
  const remaining = new Date(date + 'T23:59:59.999').getTime() - Date.now()
  const state = remaining < 0 ? '已到期' : remaining <= 7 * 86400000 ? '即将到期' : '有效期内'
  return (
    <small className={remaining <= 7 * 86400000 ? 'expiry-soon' : ''}>
      手动提醒 · {date} · {state}
    </small>
  )
}
const show = (n: number | null) => (n === null ? '—' : n.toLocaleString('zh-CN'))

export function AccountDetails({
  account: a,
  close,
  testing = false,
  healthy = true,
  onRoute,
  onReauthorize,
  onVerify,
  onChangeStatus,
  onRemove,
}: {
  account: Account
  close: () => void
  testing?: boolean
  healthy?: boolean
  onRoute: () => void
  onReauthorize: () => void
  onVerify: () => void
  onChangeStatus: (status: Account['status']) => void
  onRemove: () => void
}) {
  const {
    workspace: { lines, channels, upstreams },
    notify,
    refresh,
  } = useWorkspace()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [catalogOpen, setCatalogOpen] = useState(false)
  const [current, setCurrent] = useState(a.samples[0]?.model)
  const sample = a.samples.find((s) => s.model === current) ?? a.samples[0]
  const outlet = describeOutlet(a, lines)
  const channel = channels.find((c) => c.id === a.channelId)
  const upstream = upstreams.find((u) => u.id === channel?.upstreamId)
  const statusClass =
    a.status === '正常' ? 'status' : a.status === '已暂停' ? 'status off' : 'status warn'
  const canVerify = !testing && a.cooldown <= Date.now() && !outlet.issue

  async function edit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await submit('accounts/edit', {
        id: a.id,
        ...Object.fromEntries(new FormData(e.currentTarget)),
      })
      await refresh(true)
      close()
      notify('已保存账号信息')
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title={a.name} size="drawer" onClose={close}>
      <div className="between">
        <span className="muted">
          上游目录含 {a.models.length} 个模型 · {a.plan}
        </span>
        <span className={statusClass}>
          <i />
          {a.status}
        </span>
      </div>
      <div className="list">
        <div className="record pref">
          <div>
            <b>
              {channel?.name ?? '渠道不可用'}
              {channel && !channel.enabled && ' · 已停用'}
            </b>
            <small>{upstream ? upstream.name + ' · ' + upstream.host : '未配置上游'}</small>
            {channel && <small>上游协议 · {protocolNames[channel.protocol]}</small>}
            {channel && !outlet.issue && !channelAllowsOutlet(channel, a, lines) && (
              <small className="acct-warn-text">当前出口不符合本渠道要求</small>
            )}
          </div>
          <Link className="text-link" to="/channels">
            渠道管理
          </Link>
        </div>
        {channel?.protocol === 'chat_completions' && (
          <div className="record pref">
            <small>{chatCompatibility}</small>
          </div>
        )}
        <div className="record pref">
          <div>
            <b>当前出口</b>
            <small title={outlet.summary}>{outlet.active}</small>
          </div>
          <button type="button" className="btn small" onClick={onRoute}>
            主备设置
          </button>
        </div>
        <div className="record pref">
          <div>
            <b>模型质检</b>
            <small>
              {a.probeModel} 质检于 {new Date(a.checkedAt).toLocaleString('zh-CN')}
            </small>
          </div>
          <button type="button" className="btn small" disabled={!canVerify} onClick={onVerify}>
            {testing ? '质检中…' : '模型质检'}
          </button>
        </div>
        <div className="record pref">
          <div>
            <b>模型目录</b>
            <small>{a.models.length} 个模型 · 与上游授权目录同步</small>
          </div>
          <button
            type="button"
            className="btn small"
            aria-expanded={catalogOpen}
            onClick={() => setCatalogOpen((v) => !v)}
          >
            {catalogOpen ? '收起模型' : '查看模型'}
          </button>
        </div>
        {catalogOpen && (
          <div className="record model-catalog">
            <div className="row wrap">
              {a.models.map((m) => (
                <code key={m}>{m}</code>
              ))}
            </div>
          </div>
        )}
        <div className="record pref">
          <div>
            <b>上游凭据</b>
            <small>
              {a.status === '掉授权' ? '授权已失效' : '加密保存'}
              {a.reason ? ` · ${a.reason}` : ''}
            </small>
          </div>
          <button
            type="button"
            className="btn small"
            disabled={!healthy || testing}
            onClick={onReauthorize}
          >
            更新授权
          </button>
        </div>
      </div>
      {(outlet.issue || outlet.notice) && (
        <p className="warning">{outlet.issue || outlet.notice}</p>
      )}
      {a.cooldown > Date.now() && (
        <small>暂时冷却至 {new Date(a.cooldown).toLocaleTimeString('zh-CN')}</small>
      )}
      <section className="stack-sm acct-rate-section">
        <div className="row between wrap">
          <h3>上游速率限制</h3>
          <Refresh message="已读取最新限额快照">刷新数据</Refresh>
        </div>
        {sample ? (
          <>
            <div className="field">
              <span>限额模型</span>
              <Select
                label="限额模型"
                value={sample.model}
                onChange={setCurrent}
                options={a.samples.map((s) => ({ value: s.model, label: s.model }))}
              />
            </div>
            <div className="grid-2">
              <div className="rate-info">
                <small>剩余请求 / 限额</small>
                <b>
                  {show(sample.requestsLeft)} / {show(sample.requests)}
                </b>
                {sample.requestsReset && <small>当时距重置 {sample.requestsReset}</small>}
              </div>
              <div className="rate-info">
                <small>剩余 Token / 限额</small>
                <b>
                  {show(sample.tokensLeft)} / {show(sample.tokens)}
                </b>
                {sample.tokensReset && <small>当时距重置 {sample.tokensReset}</small>}
              </div>
            </div>
            <small>
              采样于 {new Date(sample.checkedAt).toLocaleString('zh-CN')}
              。数据来自上游响应头，仅反映该次调用时的速率限制。
            </small>
          </>
        ) : (
          <p>未收到上游限额信息。调用或质检时会自动更新可用数据。</p>
        )}
      </section>
      <form className="stack" onSubmit={edit}>
        <label className="field">
          账号名称
          <input name="name" maxLength={64} required defaultValue={a.name} />
        </label>
        <div className="grid-2">
          <div className="field">
            套餐标签
            <Select name="plan" label="套餐标签" defaultValue={a.plan} options={plans} />
          </div>
          <label className="field">
            到期提醒（可选）
            <input type="date" name="expires" defaultValue={a.expires} />
          </label>
        </div>
        <small>套餐和到期日由你自行记录，仅用于分类与提醒，不影响上游计费或调度。</small>
        {error && (
          <p className="warning" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" className="btn" disabled={busy} onClick={close}>
            取消
          </button>
          <button className="btn primary" disabled={busy}>
            保存账号信息
          </button>
        </div>
      </form>
      <div className="between wrap acct-drawer-foot">
        <Link className="text-link" to="/keys">
          API 密钥 <ArrowRight size={14} aria-hidden="true" />
        </Link>
        <div className="row wrap">
          {a.status === '正常' || (a.status === '待处理' && a.cooldown > Date.now()) ? (
            <button type="button" className="btn" onClick={() => onChangeStatus('已暂停')}>
              暂停调度
            </button>
          ) : (
            a.status === '已暂停' && (
              <button type="button" className="btn" onClick={() => onChangeStatus('正常')}>
                恢复调度
              </button>
            )
          )}
          <button type="button" className="btn danger" onClick={onRemove}>
            删除账号
          </button>
        </div>
      </div>
    </Modal>
  )
}
