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
import { Wordmark } from '../components/ui'
import router from '../router.svg'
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
    <aside className="login-intro">
      <div className="brand login-brand">
        <Wordmark />
      </div>
      <div className="login-art" aria-hidden="true" data-scene={scene}>
        {Array.from({ length: scene + 1 }, (_, index) => (
          <img key={index} src={router} width="500" height="260" alt="" />
        ))}
      </div>
      <div className="login-caption">
        <div aria-live="polite">
          <strong>{title}</strong>
          <p>{detail}</p>
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label="随机重构"
          title="随机切换路由示意图"
          onClick={() =>
            setScene((scene + 1 + Math.floor(Math.random() * (scenes.length - 1))) % scenes.length)
          }
        >
          <Shuffle />
        </button>
      </div>
    </aside>
  )
}

export function Login() {
  const { code } = useParams()
  const {
    session: { first },
    dark,
    toggleTheme,
    refresh,
  } = useSession()
  const [register, setRegister] = useState(!!code || first)
  const [visible, setVisible] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const invited = Boolean(code) && !first
  const title = first
    ? '创建管理员账号'
    : invited
      ? '免 CDK 邀请注册'
      : register
        ? '注册私人工作空间'
        : '登录私人工作空间'
  const themeLabel = dark ? '切换为亮色模式' : '切换为暗色模式'
  async function enter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const data = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    try {
      await submit(register ? 'register' : 'login', {
        email: String(data.get('email')).trim(),
        password: data.get('password'),
        remember: data.has('remember'),
        ...(register
          ? { cdk: String(data.get('cdk') ?? '').trim(), invite: invited ? code : '' }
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
    <main className="login-page">
      <div className="login-card">
        <GatewayIllustration />
        <section className="login-panel" aria-labelledby="login-title">
          <div className="row between login-head">
            <h1 id="login-title">{title}</h1>
            <button
              type="button"
              className="icon-button login-theme"
              onClick={toggleTheme}
              aria-label={themeLabel}
              title={themeLabel}
            >
              {dark ? <Sun /> : <Moon />}
            </button>
          </div>
          <div className="login-instance">
            <Server />
            当前实例
            <code>{location.host}</code>
          </div>
          {first && <p className="login-help">首次使用，请在服务器本机创建管理员账号。</p>}
          {invited && <p className="login-help">通过邀请链接注册即可拥有独立工作空间。</p>}
          <form onSubmit={enter}>
            {register && !invited && !first && (
              <label className="field">
                CDK 激活码
                <span className="login-input">
                  <Key />
                  <input
                    name="cdk"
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
                  placeholder="name@example.com"
                  required
                  maxLength={254}
                  autoComplete="username"
                />
              </span>
            </label>
            <div className="field">
              <label htmlFor="login-password">登录密码</label>
              <div className="login-input">
                <LockKeyhole />
                <input
                  name="password"
                  id="login-password"
                  type={visible ? 'text' : 'password'}
                  required
                  minLength={register ? 8 : 1}
                  maxLength={256}
                  autoComplete={register ? 'new-password' : 'current-password'}
                  placeholder={register ? '至少 8 个字符' : '输入工作空间密码'}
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
            {!register && (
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
            {error && (
              <p role="alert" className="warning">
                {error}
              </p>
            )}
            <div className="row between login-session">
              <label className="row">
                <input type="checkbox" name="remember" />
                记住我 30 天
              </label>
              <small>仅用于私人设备</small>
            </div>
            <button className="btn primary full enter" disabled={busy} aria-busy={busy}>
              {busy
                ? '正在验证…'
                : first
                  ? '创建并进入工作空间'
                  : register
                    ? '注册并进入工作空间'
                    : '进入工作空间'}
              <ArrowRight />
            </button>
          </form>
          {!first && (
            <div className="login-switch">
              {register ? '已有账号？' : '还没有账号？'}
              {code ? (
                <Link to="/login">返回登录</Link>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setRegister(!register)
                    setError('')
                    setVisible(false)
                  }}
                >
                  {register ? '返回登录' : '使用 CDK 注册'}
                </button>
              )}
            </div>
          )}
        </section>
      </div>
      <small className="login-foot">
        <ShieldCheck />
        请核对当前域名，避免使用其他站点的密码。
      </small>
    </main>
  )
}
