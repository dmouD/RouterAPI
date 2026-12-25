import { useState, type FormEvent } from 'react'
import * as z from 'zod/mini'
import { Link } from 'react-router'
import { QRCodeSVG } from 'qrcode.react'
import { Check, Key, LockKeyhole, Settings as SettingsIcon, ShieldCheck } from 'lucide-react'
import { CopyButton, Modal, PageTitle } from '../components/ui'
import { usePlans } from '../components/usePlans'
import { useWorkspace } from '../components/Workspace'
import { message, post, secretValue, submit } from '../lib/api'
import { planPoolPolicyMeta, updatePlanPoolPolicy } from '../lib/chatgpt'
import { planPoolPolicies, type PlanPoolPolicy } from '../lib/workspace'
import '../styles/extra.css'

const enrollment = z.object({ uri: z.string(), secret: z.string() })
function CodeField() {
  return (
    <label className="field">
      两步验证码
      <input
        name="otp"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]{6}"
        required
        maxLength={6}
        placeholder="输入验证器中的 6 位数字"
      />
    </label>
  )
}

function Totp({ close }: { close: () => void }) {
  const {
    workspace: { user },
    refresh,
    notify,
  } = useWorkspace()
  const [data, setData] = useState<z.infer<typeof enrollment>>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    const form = new FormData(e.currentTarget)
    const password = form.get('password'),
      otp = form.get('otp')
    setBusy(true)
    setError('')
    try {
      if (!user.totp && !data) {
        setData(await post('totp/start', { password }, enrollment))
        return
      }
      if (user.totp) await submit('totp/disable', { password, otp })
      else await submit('totp/confirm', { code: otp })
      await refresh(true)
      close()
      notify(user.totp ? '已关闭两步验证' : '已开启两步验证')
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title={user.totp ? '关闭两步验证' : '开启两步验证'} onClose={close}>
      <form className="stack" onSubmit={save}>
        {data ? (
          <div className="stack center">
            <p>请在 5 分钟内用身份验证器扫描下方二维码，并妥善保管手动设置密钥。</p>
            <QRCodeSVG size={190} value={data.uri} marginSize={4} title="两步验证二维码" />
            <code className="secret-text">{data.secret}</code>
            <CopyButton value={data.secret}>复制手动设置密钥</CopyButton>
          </div>
        ) : (
          <>
            <p>
              {user.totp
                ? '关闭后只需密码即可登录。其他设备将退出登录。'
                : '先验证当前密码。开启后需要身份验证器提供的动态验证码，其他设备将退出登录。'}
            </p>
            <label className="field">
              当前密码
              <input
                type="password"
                name="password"
                required
                data-focus
                autoComplete="current-password"
                maxLength={256}
              />
            </label>
          </>
        )}
        {(user.totp || data) && <CodeField />}
        {error && (
          <p className="warning" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <button className="btn" type="button" onClick={close}>
            取消
          </button>
          <button className={'btn ' + (user.totp ? 'danger' : 'primary')} disabled={busy}>
            {busy ? '验证中…' : user.totp ? '确认关闭' : data ? '验证并开启' : '获取二维码'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export function Settings() {
  const {
    workspace: { user },
    refresh,
    notify,
  } = useWorkspace()
  const { personal } = usePlans()
  const [totp, setTotp] = useState(false)
  const [cdk, setCdk] = useState('')
  const [busy, setBusy] = useState(false)
  const [savingPolicy, setSavingPolicy] = useState(false)
  const [pendingPolicy, setPendingPolicy] = useState<PlanPoolPolicy>()
  const [error, setError] = useState('')
  const activePolicy = pendingPolicy ?? user.planPolicy
  async function changePlanPolicy(next: PlanPoolPolicy) {
    if (savingPolicy || next === activePolicy) return
    setPendingPolicy(next)
    setSavingPolicy(true)
    try {
      await updatePlanPoolPolicy(next)
      await refresh(true)
      notify('已更新套餐号池异常策略：' + planPoolPolicyMeta[next].label)
    } catch (e) {
      notify(message(e), true)
    } finally {
      setPendingPolicy(undefined)
      setSavingPolicy(false)
    }
  }
  async function password(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    const fields = new FormData(e.currentTarget)
    if (fields.get('next') !== fields.get('repeat')) {
      setError('两次输入的新密码不一致')
      return
    }
    setBusy(true)
    setError('')
    try {
      await submit('password', Object.fromEntries(fields))
      await refresh(true)
      notify('密码已更新，请重新登录')
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  async function generate() {
    setBusy(true)
    try {
      setCdk((await post('cdk', {}, secretValue)).value)
    } catch (e) {
      notify(message(e), true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <PageTitle
        icon={SettingsIcon}
        eyebrow="SECURITY & IDENTITY"
        title="个人设置"
        description="管理你的工作空间登录密码、两步验证与安全设置。"
      />
      <div className="stack-lg">
        <div className="panel user-summary row wrap">
          <span className="symbol">{user.email[0].toUpperCase()}</span>
          <div>
            <h2>个人账户</h2>
            <p className="secret-text">{user.email}</p>
          </div>
          <span className="badge green">
            <ShieldCheck />
            {user.admin ? '工作空间管理员' : '私人工作空间成员'}
          </span>
        </div>
        <div className="two-col">
          <form className="panel settings-card stack" onSubmit={password}>
            <div className="row">
              <span className="symbol">
                <LockKeyhole />
              </span>
              <div>
                <h2>修改登录密码</h2>
                <p>更新密码后，所有设备都需要重新登录。</p>
              </div>
            </div>
            <input type="hidden" name="email" autoComplete="username" value={user.email} />
            {['当前密码', '新密码', '确认新密码'].map((s, i) => (
              <label key={s} className="field">
                {s}
                <input
                  type="password"
                  required
                  minLength={i ? 8 : 1}
                  maxLength={256}
                  name={['password', 'next', 'repeat'][i]}
                  autoComplete={i ? 'new-password' : 'current-password'}
                  placeholder={['输入当前正在使用的登录密码', '至少 8 个字符', '再次输入新密码'][i]}
                />
                {i === 1 && <small>建议使用不与其他站点重复的独立密码。</small>}
              </label>
            ))}
            {user.totp && <CodeField />}
            {error && (
              <p className="warning" role="alert">
                {error}
              </p>
            )}
            <button disabled={busy} className="btn primary">
              <Check />
              更新密码并重新登录
            </button>
          </form>
          <div className="stack-lg">
            <section className="panel settings-card stack">
              <div className="row between">
                <span className="symbol">
                  <ShieldCheck />
                </span>
                <span className={'badge' + (user.totp ? ' green' : '')}>
                  {user.totp ? '已开启' : '未开启'}
                </span>
              </div>
              <h2>两步验证 (TOTP)</h2>
              <p>登录时校验身份验证器应用的 6 位动态验证码。每组验证码只能使用一次。</p>
              <button className="btn" onClick={() => setTotp(true)}>
                {user.totp ? '关闭' : '开启'}两步验证
              </button>
            </section>
            <section className="panel settings-card stack">
              <div className="row between wrap">
                <h3>ChatGPT 套餐</h3>
                {personal?.local && (
                  <span className="badge green">
                    {personal.remote ? '远程模式已启用' : '本机模式'}
                  </span>
                )}
              </div>
              <p>连接个人 ChatGPT 账号，管理授权、额度与套餐号池异常调度策略。</p>
              <fieldset
                className="plan-policy-group"
                disabled={savingPolicy || personal?.local === false}
              >
                <legend>套餐号池异常策略（遇 401 / 403 / 429）</legend>
                {planPoolPolicies.map((value) => {
                  const meta = planPoolPolicyMeta[value]
                  const active = activePolicy === value
                  return (
                    <label key={value} className={'plan-policy-option' + (active ? ' active' : '')}>
                      <input
                        type="radio"
                        name="planPolicy"
                        value={value}
                        checked={active}
                        onChange={() => void changePlanPolicy(value)}
                      />
                      <div>
                        <strong>{meta.label}</strong>
                        <small>{meta.detail}</small>
                      </div>
                    </label>
                  )
                })}
              </fieldset>
              {personal?.local === false && (
                <small className="muted">
                  当前远程部署未开启 <code>ROUTER_ALLOW_REMOTE_PLAN=1</code>，暂不可修改套餐策略。
                </small>
              )}
              <Link className="btn" to="/chatgpt">
                管理 ChatGPT 连接
              </Link>
            </section>
            {user.admin && (
              <section className="panel settings-card stack">
                <h3>注册激活码</h3>
                <p>每个 CDK 允许一位新用户在本实例注册，使用后自动失效。</p>
                <button className="btn" disabled={busy} onClick={generate}>
                  <Key />
                  生成一次性 CDK
                </button>
              </section>
            )}
            <section className="panel settings-card stack">
              <h3>隐私与数据安全边界</h3>
              {[
                '代理和上游凭据由服务端加密保存',
                '调度仅使用当前用户的账号',
                '常规用量记录不保存对话正文',
              ].map((s) => (
                <p key={s} className="row">
                  <Check className="accent" />
                  {s}
                </p>
              ))}
            </section>
          </div>
        </div>
      </div>
      {totp && <Totp key={String(user.totp)} close={() => setTotp(false)} />}
      {cdk && (
        <Modal
          title="一次性 CDK"
          description="激活码仅显示一次，请在关闭前妥善保存。"
          onClose={() => setCdk('')}
        >
          <div className="stack">
            <code className="secret-text">{cdk}</code>
            <CopyButton value={cdk} className="primary">
              复制激活码
            </CopyButton>
          </div>
        </Modal>
      )}
    </>
  )
}
