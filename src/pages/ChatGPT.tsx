import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  CircleUserRound,
  ExternalLink,
  Laptop,
  Link2,
  LogOut,
  MessagesSquare,
  ShieldCheck,
  Trash2,
  UserPlus,
} from 'lucide-react'
import { useWorkspace } from '../components/Workspace'
import {
  Confirm,
  CopyButton,
  LoadingBlock,
  Modal,
  PageTitle,
  type Confirmation,
} from '../components/ui'
import { ConnectChatGPT } from '../components/ConnectChatGPT'
import { PlanTerminal } from '../components/PlanTerminal'
import { ManageUsage, PlanChat } from '../components/PlanChat'
import { message, submit } from '../lib/api'
import {
  authorize,
  cancelDirectAuth,
  disconnect,
  planOutlet,
  planStatus,
  submitDirectCallback,
  type DirectManualAuth,
  type PlanState,
  type PlanProfile,
} from '../lib/chatgpt'
import { formatCheckTime } from '../lib/connection'
import brand from '../mark.svg'
import logo from '../assets/chatgpt-logo-white.svg'
import '../styles/chatgpt.css'

const notices: Record<string, string> = {
  expired: '本次连接已过期或会话已变更，请在原工作空间重新连接。',
  cancelled: '你已取消本次授权。已有连接保持不变。',
  invalid: 'OpenAI 返回的授权信息不完整或与所选连接不匹配，请重新连接。',
  failed: '未能兑换授权或验证 OpenAI 身份。请检查本机网络、系统时间与账号权限，再重试。',
  retry: 'OpenAI 未接受本次授权码，请使用同一账号重新登录以完成注册。',
  mismatch: '无法将此次授权绑定到所选账号，原有连接保持不变。请核对账号和工作区。',
}
const statuses = { ready: '套餐已连接', identity: '仅身份', signed_out: '已退出' }
function SignIn({ click, busy }: { click: () => void; busy: boolean }) {
  return (
    <button
      type="button"
      className="btn plan-sign-in"
      data-oai-siwc-button=""
      disabled={busy}
      onClick={click}
    >
      <img src={logo} alt="" width="21" height="21" />
      Continue with ChatGPT
    </button>
  )
}

function Intro({
  busy,
  connect,
  profile,
  remote = false,
}: {
  busy: boolean
  connect: () => void
  profile?: PlanProfile
  remote?: boolean
}) {
  return (
    <section className="panel plan-intro">
      <div className="plan-bridge" aria-hidden="true">
        <span>
          <img src={brand} width="44" height="44" alt="" />
        </span>
        <i />
        <i />
        <i />
        <span>
          <img src={logo} width="40" height="40" alt="" />
        </span>
      </div>
      <h2>
        {profile?.status === 'identity'
          ? '允许 RouterAPI 使用套餐额度'
          : profile
            ? '重新连接 ChatGPT'
            : '将 RouterAPI 连接到 ChatGPT'}
      </h2>
      <p>
        {profile?.status === 'identity'
          ? '已确认你的身份。使用套餐对话还需要你在 OpenAI 授予套餐权限。'
          : remote
            ? '使用自己的 ChatGPT 账号进行网页对话或接入套餐号池，无需填写上游 API Key。'
            : '使用自己的 ChatGPT 账号在本机对话，无需填写上游 API Key。'}
      </p>
      <div className="plan-permissions">
        <div>
          <CircleUserRound />
          <div>
            <h3>账号身份</h3>
            <p>在 OpenAI 选择账号和工作区。RouterAPI 用邮箱和连接编号区分账号。</p>
          </div>
        </div>
        <div>
          <MessagesSquare />
          <div>
            <h3>ChatGPT 套餐</h3>
            <p>发送消息会使用所选套餐的额度或点数。可用模型和限额由 OpenAI 决定。</p>
          </div>
        </div>
        <div>
          <Laptop />
          <div>
            <h3>{remote ? '服务端加密保存' : '仅在本机使用'}</h3>
            <p>
              凭据加密保存在{remote ? '服务器数据目录' : '本机'}。
              {profile?.lineId
                ? '重新授权时请核对用于套餐请求的 ISP。'
                : remote
                  ? '此连接从服务器直连 OpenAI。如需固定独立出口，可在「我的号池」绑定 ISP。'
                  : '此连接从本机直连 OpenAI。你也可以在「我的号池」绑定 ISP。'}
            </p>
          </div>
        </div>
      </div>
      <SignIn click={connect} busy={busy} />
      <small>
        {remote ? (
          <>
            将生成 <strong>auth.openai.com</strong> 授权链接，完成后复制浏览器地址栏的{' '}
            <code>http://127.0.0.1</code> 回调链接粘贴提交。
          </>
        ) : (
          <>
            将跳转至 <strong>auth.openai.com</strong>，确认后自动返回本页。
          </>
        )}
      </small>
      <a
        href="https://learn.chatgpt.com/docs/sign-in-with-chatgpt"
        className="text-link"
        target="_blank"
        rel="noreferrer"
      >
        了解套餐授权 <ExternalLink />
      </a>
    </section>
  )
}

