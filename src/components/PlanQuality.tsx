import { useEffect, useState } from 'react'
import { message, submit } from '../lib/api'
import {
  checkModel,
  planModels,
  type Model,
  type PlanCheck,
  type PlanProfile,
} from '../lib/chatgpt'
import { formatCheckTime } from '../lib/connection'
import { useWorkspace } from './Workspace'
import { ManageUsage } from './PlanChat'
import { Modal, Select } from './ui'
import '../styles/plan-pool.css'

export function checkLabel(check: PlanCheck) {
  if (check.status === 200) return '质检通过'
  if (check.status === 429) return '请求受限'
  if (check.status === 401) return '需核对授权'
  return '质检未通过'
}

export function PlanQuality({ profile, close }: { profile: PlanProfile; close: () => void }) {
  const { refresh, notify } = useWorkspace()
  const [models, setModels] = useState<Model[]>([])
  const [model, setModel] = useState('')
  const [busy, setBusy] = useState<'' | 'models' | 'switch' | 'check'>('')
  const [error, setError] = useState('')
  const [consent, setConsent] = useState(false)
  const [revision, setRevision] = useState(0)
  const ready = profile.active && profile.status === 'ready'
  useEffect(() => {
    if (!ready) return
    let active = true
    setBusy('models')
    setError('')
    setConsent(false)
    void planModels(profile.id)
      .then(({ models }) => {
        if (!active) return
        setModels(models)
        setModel(models[0]?.slug ?? '')
      })
      .catch((e) => {
        if (active) setError(message(e))
      })
      .finally(() => {
        if (active) setBusy('')
      })
    return () => {
      active = false
    }
  }, [profile.id, ready, revision])
  async function select() {
    setBusy('switch')
    try {
      await submit('chatgpt/select', { id: profile.id })
      await refresh(true)
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy('')
    }
  }
  async function check() {
    if (!consent || !model || busy || !ready) return
    setBusy('check')
    setConsent(false)
    setError('')
    try {
      await checkModel(profile.id, model)
      close()
      notify(model + ' 质检通过')
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy('')
      void refresh(true)
    }
  }
  const running = busy === 'check'
  return (
    <Modal
      title="ChatGPT 模型质检"
      description={profile.label + ' · ' + (profile.email || '未提供邮箱')}
      onClose={() => {
        if (!running) close()
      }}
    >
      <div className="stack">
        {profile.status !== 'ready' ? (
          <p className="warning">请先重新授权个人套餐。</p>
        ) : !profile.active ? (
          <>
            <p>仅可质检当前账号。切换后，其他账号的本机对话请求和终端配对会断开。</p>
            <button className="btn" disabled={!!busy} onClick={() => void select()}>
              切换到此账号
            </button>
          </>
        ) : (
          <>
            {models.length > 0 && (
              <div className="field plan-quality-field">
                <span>质检模型</span>
                <Select
                  label="质检模型"
                  disabled={!!busy}
                  value={model}
                  onChange={(value) => {
                    setModel(value)
                    setConsent(false)
                    setError('')
                  }}
                  options={models.map((m) => ({
                    value: m.slug,
                    label: `${m.name} · ${m.slug}`,
                  }))}
                />
              </div>
            )}
            {!!profile.checks?.length && (
              <div className="list plan-quality-list">
                {profile.checks.map((c) => (
                  <div className="record pref" key={c.model}>
                    <div>
                      <b>{c.model}</b>
                      <small>
                        {formatCheckTime(c.checkedAt)} · {c.duration} ms
                      </small>
                    </div>
                    <span
                      className={
                        'status' + (c.status === 200 ? '' : c.status === 429 ? ' warn' : ' off')
                      }
                    >
                      <i />
                      {checkLabel(c)}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {models.length > 0 && (
              <>
                <p>
                  {profile.lineId ? '通过绑定的 ISP 连接 OpenAI' : '从本机直连 OpenAI'}，
                  发送一次随机文本，核对模型是否按要求回答。已加入套餐号池的账号仅开放最近一次质检通过的模型。
                </p>
                <label className="consent">
                  <input
                    type="checkbox"
                    checked={consent}
                    onChange={(e) => setConsent(e.target.checked)}
                    disabled={!!busy}
                  />
                  我同意使用此 ChatGPT 账号的套餐额度或点数进行一次质检。
                </label>
              </>
            )}
          </>
        )}
        {busy && (
          <p role="status">
            {running ? '正在质检…' : busy === 'switch' ? '正在切换账号…' : '正在获取模型目录…'}
          </p>
        )}
        {error && (
          <p className="warning" role="alert">
            {error}
          </p>
        )}
        <div className="row between wrap">
          <ManageUsage />
          <div className="row wrap">
            <button className="btn" disabled={running} onClick={close}>
              关闭
            </button>
            {ready &&
              (error && !models.length ? (
                <button className="btn" disabled={!!busy} onClick={() => setRevision((n) => n + 1)}>
                  重新读取目录
                </button>
              ) : (
                <button
                  className="btn primary"
                  disabled={!model || !consent || !!busy}
                  onClick={() => void check()}
                >
                  确认质检
                </button>
              ))}
          </div>
        </div>
      </div>
    </Modal>
  )
}
