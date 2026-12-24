import { useEffect, useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router'
import {
  ArrowRight,
  Eye,
  EyeOff,
  Globe,
  Info,
  Key,
  LockKeyhole,
  Mail,
  Moon,
  ShieldCheck,
  Sun,
  Zap,
} from 'lucide-react'
import { Particles } from '../components/Particles'
import { message, submit } from '../lib/api'
import { useSession } from '../components/Workspace'
import mark from '../mark.svg'
import '../styles/login.css'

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
    document.title = '登录 · RouterAPI 自托管工作空间'
  }, [])
  return (
    <main className="login-page">
      <Particles />
      <div className="login-brand">
        <img src={mark} alt="" width="42" height="42" />
        <div>
          RouterAPI<small>SELF-HOSTED · PRIVATE POOL</small>
        </div>
      </div>
      <div className="login-pitch">
        <span className="badge green">私人工作空间 · 独立网络出口</span>
        <h1>
          你的账号，
          <br />
          你的专属<em>模型池。</em>
        </h1>
        <p>
          用一个地址接入多个模型账号。
          <br />
          按账号绑定网络出口，集中管理密钥、模型与调用记录。
        </p>
        <div className="row wrap">
          <span>
            <Globe />
            独立 ISP 出口
          </span>
          <span>
            <ShieldCheck />
            上游凭据加密
          </span>
          <span>
            <Zap />
            Codex 接入
          </span>
        </div>
      </div>
      <small className="login-bottom">自托管工作空间 · RouterAPI</small>
      <div className="login-panel">
        <div className="login-card">
          <div className="row between login-head">
            <span className="badge green">PRIVATE WORKSPACE</span>
            <button className="chip" onClick={toggleTheme}>
              {dark ? (
                <>
                  <Sun />
                  亮色
                </>
              ) : (
                <>
                  <Moon />
                  暗色
                </>
              )}
            </button>
          </div>
          <div className="row login-title">
            <span className="symbol">
              <Key />
            </span>
            <div>
              <small>{first ? 'INITIAL SETUP' : register ? 'REGISTRATION' : 'WELCOME BACK'}</small>
              <h2>
                {first
                  ? '创建管理员账号'
                  : register
                    ? invited
                      ? '免 CDK 邀请注册'
                      : '注册私人工作空间'
                    : '登录私人工作空间'}
              </h2>
            </div>
          </div>
          <p>
            {first
              ? '首次使用请在服务器本机创建管理员账号。'
              : '使用此 RouterAPI 实例的账号，密码仅用于当前工作空间。'}
          </p>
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
                    placeholder="仅在已开启两步验证时填写"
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
              <small>仅在私人设备上使用</small>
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
            <>
              <div className="login-split">{register ? 'WELCOME BACK' : 'CDK ACTIVATION'}</div>
              {code ? (
                <Link to="/login" className="btn full">
                  <Key />
                  返回登录
                </Link>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  className="btn full"
                  onClick={() => {
                    setRegister(!register)
                    setError('')
                    setVisible(false)
                  }}
                >
                  <Key />
                  {register ? '已有账号？返回登录' : '有 CDK？使用 CDK 注册'}
                </button>
              )}
            </>
          )}
          <div className="note">
            <Info />
            独立部署的 RouterAPI 服务。请核对当前域名，不要使用第三方站点的密码。
          </div>
          <small className="login-foot">
            <ShieldCheck />
            {location.host}
          </small>
        </div>
      </div>
    </main>
  )
}