export function ChatGPTPage() {
  const { notify, workspace } = useWorkspace()
  const [search, setSearch] = useSearchParams()
  const [notice, setNotice] = useState(() => search.get('notice') ?? '')
  const [state, setState] = useState<PlanState>()
  const [error, setError] = useState('')
  const [expanded, setExpanded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [reconnect, setReconnect] = useState<PlanProfile>()
  const [manualAuth, setManualAuth] = useState<DirectManualAuth>()
  const [callbackUrl, setCallbackUrl] = useState('')
  const [manualError, setManualError] = useState('')
  const [confirm, setConfirm] = useState<Confirmation | null>(null)
  const manualFlow = useRef('')
  const seq = useRef(0)
  const remote = !!state?.remote
  const current = state?.profiles.find((p) => p.active)
  const outlet = current && planOutlet(current, workspace.lines, remote)
  const load = useCallback(async () => {
    const turn = ++seq.current
    try {
      const next = await planStatus()
      if (seq.current === turn) setState(next)
    } catch (e) {
      if (seq.current === turn) setError(message(e))
    }
  }, [])
  useEffect(() => {
    if (search.has('notice')) setSearch({}, { replace: true })
  }, [search, setSearch])
  useEffect(() => {
    const sync = () => {
      setBusy(false)
      void load()
    }
    sync()
    window.addEventListener('pageshow', sync)
    return () => {
      seq.current++
      window.removeEventListener('pageshow', sync)
    }
  }, [load])
  useEffect(() => {
    const sync = () => {
      if (!document.hidden) void load()
    }
    window.addEventListener('focus', sync)
    const timer = state?.terminalUntil ? setInterval(sync, 10000) : undefined
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', sync)
    }
  }, [load, state?.terminalUntil])
  async function act(action: () => Promise<unknown>, leaving = false) {
    if (busy) return
    setError('')
    setNotice('')
    setBusy(true)
    try {
      await action()
      if (leaving) return
      await load()
    } catch (e) {
      setError(message(e))
    }
    setBusy(false)
  }
  useEffect(() => {
    const discard = () => {
      if (manualFlow.current) {
        cancelDirectAuth(manualFlow.current)
        manualFlow.current = ''
      }
    }
    window.addEventListener('pagehide', discard)
    return () => {
      window.removeEventListener('pagehide', discard)
      discard()
    }
  }, [])
  function closeManual() {
    if (manualFlow.current) {
      cancelDirectAuth(manualFlow.current)
      manualFlow.current = ''
    }
    setManualAuth(undefined)
    setCallbackUrl('')
    setManualError('')
  }
  async function submitManual(raw: string) {
    if (!manualAuth || busy) return
    setBusy(true)
    setManualError('')
    try {
      const result = await submitDirectCallback(manualAuth.flow, raw)
      manualFlow.current = ''
      setManualAuth(undefined)
      setCallbackUrl('')
      if (result.notice === 'connected') notify('已连接 ChatGPT 套餐')
      else setNotice(result.notice)
      await load()
    } catch (e) {
      setManualError(message(e))
    } finally {
      setBusy(false)
    }
  }
  function connect(id?: string, retry = false) {
    if (id && current?.id === id && current.lineId) setReconnect(current)
    else
      void (async () => {
        if (busy) return
        setError('')
        setNotice('')
        setBusy(true)
        try {
          const result = await authorize(id, retry)
          if (result) {
            manualFlow.current = result.flow
            setManualAuth(result)
            setCallbackUrl('')
            setManualError('')
            setBusy(false)
          }
        } catch (e) {
          setError(message(e))
          setBusy(false)
        }
      })()
  }
  function remove(profile: PlanProfile, forget = false) {
    const label = forget ? '移除连接' : '退出 ChatGPT'
    setConfirm({
      title: label + '？',
      confirm: label,
      description:
        profile.label +
        ' · ' +
        (forget
          ? '将删除本机保存的身份和注册信息。下次使用需重新添加。'
          : '将停止此连接的请求并清除本机令牌，保留账号标识以便下次登录。') +
        ' 同时移出套餐号池并断开管理授权。已有使用记录将保留。',
      action: () =>
        void act(async () => {
          const { revoked } = await disconnect(profile.id, forget)
          if (revoked) notify(forget ? '已移除本机连接' : '已退出 ChatGPT')
          else
            setError(
              '本机凭据已清除，未能确认远端撤销。请到 ChatGPT 设置的「安全与登录」中断开 RouterAPI。',
            )
        }),
    })
  }
  const acknowledge = () => void act(() => submit('chatgpt/welcome'))
  const issue = error || (Object.hasOwn(notices, notice) ? notices[notice] : '')
  return (
    <div className="plan-page page-sections">
      <PageTitle
        title="ChatGPT 套餐"
        eyebrow="PERSONAL CONNECTION"
        icon={Link2}
        description={
          remote
            ? '用个人套餐直接对话。可在「我的号池」中管理额度和远程套餐 API 调度。'
            : '用个人套餐在本机对话。可在「我的号池」中管理额度和本机 API 调度。'
        }
      >
        <Link className="btn" to="/accounts">
          <ArrowLeft />
          我的号池
        </Link>
      </PageTitle>
      {issue && (
        <div className="warning plan-warning row between wrap" role="alert">
          <p>{issue}</p>
          {notice === 'retry' ? (
            <button className="text-link" disabled={busy} onClick={() => connect(undefined, true)}>
              重新登录
              <ArrowRight />
            </button>
          ) : (
            <button
              className="text-link"
              disabled={busy}
              onClick={() => {
                setError('')
                setNotice('')
                void load()
              }}
            >
              {state ? '知道了' : '重试'}
            </button>
          )}
        </div>
      )}
      {!state ? (
        !issue && <LoadingBlock label="正在读取本机连接…" />
      ) : !state.local ? (
        <section className="panel padded stack">
          <h2 className="row">
            <Laptop />
            未开启远程个人套餐
          </h2>
          <p>
            公网和反向代理模式默认关闭此入口。如需在远程服务器上使用 ChatGPT
            个人套餐，请在服务端环境变量中设置 <code>ROUTER_ALLOW_REMOTE_PLAN=1</code>{' '}
            后重启，或在本机回环地址使用个人部署。
          </p>
          <a
            className="text-link"
            href="https://developers.openai.com/siwc/token-sharing-open-source"
            target="_blank"
            rel="noreferrer"
          >
            查看 OpenAI 接入说明 <ExternalLink />
          </a>
        </section>
      ) : !current ? (
        <Intro busy={busy} remote={remote} connect={() => connect()} />
      ) : (
        <div className="two-col plan-layout">
          {current.status === 'ready' ? (
            <PlanChat key={current.id} id={current.id} checkAccount={load} />
          ) : (
            <Intro
              profile={current}
              remote={remote}
              busy={busy}
              connect={() => connect(current.id)}
            />
          )}
          <aside className="stack plan-side">
            <section className="panel padded stack">
              <div className="row between wrap">
                <h2 className="plan-account-title">当前账号</h2>
                <span className={'badge' + (current.status === 'ready' ? ' green' : '')}>
                  {current.status === 'ready' && <CheckCircle2 />}
                  {statuses[current.status]}
                </span>
                <button
                  type="button"
                  className="text-link plan-toggle"
                  aria-controls="plan-management"
                  aria-expanded={expanded}
                  onClick={() => setExpanded(!expanded)}
                >
                  {expanded ? '收起管理' : '管理账号'} <ChevronRight />
                </button>
              </div>
              <small className="plan-identity">
                {state.terminalUntil ? '终端已连接 · ' : ''}
                {current.label} · {current.email || '未提供邮箱'}
              </small>
              <p className="muted">套餐出口 · {outlet?.label}</p>
              {outlet?.summary && <p className="muted">{outlet.summary}</p>}
              {(outlet?.issue || outlet?.notice) && (
                <div className="warning" role="status">
                  {outlet.issue || outlet.notice} <Link to="/accounts">管理线路</Link>
                </div>
              )}
              <div
                id="plan-management"
                className={'stack plan-management' + (expanded ? ' open' : '')}
              >
                <label className="field">
                  选择连接
                  <select
                    value={current.id}
                    disabled={busy}
                    onChange={(e) => {
                      const id = e.target.value
                      void act(() => submit('chatgpt/select', { id }))
                    }}
                  >
                    {state.profiles.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label} · {p.email || '未提供邮箱'}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="plan-profile">
                  <CircleUserRound />
                  <div>
                    <strong>{current.email || '未提供邮箱'}</strong>
                    <small>{current.label}</small>
                  </div>
                </div>
                <Link to="/accounts" className="text-link">
                  OS OAuth{' '}
                  {current.management
                    ? current.management.nextAt
                      ? '已连接'
                      : '需重连'
                    : '待授权'}{' '}
                  ·{' '}
                  {current.pool
                    ? current.pool.paused
                      ? '调度暂停'
                      : '已加入套餐号池'
                    : '管理号池'}{' '}
                  <ArrowRight />
                </Link>
                <button className="btn" disabled={busy} onClick={() => connect()}>
                  <UserPlus />
                  连接其他账号
                </button>
                {current.status === 'ready' && !remote && (
                  <PlanTerminal
                    key={current.id}
                    id={current.id}
                    until={state.terminalUntil}
                    reload={load}
                  />
                )}
                {current.status === 'ready' && remote && (
                  <small className="muted">
                    本机终端配对仅限服务器本机使用。远程命令行/SDK 请在「API 密钥」创建套餐密钥并按
                    <Link to="/guide?scope=chatgpt">接入指南</Link>调用。
                  </small>
                )}
                <div className="plan-links">
                  {current.status === 'ready' && (
                    <button disabled={busy} onClick={() => connect(current.id)}>
                      <Link2 />
                      重新授权
                      <ChevronRight />
                    </button>
                  )}
                  {current.status !== 'signed_out' && (
                    <button disabled={busy} onClick={() => remove(current)}>
                      <LogOut />
                      退出 ChatGPT
                      <ChevronRight />
                    </button>
                  )}
                  <button disabled={busy} onClick={() => remove(current, true)}>
                    <Trash2 />
                    移除连接
                    <ChevronRight />
                  </button>
                </div>
              </div>
            </section>
            <section className="panel padded stack-sm">
              <h3 className="row">
                <ShieldCheck className="accent" />
                个人套餐用量
              </h3>
              <p>
                本机对话只使用你选择的账号。达到限额后会暂停发送，不自动切换其他账号或 API Key。
              </p>
              <div className="row between wrap">
                <ManageUsage />
                <Link className="text-link" to="/usage">
                  使用记录
                  <ArrowRight />
                </Link>
              </div>
            </section>
          </aside>
        </div>
      )}
      {reconnect && (
        <ConnectChatGPT
          local={state?.local}
          remote={remote}
          profile={reconnect}
          close={() => {
            setReconnect(undefined)
            void load()
          }}
        />
      )}
      {manualAuth && (
        <Modal
          title="完成 ChatGPT 远程授权"
          description={'授权窗口有效至 ' + formatCheckTime(manualAuth.until)}
          onClose={closeManual}
        >
          <div className="stack">
            <p>
              点击下方按钮或复制链接在浏览器中登录 OpenAI，核对应用名为 <strong>RouterAPI</strong>
              。授权完成后浏览器会跳转到无法打开的 <code>http://127.0.0.1</code>{' '}
              页面，请复制地址栏中的完整链接粘贴到下方提交。
            </p>
            <div className="connection-links">
              <CopyButton value={manualAuth.url}>复制授权链接</CopyButton>
              <a
                className="btn plan-sign-in"
                data-oai-siwc-button=""
                href={manualAuth.url}
                target="_blank"
                rel="noopener noreferrer"
              >
                <img src={logo} width="20" height="20" alt="" />
                Continue with ChatGPT
              </a>
            </div>
            <form
              className="stack-sm"
              onSubmit={(e) => {
                e.preventDefault()
                const value = callbackUrl.trim()
                if (!value || busy) return
                setCallbackUrl('')
                void submitManual(value)
              }}
            >
              <label className="field">
                粘贴浏览器回调链接
                <input
                  type="url"
                  required
                  data-focus
                  disabled={busy}
                  value={callbackUrl}
                  onChange={(e) => setCallbackUrl(e.target.value)}
                  placeholder="http://127.0.0.1:.../auth/callback?code=...&state=..."
                  autoComplete="off"
                />
              </label>
              {manualError && (
                <p className="warning" role="alert">
                  {manualError}
                </p>
              )}
              <div className="dialog-actions">
                <button type="button" className="btn" disabled={busy} onClick={closeManual}>
                  取消
                </button>
                <button
                  type="submit"
                  className="btn primary"
                  disabled={busy || !callbackUrl.trim()}
                >
                  {busy ? '正在核验回调…' : '提交回调链接'}
                </button>
              </div>
            </form>
          </div>
        </Modal>
      )}
      <Confirm value={confirm} close={() => setConfirm(null)} />
      {state?.welcome && (
        <Modal title="已连接你的 ChatGPT 套餐" onClose={acknowledge}>
          <div className="stack">
            <p>
              在本页发送消息会使用当前 ChatGPT 套餐的额度或点数。你可以在 ChatGPT
              设置中查看用量、调整应用限额。
            </p>
            <div className="row between wrap">
              <ManageUsage />
              <button className="btn primary" disabled={busy} data-focus onClick={acknowledge}>
                知道了
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}
