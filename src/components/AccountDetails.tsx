import { useState, type FormEvent } from 'react'
import { message, submit } from '../lib/api'
import { plans, type Account } from '../lib/workspace'
import { useWorkspace } from './Workspace'
import { Modal, Refresh } from './ui'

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

export function AccountDetails({ account: a, close }: { account: Account; close: () => void }) {
  const { notify, refresh } = useWorkspace()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [current, setCurrent] = useState(a.samples[0]?.model)
  const sample = a.samples.find((s) => s.model === current) ?? a.samples[0]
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
    <Modal title="账号详情" onClose={close}>
      <section className="stack-sm">
        <div className="row between wrap">
          <h3>上游速率限制</h3>
          <Refresh message="已读取最新限额快照">刷新数据</Refresh>
        </div>
        {sample ? (
          <>
            <label className="field">
              限额模型
              <select value={sample.model} onChange={(e) => setCurrent(e.target.value)}>
                {a.samples.map((s) => (
                  <option key={s.model}>{s.model}</option>
                ))}
              </select>
            </label>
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
        <details className="model-list">
          <summary>可见模型 · {a.models.length}</summary>
          <div className="row wrap">
            {a.models.map((m) => (
              <code key={m}>{m}</code>
            ))}
          </div>
        </details>
      </section>
      <form className="stack" onSubmit={edit}>
        <label className="field">
          账号名称
          <input name="name" maxLength={64} required defaultValue={a.name} />
        </label>
        <div className="grid-2">
          <label className="field">
            套餐标签
            <select name="plan" defaultValue={a.plan}>
              {plans.map((p) => (
                <option key={p}>{p}</option>
              ))}
            </select>
          </label>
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
          <button type="button" className="btn" onClick={close}>
            取消
          </button>
          <button className="btn primary" disabled={busy}>
            保存账号信息
          </button>
        </div>
      </form>
    </Modal>
  )
}
