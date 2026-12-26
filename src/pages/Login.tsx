import { useEffect, useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router'
import {
  ArrowRight,
  Eye,
  EyeOff,
  Key,
  LockKeyhole,
  Mail,
  Moon,
  Server,
  ShieldCheck,
  Shuffle,
  Sun,
} from 'lucide-react'
import { message, submit } from '../lib/api'
import { useSession } from '../components/Workspace'
import { RouterArt, Wordmark } from '../components/ui'
import '../styles/login.css'

const scenes = [
  ['自托管模型网关', '用一个 API 地址接入多个模型账号。'],
  ['主备线路切换', '自动模式下，主线路不可用时改走备用出口。'],
  ['多账号调度', '按模型分配请求，分别查看各账号的用量。'],
] as const

function GatewayIllustration() {
  const [scene, setScene] = useState(0)
  const [title, detail] = scenes[scene]
  return (
    <div className="art-side">
      <div className={`art scene${scene}`} data-scene={scene}>
        <RouterArt />
      </div>
      <div className="row art-caption">
        <h2>{title}</h2>
        <button
          type="button"
          className="icon-button"
          aria-label="随机重构"
          title="切换路由示意图"
          onClick={() =>
            setScene((scene + 1 + Math.floor(Math.random() * (scenes.length - 1))) % scenes.length)
          }
        >
          <Shuffle />
        </button>
      </div>
      <p className="art-desc" aria-live="polite">
        {detail}
      </p>
    </div>
  )
}

export function Login() {
  const { code } = useParams()
  const {
    session: { first, smtp = false },
    dark,
    toggleTheme,
    refresh,
  } = useSession()
  const [view, setView] = useState<'login' | 'register' | 'reset'>(
    code || first ? 'register' : 'login',
  )
  const [visible, setVisible] = useState(false)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const [busy, setBusy] = useState(false)
  const [sending, setSending] = useState(false)
  const [cooldowns, setCooldowns] = useState<Record<string, number>>({})
  const [nowTick, setNowTick] = useState(() => Date.now())
  const [email, setEmail] = useState('')
  const [cdk, setCdk] = useState('')
  const register = view === 'register'
  const resetting = view === 'reset'
  const codePurpose = resetting ? 'reset' : 'register'
  const cooldownKey = `${codePurpose}:${email.trim().toLowerCase()}`
  const cooldown = Math.max(0, Math.ceil(((cooldowns[cooldownKey] ?? 0) - nowTick) / 1000))
  const invited = Boolean(code) && !first
  const title = first
    ? '创建管理员账号'
    : resetting
      ? '重置登录密码'
      : invited
        ? '免 CDK 邀请注册'
        : register
          ? '注册私人工作空间'
          : '登录私人工作空间'
  const subtitle = first
    ? '首次使用，请在服务器本机创建管理员账号。'
    : invited
      ? '通过邀请链接注册即可拥有独立工作空间。'
      : resetting
        ? '验证邮箱后设置新密码，重置后所有旧设备将退出登录。'
        : register
          ? '创建独立工作空间，分开管理线路、号池与 API 密钥。'
          : '登录以管理专属线路、号池与 API 密钥。'
  const themeLabel = dark ? '切换为亮色模式' : '切换为暗色模式'
  useEffect(() => {
    if (cooldown <= 0) return
    const timer = setTimeout(() => setNowTick(Date.now()), 1000)
    return () => clearTimeout(timer)
  }, [cooldown, nowTick])

  async function sendCode() {
    if (sending || cooldown > 0) return
    const trimmed = email.trim()
    if (!trimmed) {
      setError('请先填写邮箱地址')
      return
    }
    if (codePurpose === 'register' && !invited && !cdk.trim()) {
      setError('请先填写 CDK 激活码')
      return
    }
    setSending(true)
    setError('')
    setInfo('')
    try {
      await submit('auth/send-code', {
        email: trimmed,
        purpose: codePurpose,
        ...(codePurpose === 'register'
          ? { cdk: invited ? '' : cdk.trim(), invite: invited ? code : '' }
          : {}),
      })
      const until = Date.now() + 60000
      setNowTick(Date.now())
      setCooldowns((prev) => ({ ...prev, [`${codePurpose}:${trimmed.toLowerCase()}`]: until }))
      setInfo(
        resetting
          ? '如果该邮箱已注册，验证码已发送，请查收邮件（10 分钟内有效）。'
          : '验证码已发送，请查收邮件（10 分钟内有效）。',
      )
    } catch (e) {
      setError(message(e))
    } finally {
      setSending(false)
    }
  }

  async function enter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const data = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    setInfo('')
    try {
      if (resetting) {
        await submit('password/reset', {
          email: String(data.get('email')).trim(),
          code: String(data.get('emailCode') ?? '').trim(),
          next: String(data.get('password')),
        })
        setView('login')
        setVisible(false)
        setInfo('密码已重置，所有旧设备已退出，请使用新密码登录。')
        return
      }
      await submit(register ? 'register' : 'login', {
        email: String(data.get('email')).trim(),
        password: data.get('password'),
        remember: data.has('remember'),
        ...(register
          ? {
              cdk: String(data.get('cdk') ?? '').trim(),
              invite: invited ? code : '',
              emailCode: smtp && !first ? String(data.get('emailCode') ?? '').trim() : '',
            }
          : { otp: data.get('otp') }),
      })
      await refresh(true)
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    document.title = title + ' · RouterAPI'
  }, [title])
  return (
    <>
      <header className="authbar">
        <Link to="/" className="brand">
          <Wordmark />
        </Link>
        <button
          type="button"
          className="icon-button"
          onClick={toggleTheme}
          aria-label={themeLabel}
          title={themeLabel}
        >
          {dark ? <Sun /> : <Moon />}
        </button>
      </header>
      <main className="auth">
        <GatewayIllustration />
        <section className="login" aria-labelledby="login-title">
          <h1 id="login-title">{title}</h1>
          <p className="login-sub">{subtitle}</p>
          <div className="login-instance">
            <Server />
            <span>当前实例</span>
            <code>{location.host}</code>
          </div>
          <form onSubmit={enter}>
            {register && !invited && !first && (
              <label className="field">
                CDK 激活码
                <span className="login-input">
                  <Key />
                  <input
                    name="cdk"
                    value={cdk}
                    onChange={(e) => setCdk(e.target.value)}
                    required
                    maxLength={128}
                    autoComplete="off"
                    placeholder="输入管理员签发的 CDK"
                  />
                </span>
              </label>
            )}
            <label className="field">
              邮箱地址
              <span className="login-input">
                <Mail />
                <input
                  name="email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                  required
                  maxLength={254}
                  autoComplete="username"
                />
              </span>
            </label>
            {((register && !first && smtp) || resetting) && (
              <div className="field">
                <label htmlFor="email-code">邮箱验证码</label>
                <div className="row email-code-row">
                  <span className="login-input">
                    <ShieldCheck />
                    <input
                      id="email-code"
                      name="emailCode"
                      required
                      inputMode="numeric"
                      pattern="[0-9]{6}"
                      maxLength={6}
                      autoComplete="one-time-code"
                      placeholder="6 位数字验证码"
                    />
                  </span>
                  <button
                    type="button"
                    className="btn"
                    disabled={
                      sending ||
                      cooldown > 0 ||
                      !email.trim() ||
                      (register && !invited && !cdk.trim())
                    }
                    onClick={() => void sendCode()}
                  >
                    {cooldown > 0 ? `${cooldown}s` : sending ? '发送中…' : '获取验证码'}
                  </button>
                </div>
              </div>
            )}
            <div className="field">
              <label htmlFor="login-password">{resetting ? '新登录密码' : '登录密码'}</label>
              <div className="login-input">
                <LockKeyhole />
                <input
                  name="password"
                  id="login-password"
                  type={visible ? 'text' : 'password'}
                  required
                  minLength={register || resetting ? 8 : 1}
                  maxLength={256}
                  autoComplete={register || resetting ? 'new-password' : 'current-password'}
                  placeholder={register || resetting ? '至少 8 个字符' : '输入工作空间密码'}
                />
                <button
                  type="button"
                  className="icon-button"
                  aria-label={visible ? '隐藏密码' : '显示密码'}
                  onClick={() => setVisible(!visible)}
                >
                  {visible ? <EyeOff /> : <Eye />}
                </button>
              </div>
            </div>
            {view === 'login' && (
              <label className="field">
                两步验证码
                <span className="login-input">
                  <ShieldCheck />
                  <input
                    name="otp"
                    autoComplete="one-time-code"
                    pattern="[0-9]{6}"
                    inputMode="numeric"
                    maxLength={6}
                    placeholder="已开启两步验证时填写"
                  />
                </span>
              </label>
            )}
            {info && (
              <p role="status" className="accent login-message">
                {info}
              </p>
            )}
            {error && (
              <p role="alert" className="warning">
                {error}
              </p>
            )}
            {!resetting && (
              <div className="row between login-session">
                <label className="row">
                  <input type="checkbox" name="remember" />
                  记住我 30 天
                </label>
                {smtp && view === 'login' ? (
                  <button
                    type="button"
                    className="text-link"
                    disabled={busy}
                    onClick={() => {
                      setView('reset')
                      setError('')
                      setInfo('')
                      setVisible(false)
                    }}
                  >
                    忘记密码？
                  </button>
                ) : (
                  <small>仅用于私人设备</small>
                )}
              </div>
            )}
            <button className="btn primary full enter" disabled={busy} aria-busy={busy}>
              {busy
                ? '正在验证…'
                : first
                  ? '创建并进入工作空间'
                  : resetting
                    ? '确认重置密码'
                    : register
                      ? '注册并进入工作空间'
                      : '进入工作空间'}
              <ArrowRight />
            </button>
          </form>
          {!first && (
            <div className="between login-switch">
              <span>{register || resetting ? '已有账号？' : '还没有账号？'}</span>
              {code && !resetting ? (
                <Link to="/login">返回登录</Link>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setView(view === 'login' ? 'register' : 'login')
                    setError('')
                    setInfo('')
                    setVisible(false)
                  }}
                >
                  {register || resetting ? '返回登录' : '使用 CDK 注册'}
                </button>
              )}
            </div>
          )}
          <small className="login-foot">
            <ShieldCheck />
            请核对当前域名，避免使用其他站点的密码。
          </small>
        </section>
      </main>
    </>
  )
}
