import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { ArrowUpRight, Check, KeyRound, RefreshCw } from 'lucide-react'
import { ApiError, message } from '../lib/api'
import {
  beginManagement,
  cancelManagement,
  pollManagement,
  refreshQuota,
  saveManagement,
  submitManagementCallback,
  unlinkManagement,
  type ManagementFlow,
} from '../lib/chatgpt'
import { formatCheckTime } from '../lib/connection'
import type { Managed } from '../lib/quota'
import { CopyButton } from './ui'
import { useWorkspace } from './Workspace'
import { ManageUsage } from './PlanChat'
import { QuotaDetails } from './QuotaDetails'

type Action = 'start' | 'callback' | 'confirm' | 'poll' | 'refresh' | 'remove'
type Props = { id: string; email: string; current?: Managed; remote?: boolean; close: () => void }
export function PlanManagement({ id, email, current, remote = false, close }: Props) {
  const { refresh, notify } = useWorkspace()
  const [state, setState] = useState<ManagementFlow>()
  const [callbackUrl, setCallbackUrl] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const [consent, setConsent] = useState(false)
  const [remove, setRemove] = useState(false)
  const [busy, setBusy] = useState<Action>()
  const [error, setError] = useState('')
  const flow = useRef('')
  const operation = useRef<symbol | undefined>(undefined)
  function stop() {
    operation.current = undefined
    if (flow.current) cancelManagement(flow.current)
    flow.current = ''
    setState(undefined)
    setCallbackUrl('')
    setSubmitted(false)
    setConsent(false)
    setBusy(undefined)
  }
  useEffect(() => {
    function discard() {
      operation.current = undefined
      if (flow.current) cancelManagement(flow.current)
      flow.current = ''
    }
    window.addEventListener('pagehide', stop)
    return () => {
      window.removeEventListener('pagehide', stop)
      discard()
    }
  }, [])
  async function run(action: Action, payload?: string) {
    if (operation.current) return
    const active = Symbol()
    operation.current = active
    if (action !== 'poll') setBusy(action)
    setError('')
    try {
      if (action === 'start') {
        const result = await beginManagement(id)
        if (operation.current !== active) return cancelManagement(result.flow)
        flow.current = result.flow
        setState({ ...result, phase: 'waiting', unopened: true })
        setCallbackUrl('')
        setSubmitted(false)
        setConsent(false)
      } else if (action === 'callback' && payload) {
        const result = await submitManagementCallback(flow.current, payload)
        if (operation.current !== active) return
        setSubmitted(true)
        setState((prev) => ({
          ...result,
          flow: flow.current,
          url: result.phase === 'waiting' ? prev?.url : undefined,
        }))
      } else if (action === 'poll') {
        const result = await pollManagement(flow.current)
        if (operation.current === active)
          setState((prev) => ({
            ...result,
            flow: flow.current,
            url: result.phase === 'waiting' ? prev?.url : undefined,
          }))
      } else if (action === 'confirm' && consent) {
        const result = await saveManagement(flow.current)
        flow.current = ''
        notify(result.error ? '管理授权已保存，暂未查到额度。' : '管理授权已保存，已开启自动同步。')
        close()
        void refresh(true)
      } else if (action === 'refresh') {
        const result = await refreshQuota(id)
        notify(result.error || '已刷新 Codex 额度', !!result.error)
        await refresh(true)
      } else if (action === 'remove') {
        const result = await unlinkManagement(id)
        notify(
          !result.removed
            ? '已停止查询，本机目录清理失败，服务将重试。'
            : !result.revoked
              ? '已清除本机管理登录，请在官方设置中核对撤销状态。'
              : '已断开管理授权，主授权保留。',
          !result.removed || !result.revoked,
        )
        close()
        void refresh(true)
      }
    } catch (e) {
      if (operation.current !== active) return
      if (e instanceof ApiError && [401, 409].includes(e.status)) {
        stop()
        void refresh()
      }
      setError(message(e))
    } finally {
      if (operation.current === active) {
        operation.current = undefined
        setBusy(undefined)
      }
    }
  }
  const manual = !!state?.manual || remote
  const poll = useEffectEvent(() => {
    if (!document.hidden) void run('poll')
  })
  useEffect(() => {
    if (state?.phase !== 'waiting' || (manual && !submitted)) return
    const sync = () => poll()
    const timer = setInterval(sync, 2000)
    window.addEventListener('focus', sync)
    document.addEventListener('visibilitychange', sync)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', sync)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [state?.phase, manual, submitted])
  if (remove)
    return (
      <div className="stack">
        <p>断开后将停止自动查询并清除本机 Codex 管理登录和额度快照。主授权和号池调度不受影响。</p>
        {error && (
          <p className="warning" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <button className="btn" disabled={!!busy} onClick={() => setRemove(false)}>
            取消
          </button>
          <button className="btn danger" disabled={!!busy} onClick={() => void run('remove')}>
            {busy ? '正在断开…' : '确认断开'}
          </button>
        </div>
      </div>
    )
  return (
    <div className="stack plan-quota-dialog">
      {state?.phase === 'waiting' ? (
        manual ? (
          <>
            {!submitted && (
              <>
                <p>
                  打开下方 Codex
                  授权页，选择与主授权相同的账号和工作区。授权完成后浏览器会跳转到无法打开的{' '}
                  <code>http://localhost</code> 或 <code>http://127.0.0.1</code>{' '}
                  页面，请复制地址栏完整链接粘贴到下方提交。
                </p>
                {state.url && (
                  <div className="connection-links">
                    <CopyButton value={state.url}>复制授权链接</CopyButton>
                    <a className="btn primary" rel="noreferrer" target="_blank" href={state.url}>
                      打开 Codex 授权页 <ArrowUpRight />
                    </a>
                  </div>
                )}
                <form
                  className="stack-sm connection-callback"
                  onSubmit={(e) => {
                    e.preventDefault()
                    const value = callbackUrl.trim()
                    if (!value || !!busy) return
                    setCallbackUrl('')
                    void run('callback', value)
                  }}
                >
                  <label className="field">
                    粘贴 Codex 浏览器回调链接
                    <input
                      type="url"
                      required
                      disabled={!!busy}
                      value={callbackUrl}
                      onChange={(e) => setCallbackUrl(e.target.value)}
                      placeholder="http://localhost:1455/auth/callback?code=...&state=..."
                      autoComplete="off"
                    />
                  </label>
                  <div className="dialog-actions">
                    <button
                      type="submit"
                      className="btn primary"
                      disabled={!!busy || !callbackUrl.trim()}
                    >
                      {busy === 'callback' ? '正在提交回调并核验…' : '提交回调链接'}
                    </button>
                  </div>
                </form>
              </>
            )}
            <div className="row between wrap">
              <small role="status">
                {submitted ? '已提交回调，正在核对账号与额度…' : '等待授权'} · 有效至{' '}
                {formatCheckTime(state.until)}
              </small>
              <button className="text-link" disabled={!!busy} onClick={() => void run('poll')}>
                <RefreshCw /> 刷新进度
              </button>
            </div>
          </>
        ) : (
          <>
            <p>
              请在同一台电脑上打开 Codex
              授权页，选择与主授权相同的账号和工作区。完成后回到这里，无需粘贴回调。
            </p>
            {state.unopened && (
              <a
                className="btn primary"
                rel="noreferrer"
                target="_blank"
                href={'/api/chatgpt/management/open?flow=' + encodeURIComponent(state.flow)}
              >
                打开 Codex 授权页 <ArrowUpRight />
              </a>
            )}
            <div className="row between wrap">
              <small role="status">等待授权 · 有效至 {formatCheckTime(state.until)}</small>
              <button className="text-link" onClick={() => void run('poll')}>
                <RefreshCw /> 刷新进度
              </button>
            </div>
          </>
        )
      ) : state?.phase === 'verified' && state.management ? (
        <>
          <p className="row plan-verified-note">
            <Check /> 两次授权的邮箱一致
          </p>
          <QuotaDetails value={state.management} />
          <label className="consent">
            <input
              type="checkbox"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
              disabled={!!busy}
            />
            我已核对两次登录均为 {email} 的同一个工作区，同意保存管理授权并自动同步额度。
          </label>
          <div className="dialog-actions">
            <button
              className="btn primary"
              disabled={!consent || !!busy}
              onClick={() => void run('confirm')}
            >
              {busy ? '保存中…' : '保存管理授权'}
            </button>
          </div>
        </>
      ) : state?.phase === 'failed' ? (
        <p role="alert" className="warning">
          {state.error || '未能完成管理授权。'} 已保存的连接保持不变。
        </p>
      ) : (
        <>
          {current && <QuotaDetails value={current} />}
          <p>
            通过{remote ? '服务器上的' : '本机'} Codex CLI 单独登录{' '}
            <strong>{email || '主授权账号'}</strong>。登录凭据由 Codex 保存在独立的受保护目录。
            若账号已绑定 ISP，服务端会经该账号当前生效的 ISP 线路桥接 Codex
            网络请求，线路不可用时不会回退直连。浏览器代理仍需自行配置。使用套餐后会自动同步 Codex
            额度，空闲时约每 5 分钟同步一次。额度更新可能有延迟，查询不会发起模型调用。
          </p>
          {!email && <p className="warning">主授权未返回邮箱，无法核对两次登录身份。</p>}
          <div className="row wrap">
            {current && !!current.nextAt && (
              <button className="btn" disabled={!!busy} onClick={() => void run('refresh')}>
                <RefreshCw className={busy === 'refresh' ? 'spin' : ''} />
                {busy === 'refresh' ? '同步中…' : '刷新额度'}
              </button>
            )}
            <button
              className={'btn' + (current?.nextAt ? '' : ' primary')}
              disabled={!email || !!busy}
              onClick={() => void run('start')}
            >
              <KeyRound />
              {busy === 'start'
                ? '正在启动 Codex…'
                : current
                  ? '重新进行管理授权'
                  : '开始 OS OAuth 授权'}
            </button>
          </div>
        </>
      )}
      {error && (
        <p className="warning" role="alert">
          {error}
        </p>
      )}
      <div className="row between wrap">
        {state ? (
          <button className="text-link" disabled={!!busy} onClick={stop}>
            {state.phase === 'failed' ? '返回重试' : '取消本次管理授权'}
          </button>
        ) : current ? (
          <button className="text-link danger" disabled={!!busy} onClick={() => setRemove(true)}>
            断开管理授权
          </button>
        ) : (
          <button className="text-link" disabled={!!busy} onClick={close}>
            稍后再说
          </button>
        )}
        <ManageUsage />
      </div>
    </div>
  )
}
