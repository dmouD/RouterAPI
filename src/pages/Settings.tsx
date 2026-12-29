import { useState, type FormEvent } from 'react'
import * as z from 'zod/mini'
import { Link } from 'react-router'
import { QRCodeSVG } from 'qrcode.react'
import { CircleCheck, CircleDot } from 'lucide-react'
import { AppearancePanel } from '../components/Appearance'
import { Choices, CopyButton, Modal, PageTitle } from '../components/ui'
import { usePlans } from '../components/usePlans'
import { useWorkspace } from '../components/Workspace'
import { message, post, secretValue, submit } from '../lib/api'
import {
  planPoolOrderMeta,
  planPoolPolicyMeta,
  updatePlanPoolOrder,
  updatePlanPoolPolicy,
} from '../lib/chatgpt'
import {
  planPoolOrders,
  planPoolPolicies,
  type PlanPoolOrder,
  type PlanPoolPolicy,
} from '../lib/workspace'
import '../styles/settings.css'

const settingsNames = [
  '账户与身份',
  '外观与主题',
  '账户安全',
  '套餐与调度',
  '邀请与 CDK',
  '隐私与数据',
]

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
    session,
    refresh,
    notify,
  } = useWorkspace()
  const { personal } = usePlans()
  const [group, setGroup] = useState(settingsNames[0])
  const [testingMail, setTestingMail] = useState(false)
  async function testSmtp() {
    if (testingMail) return
    setTestingMail(true)
    try {
      await submit('smtp/test', {})
      notify('测试邮件已发送至 ' + user.email)
    } catch (e) {
      notify(message(e), true)
    } finally {
      setTestingMail(false)
    }
  }
  const [totp, setTotp] = useState(false)
  const [cdk, setCdk] = useState('')
  const [busy, setBusy] = useState(false)
  const [savingPolicy, setSavingPolicy] = useState(false)
  const [pendingPolicy, setPendingPolicy] = useState<PlanPoolPolicy>()
  const [savingOrder, setSavingOrder] = useState(false)
  const [pendingOrder, setPendingOrder] = useState<PlanPoolOrder>()
  const [error, setError] = useState('')
  const activePolicy = pendingPolicy ?? user.planPolicy
  const activeOrder = pendingOrder ?? user.planOrder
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
  async function changePlanOrder(next: PlanPoolOrder) {
    if (savingOrder || next === activeOrder) return
    setPendingOrder(next)
    setSavingOrder(true)
    try {
      await updatePlanPoolOrder(next)
      await refresh(true)
      notify('已更新套餐号池分配方式：' + planPoolOrderMeta[next].label)
    } catch (e) {
      notify(message(e), true)
    } finally {
      setPendingOrder(undefined)
      setSavingOrder(false)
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
      <PageTitle title="个人设置" />
      <div className="settingsGrid">
        <div className="settings-nav">
          <Choices
            variant="settings"
            label="设置分组"
            items={settingsNames}
            value={group}
            change={setGroup}
          />
        </div>
        <div className="stack">
          <div className="between sub">
            <h2>{group}</h2>
          </div>

          {group === '账户与身份' && (
            <div className="list">
              <div className="record pref">
                <div>
                  <b>当前邮箱</b>
                  <small className="settings-desc secret-text">{user.email}</small>
                </div>
                <span className="status">
                  <i />
                  已登录
                </span>
              </div>
              <div className="record pref">
                <div>
                  <b>管理员身份</b>
                  <small className="settings-desc">
                    {user.admin
                      ? '工作空间管理员 · 可签发一次性 CDK、测试 SMTP 邮件并管理实例邀请'
                      : '私人工作空间成员 · 使用独立账号与配额'}
                  </small>
                </div>
              </div>
              <div className="record pref">
                <div>
                  <b>工作空间隔离</b>
                  <small className="settings-desc">
                    工作空间相互独立，账号、密钥、代理与用量数据隔离保存，调度仅使用当前用户的账号。
                  </small>
                </div>
              </div>
            </div>
          )}

          {group === '外观与主题' && <AppearancePanel />}

          {group === '账户安全' && (
            <>
              <div className="list">
                <div className="record pref">
                  <div>
                    <b>两步验证 (TOTP)</b>
                    <small className="settings-desc">
                      登录时校验身份验证器应用的 6 位动态验证码。每组验证码只能使用一次。
                    </small>
                  </div>
                  <div className="pref-actions">
                    <span className={user.totp ? 'status' : 'status off'}>
                      <i />
                      {user.totp ? '已开启' : '未开启'}
                    </span>
                    <button type="button" className="btn small" onClick={() => setTotp(true)}>
                      {user.totp ? '关闭' : '开启'}两步验证
                    </button>
                  </div>
                </div>
              </div>
              <form className="stack settings-section" onSubmit={password}>
                <div className="stack-sm">
                  <h3 className="settings-subtitle">修改登录密码</h3>
                  <small className="settings-muted">更新密码后，所有设备都需要重新登录。</small>
                </div>
                <input type="hidden" name="email" autoComplete="username" value={user.email} />
                <div className="formgrid">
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
                        placeholder={
                          ['输入当前正在使用的登录密码', '至少 8 个字符', '再次输入新密码'][i]
                        }
                      />
                      {i === 1 && <small>建议使用不与其他站点重复的独立密码。</small>}
                    </label>
                  ))}
                </div>
                {user.totp && <CodeField />}
                {error && (
                  <p className="warning" role="alert">
                    {error}
                  </p>
                )}
                <div className="end row">
                  <button disabled={busy} className="btn primary">
                    更新密码并重新登录
                  </button>
                </div>
              </form>
            </>
          )}

          {group === '套餐与调度' && (
            <>
              <div className="list">
                <div className="record pref">
                  <div>
                    <b>ChatGPT 套餐</b>
                    <small className="settings-desc">
                      连接个人 ChatGPT 账号，管理授权、额度与套餐号池调度策略。
                    </small>
                  </div>
                  <div className="pref-actions">
                    {personal?.local && (
                      <small className="settings-muted">
                        {personal.remote ? '远程模式已启用' : '本机模式'}
                      </small>
                    )}
                    <Link className="btn small" to="/chatgpt">
                      管理 ChatGPT 连接
                    </Link>
                  </div>
                </div>
              </div>
              <section className="stack settings-section" aria-labelledby="plan-order-title">
                <div className="stack-sm">
                  <h3 className="settings-subtitle" id="plan-order-title">
                    套餐号池分配方式
                  </h3>
                  <small className="settings-muted">
                    各套餐渠道默认按此顺序分配账号，选择后立即保存。可在
                    <Link to="/channels">渠道管理</Link>单独设置。
                  </small>
                </div>
                <div className="policies" role="group" aria-label="套餐号池分配方式">
                  {planPoolOrders.map((value) => {
                    const meta = planPoolOrderMeta[value]
                    const active = activeOrder === value
                    return (
                      <button
                        key={value}
                        type="button"
                        className="policy-option"
                        aria-pressed={active}
                        disabled={savingOrder || personal?.local === false}
                        onClick={() => void changePlanOrder(value)}
                      >
                        {active ? (
                          <CircleCheck size={17} aria-hidden="true" />
                        ) : (
                          <CircleDot size={17} aria-hidden="true" />
                        )}
                        <div>
                          <strong>{meta.label}</strong>
                          <small>{meta.detail}</small>
                        </div>
                      </button>
                    )
                  })}
                </div>
                {savingOrder && <small className="settings-muted">正在保存分配方式…</small>}
              </section>
              <section className="stack settings-section" aria-labelledby="plan-policy-title">
                <div className="stack-sm">
                  <h3 className="settings-subtitle" id="plan-policy-title">
                    套餐号池异常策略（遇 401 / 403 / 429）
                  </h3>
                  <small className="settings-muted">
                    此设置仅影响选择「沿用个人设置」的套餐渠道，选择后立即保存。
                  </small>
                </div>
                <div
                  className="policies"
                  role="group"
                  aria-label="套餐号池异常策略（遇 401 / 403 / 429）"
                >
                  {planPoolPolicies.map((value) => {
                    const meta = planPoolPolicyMeta[value]
                    const active = activePolicy === value
                    return (
                      <button
                        key={value}
                        type="button"
                        className="policy-option"
                        aria-pressed={active}
                        disabled={savingPolicy || personal?.local === false}
                        onClick={() => void changePlanPolicy(value)}
                      >
                        {active ? (
                          <CircleCheck size={17} aria-hidden="true" />
                        ) : (
                          <CircleDot size={17} aria-hidden="true" />
                        )}
                        <div>
                          <strong>{meta.label}</strong>
                          <small>{meta.detail}</small>
                        </div>
                      </button>
                    )
                  })}
                </div>
                <small className="settings-muted">
                  暂停后需手动恢复。已输出、流中断及超时不会重放。
                  {savingPolicy ? ' 正在保存策略…' : ''}
                </small>
                {personal?.local === false && (
                  <p className="note">
                    当前远程部署未开启 <code>ROUTER_ALLOW_REMOTE_PLAN=1</code>
                    ，暂不可修改套餐策略。
                  </p>
                )}
              </section>
            </>
          )}

          {group === '邀请与 CDK' && (
            <>
              <div className="list">
                <div className="record pref">
                  <div>
                    <b>邀请注册</b>
                    <small className="settings-desc">
                      通过专属邀请链接邀请成员注册，加入独立的工作空间。
                    </small>
                  </div>
                  <Link className="btn small" to="/invite">
                    查看邀请
                  </Link>
                </div>
                {user.admin && (
                  <div className="record pref">
                    <div>
                      <b>一次性 CDK</b>
                      <small className="settings-desc">
                        每个 CDK 允许一位新用户在本实例注册，使用后自动失效。
                      </small>
                    </div>
                    <button type="button" className="btn small" disabled={busy} onClick={generate}>
                      生成一次性 CDK
                    </button>
                  </div>
                )}
              </div>
              {user.admin && (
                <section className="stack settings-section">
                  <div className="between wrap">
                    <h3 className="settings-subtitle">SMTP 邮件服务</h3>
                    <span className={session.smtp ? 'status' : 'status off'}>
                      <i />
                      {session.smtp ? '已启用' : '未启用'}
                    </span>
                  </div>
                  <p className="smtp-copy">
                    {session.smtp
                      ? '已支持注册邮箱验证码与忘记密码重置。可通过环境变量或配置文件管理参数。'
                      : '未配置 SMTP。如需启用注册邮箱验证与找回密码，请在 config.toml / config.json 或环境变量中配置。'}
                  </p>
                  <small className="settings-muted secret-text">
                    测试邮件将发送至当前管理员邮箱：{user.email}
                  </small>
                  <div className="row">
                    <button
                      type="button"
                      className="btn"
                      disabled={!session.smtp || testingMail}
                      onClick={() => void testSmtp()}
                    >
                      {testingMail ? '发送中…' : '发送测试邮件至管理员邮箱'}
                    </button>
                  </div>
                </section>
              )}
            </>
          )}

          {group === '隐私与数据' && (
            <div className="list">
              <div className="record pref">
                <div>
                  <b>隐私与数据安全边界</b>
                  <small className="settings-desc">
                    以下安全边界由服务端强制执行，无需额外配置。
                  </small>
                </div>
                <span className="status">
                  <i />
                  已生效
                </span>
              </div>
              {[
                ['凭据加密保存', '代理和上游凭据由服务端加密保存'],
                ['独立调度边界', '调度仅使用当前用户的账号'],
                ['用量记录最小化', '常规用量记录不保存对话正文'],
                [
                  '浏览器本地偏好',
                  '仅保存配色、明暗模式、界面密度和动态效果，可在「外观与主题」中调整或恢复默认。',
                ],
              ].map(([title, detail]) => (
                <div className="record pref" key={title}>
                  <div>
                    <b>{title}</b>
                    <small className="settings-desc">{detail}</small>
                  </div>
                </div>
              ))}
            </div>
          )}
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
