import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import {
  ArrowRight,
  CircleCheck,
  Globe,
  KeyRound,
  LockKeyhole,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react'
import { formatCheckTime, type Progress } from '../lib/connection'
import { resourceFull } from '../lib/quota-form'
import { describeGrant, type GrantDiagnostic } from '../lib/grant'
import type { PlanProfile } from '../lib/chatgpt'
import type { Line } from '../lib/workspace'
import { CopyButton, Modal, Select } from './ui'
import { useWorkspace } from './Workspace'
import { ManageUsage } from './PlanChat'
import { PlanManagement } from './PlanManagement'
import { useConnection } from './useConnection'
import logo from '../assets/chatgpt-logo-white.svg'
import '../styles/connection.css'

const steps = ['确认出口', 'RouterCli 主授权', 'OS OAuth']
function Steps({ current }: { current: number }) {
  const list = useRef<HTMLOListElement>(null)
  useEffect(() => {
    const dialog = list.current?.closest('dialog')
    if (dialog) dialog.scrollTop = 0
    if (current > 0)
      list.current?.querySelector<HTMLElement>('[aria-current]')?.focus({ preventScroll: true })
  }, [current])
  return (
    <ol ref={list} className="connection-steps flow" aria-label="授权步骤">
      {steps.map((label, index) => (
        <li
          key={label}
          aria-current={current === index ? 'step' : undefined}
          tabIndex={-1}
          className={current === index ? 'current' : current > index ? 'done' : ''}
        >
          <span>{index + 1}.</span> {label}
        </li>
      ))}
    </ol>
  )
}

function LineSummary({
  line,
  locked,
  busy,
  choose,
}: {
  line: Line
  locked: boolean
  busy: boolean
  choose: (id: string) => void
}) {
  const { workspace: w } = useWorkspace()
  const available = w.lines.filter((l) => l.healthy)
  const accounts = w.accounts.filter((a) => a.lineId === line.id)
  const count = accounts.length + (line.planBindings ?? 0)
  const ready = accounts.filter(
    (a) => a.status === '正常' && a.cooldown <= Date.now() && line.healthy,
  ).length
  return (
    <div className="connection-line">
      <div className="row between wrap">
        <div className="row">
          {locked ? (
            <>
              <LockKeyhole />
              <strong>本单绑定出口 ISP</strong>
              <small>已锁定</small>
            </>
          ) : (
            <>
              <Globe />
              <strong>本次绑定出口 ISP</strong>
            </>
          )}
        </div>
        {!locked && available.length > 1 && (
          <Select
            aria-label="选择本次绑定出口"
            disabled={busy}
            value={line.id}
            onChange={choose}
            options={available.map((l) => ({
              value: l.id,
              label: l.name + (l.id === w.lines[0]?.id ? '（默认）' : ''),
            }))}
          />
        )}
      </div>
      <div className="row wrap connection-line-name">
        <b>{line.name}</b>
        {w.lines[0]?.id === line.id && <span>默认</span>}
        <code>
          {line.exitIp}
          {line.country && ' ' + line.country}
        </code>
      </div>
      {line.note && <small>{line.note}</small>}
      <small>
        最近检测：{formatCheckTime(line.checkedAt)} · {line.healthy ? '通过' : '未通过'} ·{' '}
        {line.latency} ms
      </small>
      <small>
        已分配 {count} 个账号 · {line.planBindings ? '网关' : ''}可用 {ready} 个
      </small>
    </div>
  )
}

function Diagnostic({
  diagnostic,
  previous = false,
}: {
  diagnostic: GrantDiagnostic
  previous?: boolean
}) {
  const description = describeGrant(diagnostic)
  return (
    <details className="connection-diagnostic">
      <summary>{previous ? '查看上次兑换的诊断信息' : '查看诊断信息'}</summary>
      <code>{description}</code>
      <div className="row between wrap">
        <CopyButton value={description} className="small">
          复制诊断信息
        </CopyButton>
        <a
          className="text-link"
          href="https://help.openai.com/"
          target="_blank"
          rel="noopener noreferrer"
        >
          联系 OpenAI 支持
        </a>
      </div>
    </details>
  )
}

function actionLabel(progress: Progress) {
  if (progress.phase === 'waiting') return '重新生成并使旧链接失效'
  if (progress.needsConsent) return '重新请求套餐权限'
  if (progress.phase === 'failed') return '重新生成授权链接'
  return progress.canResume ? '继续上次授权' : '生成 RouterCli 授权链接'
}

function PermissionHelp({ stop, addApiKey }: { stop: () => void; addApiKey?: () => void }) {
  return (
    <details className="connection-diagnostic connection-permission">
      <summary>遇到「所需权限不可用」怎么办？</summary>
      <p>
        如果 OpenAI
        提示当前工作区和套餐无法继续，请停止重试。应用使用套餐额度需要单独授权，重新生成链接无法改变授权资格。
      </p>
      <p>
        请核对 ChatGPT 账号和工作区。组织账号还需向管理员确认应用权限。{' '}
        <a
          className="text-link"
          href="https://developers.openai.com/siwc/quickstart"
          target="_blank"
          rel="noopener noreferrer"
        >
          查看官方接入条件
        </a>
      </p>
      {addApiKey && <p>已有上游 API Key 时可单独添加。API 用量单独计费。</p>}
      <div className="row wrap">
        <button type="button" className="btn small" onClick={stop}>
          结束本次连接
        </button>
        {addApiKey && (
          <button type="button" className="text-link" onClick={addApiKey}>
            前往添加 API Key
          </button>
        )}
      </div>
    </details>
  )
}

function Primary({
  progress,
  previousDiagnostic,
  url,
  confirmed,
  busy,
  remote,
  generate,
  submitCallback,
  stop,
  addApiKey,
}: {
  progress: Progress
  previousDiagnostic?: GrantDiagnostic
  url?: string
  confirmed: boolean
  busy: boolean
  remote: boolean
  generate: (newAccount: boolean) => void
  submitCallback: (callbackUrl: string) => void
  stop: () => void
  addApiKey?: () => void
}) {
  const [callbackUrl, setCallbackUrl] = useState('')
  const manual = !!progress.manual || remote
  const waiting = progress.phase === 'waiting'
  const checking = progress.phase === 'checking' || progress.phase === 'creating'
  return (
    <section className="connection-auth">
      <h3>RouterCli 主授权</h3>
      {progress.canResume && progress.phase === 'locked' ? (
        <p role="status">
          <strong>上次注册尚未完成。</strong>继续时会生成新链接。请用原来的 ChatGPT
          账号和工作区登录，核对应用名为 RouterAPI。
        </p>
      ) : manual ? (
        <p>
          复制授权链接到已配置专属 ISP 的浏览器中打开并登录，在 OpenAI 核对应用名{' '}
          <strong>RouterAPI</strong>。授权后浏览器会跳转到无法打开的 <code>http://127.0.0.1</code>{' '}
          页面，复制地址栏完整链接粘贴到下方提交。
        </p>
      ) : (
        <p>
          复制授权链接到本机已配置专属 ISP 的浏览器中打开并登录。在 OpenAI 核对应用名{' '}
          <strong>RouterAPI</strong>，授权后会自动返回本机，无需粘贴回调地址。
        </p>
      )}
      {progress.message && (
        <p className="warning" role="alert">
          {progress.message}
        </p>
      )}
      {progress.diagnostic && <Diagnostic diagnostic={progress.diagnostic} />}
      {url && confirmed && (
        <>
          <div className="connection-links">
            <CopyButton value={url}>复制授权链接</CopyButton>
            <a
              className="btn plan-sign-in"
              data-oai-siwc-button=""
              href={url}
              target="_blank"
              rel="noopener noreferrer"
            >
              <img src={logo} width="20" height="20" alt="" />
              Continue with ChatGPT
            </a>
          </div>
          <small>
            {manual
              ? '该授权链接仅用于本次流程，请勿转发。授权完成后请从地址栏复制完整回调链接提交。'
              : '链接仅可在本机使用一次，请勿转发。若当前浏览器已配置该出口，可直接打开。'}
          </small>
          {manual && waiting && (
            <form
              className="stack-sm connection-callback"
              onSubmit={(e) => {
                e.preventDefault()
                const value = callbackUrl.trim()
                if (!value || busy) return
                setCallbackUrl('')
                submitCallback(value)
              }}
            >
              <label className="field">
                粘贴浏览器回调链接
                <input
                  type="url"
                  required
                  disabled={busy}
                  value={callbackUrl}
                  onChange={(e) => setCallbackUrl(e.target.value)}
                  placeholder="http://127.0.0.1:.../auth/callback?code=...&state=..."
                  autoComplete="off"
                />
              </label>
              <button type="submit" className="btn primary" disabled={busy || !callbackUrl.trim()}>
                {busy ? '正在核验回调…' : '提交回调链接并核验'}
              </button>
            </form>
          )}
        </>
      )}
      {waiting && progress.opened && (
        <p role="status">等待 OpenAI 返回授权结果。请在浏览器完成授权，再回到这里核对账号。</p>
      )}
      {waiting && (progress.opened || manual) && previousDiagnostic && (
        <Diagnostic diagnostic={previousDiagnostic} previous />
      )}
      {((waiting && (progress.opened || manual)) || progress.phase === 'failed') && (
        <PermissionHelp stop={stop} addApiKey={addApiKey} />
      )}
      {checking ? (
        <p role="status">正在核验授权结果…</p>
      ) : (
        <button
          className={'btn' + (waiting ? ' small' : '')}
          disabled={busy || !confirmed}
          onClick={() => {
            setCallbackUrl('')
            generate(false)
          }}
        >
          <KeyRound />
          {actionLabel(progress)}
        </button>
      )}
      {progress.canResume && (!waiting || progress.opened || manual) && !checking && (
        <button
          className="text-link"
          disabled={busy || !confirmed}
          onClick={() => {
            setCallbackUrl('')
            generate(true)
          }}
        >
          为其他账号或工作区生成链接
        </button>
      )}
    </section>
  )
}

function Management({
  email,
  busy,
  save,
  manage,
  cancel,
}: {
  email?: string
  busy: boolean
  save: () => void
  manage: () => void
  cancel: () => void
}) {
  return (
    <>
      <div className="connection-verified row">
        <CircleCheck />
        <div>
          <strong>RouterCli 主授权已核验</strong>
          <small>{email || 'OpenAI 未返回邮箱，请确认本次登录的账号。'}</small>
        </div>
      </div>
      <section className="connection-auth">
        <h3>
          OS OAuth 管理授权 <span className="status warn">待授权</span>
        </h3>
        <p>
          保存主授权后，可通过 Codex CLI 登录同一账号和工作区，自动查询 Codex
          剩余额度和重置时间。服务端启动的 Codex 管理进程会经此账号绑定的 ISP 出口访问
          OpenAI（线路异常时不会回退直连），浏览器代理仍需自行设置。
        </p>
        <div className="row between wrap">
          <span className="row muted">
            <ShieldCheck />在 ChatGPT 官方设置中查看用量和限额
          </span>
          <ManageUsage />
        </div>
      </section>
      <p className="connection-explain">
        请核对账号。保存后将加密主授权并切换到该账号。通过模型质检后，你可以主动将它加入本机套餐号池。
      </p>
      <div className="connection-actions">
        <button type="button" className="btn" onClick={cancel} disabled={busy}>
          放弃本次授权
        </button>
        <button type="button" className="btn" onClick={save} disabled={busy}>
          仅保存主授权
        </button>
      </div>
      <button type="button" className="btn primary" onClick={manage} disabled={busy || !email}>
        {busy ? '保存中…' : '保存主授权并继续 OS OAuth'} <ArrowRight />
      </button>
    </>
  )
}

export function ConnectChatGPT({
  close,
  profile,
  addApiKey,
  local = true,
  remote = false,
}: {
  close: () => void
  profile?: PlanProfile
  addApiKey?: (lineId: string) => void
  local?: boolean
  remote?: boolean
}) {
  const { workspace: w } = useWorkspace()
  const { pending, saved, busy, error, run, reset } = useConnection(close, profile?.id)
  const [choice, setChoice] = useState(profile?.lineId)
  const [confirmed, setConfirmed] = useState('')
  const [discard, setDiscard] = useState(false)
  const available = w.lines.filter((l) => l.healthy)
  const selected = available.find((l) => l.id === choice) ?? available[0]
  const locked = pending && w.lines.find((l) => l.id === pending.line.id)
  const stale = pending && (!locked?.healthy || locked.exitIp !== pending.line.exitIp)
  const line = pending ? (stale ? pending.line : locked) : selected
  const progress = pending?.progress
  const current = progress?.phase === 'verified' ? 2 : pending ? 1 : 0
  const fingerprint = line ? [progress?.flow ?? '', line.id, line.exitIp].join('/') : ''
  const checked = !!fingerprint && confirmed === fingerprint
  function restart() {
    reset()
    setConfirmed('')
  }
  const leave = () => {
    if (busy === 'save' || busy === 'manage') return
    if (current === 2) setDiscard(!discard)
    else close()
  }
  if (saved)
    return (
      <Modal
        title="连接 ChatGPT 账号"
        description="主授权已保存，可继续管理授权或稍后从账号列表进入。"
        className="connection-modal"
        onClose={close}
      >
        <Steps current={2} />
        <div className="connection-body">
          <div className="connection-verified row">
            <CircleCheck />
            <div>
              <strong>主授权已保存</strong>
              <small>{saved.email}</small>
            </div>
          </div>
          <section className="connection-auth">
            <h3>OS OAuth 管理授权</h3>
            <PlanManagement id={saved.id} email={saved.email} remote={remote} close={close} />
          </section>
        </div>
      </Modal>
    )
  return (
    <Modal
      title="连接 ChatGPT 账号"
      description="依次完成出口核对、RouterCli 主授权与 OS OAuth 管理授权"
      className="connection-modal"
      onClose={leave}
    >
      <Steps current={current} />
      <div className="connection-body">
        {discard && current === 2 && !stale ? (
          <>
            <h3>放弃本次授权？</h3>
            <p>本次授权尚未保存，关闭后将尝试撤销临时凭据。已有连接保持不变。</p>
            <div className="connection-actions">
              <button className="btn" onClick={() => setDiscard(false)}>
                继续核对
              </button>
              <button className="btn danger" onClick={close}>
                确认放弃
              </button>
            </div>
          </>
        ) : !local ? (
          <>
            <p className="warning">
              当前部署未开启远程 ChatGPT 个人套餐。请在本机工作空间连接，或由管理员在服务端配置{' '}
              <code>ROUTER_ALLOW_REMOTE_PLAN=1</code> 后重试。
            </p>
            <button className="btn" onClick={close}>
              知道了
            </button>
          </>
        ) : !profile && !pending && resourceFull(w.user, 'profiles') ? (
          <>
            <p className="warning" role="status">
              ChatGPT 账号名额已满，暂时无法新增。已有账号可以重新授权。
            </p>
            <button className="btn" onClick={close}>
              知道了
            </button>
          </>
        ) : !line ? (
          <>
            <div className="connection-line">
              <div className="row">
                <Globe />
                <strong>本次绑定出口 ISP</strong>
              </div>
              <p>尚无可用的专属网络出口。请先添加一条 ISP 线路，或重新检测已有线路。</p>
            </div>
            <Link className="btn primary" to="/proxy">
              前往我的 ISP <ArrowRight />
            </Link>
            <Link className="text-link" to="/chatgpt">
              {remote ? '不绑定 ISP，直接使用服务器直连对话' : '不绑定 ISP，直接使用本机对话'}
            </Link>
          </>
        ) : (
          <>
            <LineSummary
              line={line}
              locked={!!pending}
              busy={!!busy}
              choose={(id) => {
                setChoice(id)
                setConfirmed('')
              }}
            />
            {stale ? (
              <>
                <p className="warning" role="alert">
                  锁定的出口已发生变化或不可用，请重新确认出口。
                </p>
                <button className="btn" onClick={restart}>
                  重新确认出口
                </button>
              </>
            ) : current === 2 ? (
              <Management
                email={progress?.email}
                busy={busy === 'save' || busy === 'manage'}
                manage={() => void run('manage')}
                save={() => void run('save')}
                cancel={leave}
              />
            ) : (
              <>
                {!pending && (
                  <p className="connection-explain">
                    {profile
                      ? `正在为 ${profile.email || profile.label} 重新授权。保存后将清除旧质检、管理授权和号池分配。${profile.backupLineId ? '备用线路也会解除绑定，恢复仅使用主线路。' : ''}`
                      : '重复身份不会自动覆盖授权。请返回原账号，手动重新授权。'}
                  </p>
                )}
                <div className="connection-alert">
                  <span>
                    请使用专属 <strong>ISP</strong> 代理浏览器登录同一 <strong>ChatGPT</strong> 账号
                  </span>
                  <span>
                    服务端检测出口 <code>{line.exitIp}</code>
                    （暂不支持 Team 账号）
                  </span>
                  <span>
                    RouterAPI 将通过此线路兑换授权码、管理令牌并调用模型。连接失败时不会回退直连。
                  </span>
                </div>
                <label className={'connection-consent' + (checked ? ' confirmed' : '')}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={!!busy}
                    onChange={(e) => setConfirmed(e.target.checked ? fingerprint : '')}
                  />
                  <span>
                    我已将浏览器代理设为{line.name} · {line.exitIp}
                  </span>
                </label>
                {!progress ? (
                  <button
                    className="btn primary connection-next"
                    aria-busy={busy === 'lock'}
                    disabled={!!busy || !checked}
                    onClick={() => {
                      setConfirmed('')
                      void run('lock', line)
                    }}
                  >
                    <span>{busy === 'lock' ? '正在复检出口…' : `继续授权 → ${line.name}`}</span>
                    <ArrowRight />
                  </button>
                ) : (
                  <>
                    <div className="row between wrap connection-progress">
                      <span role="status">
                        <strong>RouterCli</strong> 主授权
                        {progress.phase === 'failed'
                          ? '未完成'
                          : progress.phase === 'checking'
                            ? '核验中'
                            : '进行中'}{' '}
                        · 连接窗口有效至 {formatCheckTime(progress.until)}
                      </span>
                      <button className="row" disabled={!!busy} onClick={() => void run('refresh')}>
                        <RefreshCw className={busy === 'refresh' ? 'spin' : ''} />
                        刷新进度
                      </button>
                    </div>
                    <Primary
                      progress={progress}
                      previousDiagnostic={pending?.previousDiagnostic}
                      url={pending?.url}
                      confirmed={checked}
                      busy={!!busy}
                      remote={remote}
                      generate={(newAccount) => void run(newAccount ? 'newAccount' : 'generate')}
                      submitCallback={(value) => void run('callback', value)}
                      stop={close}
                      addApiKey={
                        addApiKey
                          ? () => {
                              close()
                              addApiKey(line.id)
                            }
                          : undefined
                      }
                    />
                    <button className="text-link" disabled={!!busy} onClick={restart}>
                      取消本次连接，重新确认出口
                    </button>
                  </>
                )}
              </>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="warning">
            {error}
          </p>
        )}
        {current < 2 && line && local && !stale && (
          <p className="connection-foot">
            <LockKeyhole />
            <span>
              {remote
                ? '授权码和临时令牌仅在服务端内存中处理，提交的回调链接不会被持久化。刷新或关窗后，可在收到回调的 10 分钟内继续上次注册。OS OAuth 需服务器已安装 Codex CLI。'
                : '授权码和临时令牌仅在本机内存中处理。刷新或关窗后，可在收到回调的 10 分钟内继续上次注册。OS OAuth 需在本机另行登录 Codex。'}
            </span>
          </p>
        )}
      </div>
    </Modal>
  )
}
