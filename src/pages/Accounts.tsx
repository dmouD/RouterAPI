import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import {
  ArrowRight,
  Check,
  Info,
  KeyRound,
  MessagesSquare,
  Network,
  Plus,
  Search,
  Trash2,
  Users,
  Zap,
} from 'lucide-react'
import { ConnectChatGPT } from '../components/ConnectChatGPT'
import { PlanManagement } from '../components/PlanManagement'
import { QuotaSummary } from '../components/QuotaDetails'
import { PoolSummary, PoolChange } from '../components/PlanPool'
import { PlanQuality, checkLabel } from '../components/PlanQuality'
import { formatCheckTime } from '../lib/connection'
import { AccountDetails, Expiry } from '../components/AccountDetails'
import { AccountRoute } from '../components/AccountRoute'
import { describeOutlet } from '../lib/outlet'
import { useWorkspace } from '../components/Workspace'
import {
  Confirm,
  Empty,
  Modal,
  LoadingBlock,
  LoadError,
  PageTitle,
  Refresh,
  type Confirmation,
} from '../components/ui'
import * as z from 'zod/mini'
import { message, post, submit } from '../lib/api'
import { usePlans } from '../components/usePlans'
import { planOutlet, type PlanProfile } from '../lib/chatgpt'
import { plans, type Account, type Line } from '../lib/workspace'
import '../styles/resources.css'

type Mode = 'manual' | 'auto'
const statuses = ['全部', '正常', '掉授权', '待处理', '已暂停'] as const
const tiers = ['全部套餐', 'ChatGPT', ...plans] as const
function planFilter(profile: PlanProfile, lines: Line[]) {
  if (profile.pool?.paused) return '已暂停'
  if (profile.status === 'signed_out') return '掉授权'
  if (profile.status !== 'ready' || !profile.checks?.length || planOutlet(profile, lines).issue)
    return '待处理'
  return profile.checks.every((c) => c.status === 200) ? '正常' : '待处理'
}

const discovered = z.object({ ticket: z.string(), models: z.array(z.string()) })

function AddAccount({
  mode,
  initialLineId,
  replace,
  close,
}: {
  mode: Mode
  initialLineId?: string
  replace?: Account
  close: () => void
}) {
  const {
    workspace: w,
    session: { provider },
    notify,
    refresh,
  } = useWorkspace()
  const lines = w.lines.filter((l) => l.healthy)
  const [name, setName] = useState(replace?.name ?? `API 账号 ${w.accounts.length + 1}`)
  const [lineId, setLineId] = useState(
    lines.find((l) => l.id === (replace?.lineId ?? initialLineId))?.id ?? lines[0]?.id,
  )
  const [plan, setPlan] = useState<Account['plan']>(replace?.plan ?? 'API')
  const [token, setToken] = useState('')
  const [model, setModel] = useState(replace?.probeModel ?? '')
  const [ticket, setTicket] = useState<z.infer<typeof discovered>>()
  const [consent, setConsent] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const duplicate = w.accounts.some((a) => a.id !== replace?.id && a.name === name.trim())
  const auto = mode === 'auto'
  const paid = !!ticket || auto
  const invalid =
    busy ||
    !name.trim() ||
    duplicate ||
    !lines.some((l) => l.id === lineId) ||
    (!ticket && !token.trim()) ||
    (paid && (!consent || !model.trim()))
  async function next() {
    if (invalid) return
    setError('')
    try {
      let selected = ticket
      if (!selected) {
        setBusy('正在读取模型目录…')
        selected = await post('accounts/discover', { lineId, token: token.trim() }, discovered)
        setToken('')
        setTicket(selected)
        const valid = selected.models.includes(model.trim())
        const recommended =
          selected.models.find((m) => /^gpt-[0-9].*mini$/.test(m)) ??
          selected.models.find((m) => /^gpt-/.test(m)) ??
          selected.models[0]
        if (!valid) setModel(recommended)
        if (!auto || !valid) {
          if (auto) setError('指定模型不在此账号目录中。请从已读取的目录重新选择并确认质检。')
          setConsent(false)
          return
        }
      }
      setBusy('正在进行模型质检…')
      await submit('accounts/create', {
        ticket: selected.ticket,
        name: name.trim(),
        model: model.trim(),
        plan,
        confirm: true,
        replace: replace?.id,
      })
      await refresh(true)
      close()
      notify(replace ? '已更新授权和线路绑定' : '上游账号已通过模型质检')
    } catch (e) {
      setError(message(e))
      setTicket(undefined)
      setConsent(false)
      await refresh()
    } finally {
      setBusy('')
    }
  }
  return (
    <Modal
      title={replace ? '重新授权' : auto ? '一键自动上号' : '添加账号'}
      description={`使用你有权使用的上游 API Key，经绑定的 ISP 连接 ${provider}。不要输入网站密码或登录令牌。`}
      onClose={() => {
        if (!busy) close()
      }}
    >
      <form
        className="stack"
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault()
          void next()
        }}
      >
        <label className="field">
          账号名称
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={64}
            required
            data-focus
            disabled={!!busy}
          />
        </label>
        {duplicate && (
          <div role="alert" className="warning">
            已有同名账号，请使用其他别名。
          </div>
        )}
        {replace?.backupLineId && (
          <p className="warning">重新接入成功后会清空该账号的备用线路，仅使用本次选定的 ISP。</p>
        )}
        <div className="grid-2">
          <label className="field">
            绑定 ISP
            <select
              value={lineId}
              onChange={(e) => setLineId(e.target.value)}
              disabled={!!ticket || !!busy}
            >
              {lines.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                  {l.id === w.lines[0]?.id ? '（默认）' : ''}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            套餐标签（仅分类）
            <select
              value={plan}
              onChange={(e) => setPlan(plans[e.target.selectedIndex])}
              disabled={!!busy}
            >
              {plans.map((p) => (
                <option key={p}>{p}</option>
              ))}
            </select>
          </label>
        </div>
        {!ticket ? (
          <label className="field">
            上游 API Key
            <input
              type="password"
              autoComplete="new-password"
              value={token}
              disabled={!!busy}
              onChange={(e) => setToken(e.target.value)}
              required
              minLength={8}
              maxLength={4096}
              placeholder="由上游平台签发的 API Key"
            />
            <small>保存后由服务端加密保管。上游 API 用量独立计费。</small>
          </label>
        ) : (
          <div className="row between wrap">
            <span className="badge green">
              <Check />
              已读取 {ticket.models.length} 个模型
            </span>
            <button
              className="text-link"
              type="button"
              disabled={!!busy}
              onClick={() => {
                setTicket(undefined)
                setConsent(false)
                setError('')
              }}
            >
              更换凭据或线路
            </button>
          </div>
        )}
        {paid && (
          <>
            <label className="field">
              质检模型
              {ticket ? (
                <select
                  value={model}
                  onChange={(e) => {
                    setModel(e.target.value)
                    setConsent(false)
                  }}
                  disabled={!!busy}
                >
                  {ticket.models.map((m) => (
                    <option key={m}>{m}</option>
                  ))}
                </select>
              ) : (
                <input
                  value={model}
                  onChange={(e) => {
                    setModel(e.target.value)
                    setConsent(false)
                  }}
                  disabled={!!busy}
                  required
                  placeholder="输入有权限调用的 Responses 模型 ID"
                />
              )}
              <small>
                {ticket
                  ? '从已授权的目录选择支持 Responses 的模型，5 分钟内完成。'
                  : '依次检查凭据、读取模型目录并质检指定模型，通过后自动保存。'}
              </small>
            </label>
            <label className="consent">
              <input
                type="checkbox"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
                disabled={!!busy}
              />
              我同意发起一次可能计费的模型质检。{replace ? '通过后将替换原凭据并恢复调度。' : ''}
            </label>
          </>
        )}
        {error && (
          <p role="alert" className="warning">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" className="btn" disabled={!!busy} onClick={close}>
            取消
          </button>
          <button className="btn primary" disabled={!!invalid} aria-busy={!!busy}>
            {busy || (ticket ? '质检并保存' : auto ? '一键授权并质检' : '验证并读取模型')}
            <ArrowRight />
          </button>
        </div>
      </form>
    </Modal>
  )
}
export function Accounts() {
  const { workspace: w, perform, notify } = useWorkspace()
  const navigate = useNavigate()
  const [connecting, setConnecting] = useState<{ profile?: PlanProfile }>()
  const { personal, profiles, issue, retry, loading } = usePlans()
  const [switching, setSwitching] = useState(false)
  const total = w.accounts.length + profiles.length
  const [managementId, setManagementId] = useState('')
  const management = profiles.find((p) => p.id === managementId)
  const [changePool, setChangePool] = useState<{ id: string; join: boolean }>()
  const poolProfile = profiles.find((p) => p.id === changePool?.id)
  const [qualityId, setQualityId] = useState('')
  const quality = profiles.find((p) => p.id === qualityId)
  const [replace, setReplace] = useState<Account>()
  const [testing, setTesting] = useState('')
  const [detail, setDetail] = useState('')
  const account = w.accounts.find((a) => a.id === detail)
  const [routeId, setRouteId] = useState('')
  const routing =
    w.accounts.find((a) => a.id === routeId) ?? profiles.find((p) => p.id === routeId && p.lineId)
  const [adding, setAdding] = useState<{ mode: Mode; initialLineId?: string }>()
  const [pending, setPending] = useState<Confirmation | null>(null)
  const [query, setQuery] = useState('')
  const [tier, setTier] = useState<(typeof tiers)[number]>('全部套餐')
  const [status, setStatus] = useState<(typeof statuses)[number]>('全部')
  const [line, setLine] = useState('')
  const healthy = w.lines.some((l) => l.healthy)
  const ready = healthy && w.accounts.length < w.user.limit
  const list = w.accounts.filter(
    (a) =>
      a.name.toLowerCase().includes(query.toLowerCase().trim()) &&
      (status === '全部' || a.status === status) &&
      (tier === '全部套餐' || a.plan === tier) &&
      (!line || a.lineId === line || a.backupLineId === line),
  )
  const personalList = profiles.filter(
    (p) =>
      (p.email + ' ' + p.label).toLowerCase().includes(query.trim().toLowerCase()) &&
      (status === '全部' || status === planFilter(p, w.lines)) &&
      (tier === '全部套餐' || tier === 'ChatGPT') &&
      (!line || p.lineId === line || p.backupLineId === line),
  )
  async function chat(profile: PlanProfile) {
    setSwitching(true)
    try {
      await submit('chatgpt/select', { id: profile.id })
      navigate('/chatgpt')
    } catch (e) {
      notify(message(e), true)
    } finally {
      setSwitching(false)
    }
  }
  function reset() {
    setQuery('')
    setTier('全部套餐')
    setStatus('全部')
    setLine('')
  }
  function change(a: Account, status: Account['status']) {
    void perform(
      status === '正常' ? 'accounts/resume' : 'accounts/pause',
      { id: a.id },
      status === '正常' ? '账号已恢复调度' : '账号已暂停',
    )
  }
  async function verify(a: Account) {
    setTesting(a.id)
    await perform('accounts/check', { id: a.id, confirm: true }, '质检已通过，账号已恢复调度')
    setTesting('')
  }
  return (
    <>
      <PageTitle
        icon={Users}
        eyebrow="PRIVATE ACCOUNT POOL"
        title="我的号池"
        description={`管理 ChatGPT 和 API Key。API 名额已用 ${w.accounts.length}/${w.user.limit}。`}
      >
        <div className="row wrap account-create" data-tour="add">
          <button disabled={!ready} className="btn" onClick={() => setAdding({ mode: 'auto' })}>
            <Zap />
            一键自动上号
          </button>
          <button disabled={!ready} className="btn" onClick={() => setAdding({ mode: 'manual' })}>
            <KeyRound />
            添加 API Key
          </button>
          <button disabled={!healthy} className="btn primary" onClick={() => setConnecting({})}>
            <Plus />
            添加账号
          </button>
        </div>
      </PageTitle>
      {issue && total > 0 && (
        <LoadError issue={'未能读取个人连接，当前仅显示 API Key 账号。' + issue} retry={retry} />
      )}
      {healthy && !ready && (
        <div className="warning account-warning">
          账号名额已满，可通过 <Link to="/invite">邀请注册</Link> 获取更多名额。
        </div>
      )}
      {!healthy && (total > 0 || issue) && (
        <div className="warning account-warning">
          <strong>尚无可用的专属网络出口</strong>请先前往 <Link to="/proxy">我的 ISP</Link>{' '}
          完成代理检测与保存，再绑定账号。
        </div>
      )}
      {personal?.local && (
        <PoolSummary
          profiles={profiles}
          remote={personal.remote}
          policy={personal.poolPolicy ?? w.user.planPolicy}
        />
      )}
      <div className="panel account-table">
        <div className="account-filters" data-tour="filters">
          <div className="account-controls">
            <div className="account-search">
              <Search />
              <input
                type="search"
                aria-label="搜索账号"
                placeholder="搜索账号名称或邮箱"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <select
              aria-label="账号套餐"
              value={tier}
              onChange={(e) => setTier(tiers[e.currentTarget.selectedIndex])}
            >
              {tiers.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
            <select value={line} aria-label="筛选 ISP" onChange={(e) => setLine(e.target.value)}>
              <option value="">全部 ISP</option>
              {w.lines.map((l) => (
                <option value={l.id} key={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
            <div className="row muted account-count">
              {loading ? (
                <span className="loading-label">正在读取…</span>
              ) : (
                <span>
                  {list.length + personalList.length} / {total} 个账号
                </span>
              )}
              <Refresh />
            </div>
          </div>
          <div className="statuses" role="group" aria-label="账号状态">
            {statuses.map((item, i) => (
              <button key={item} aria-pressed={status === item} onClick={() => setStatus(item)}>
                {item}
                <b>
                  {loading
                    ? '…'
                    : i === 0
                      ? total
                      : w.accounts.filter((a) => a.status === item).length +
                        profiles.filter((p) => planFilter(p, w.lines) === item).length}
                </b>
              </button>
            ))}
          </div>
        </div>
        <section className="account-list" aria-label="账号列表" data-tour="list">
          {loading && !list.length ? (
            <LoadingBlock label="正在读取个人连接…" />
          ) : issue && !total ? (
            <LoadError issue={'未能读取个人连接。' + issue} retry={retry} />
          ) : !total ? (
            <div className="resource-start">
              <Empty
                title="你的私人池，等待第一个账号"
                icon={Users}
                action={
                  <div className="row wrap">
                    {!healthy && (
                      <Link to="/proxy" className="btn primary">
                        <Network /> 前往我的 ISP
                      </Link>
                    )}
                    <button
                      className={healthy ? 'btn primary' : 'btn'}
                      onClick={() => setConnecting({})}
                    >
                      连接 ChatGPT 账号 <ArrowRight />
                    </button>
                  </div>
                }
              >
                {healthy
                  ? '连接本机 ChatGPT 账号，或添加上游 API Key 并完成模型质检。'
                  : '请先在「我的 ISP」检测并保存一条可用线路，再连接账号。'}
              </Empty>
            </div>
          ) : !list.length && !personalList.length ? (
            <Empty
              title="没有符合条件的账号"
              icon={Search}
              action={
                <button className="btn" onClick={reset}>
                  清空筛选
                </button>
              }
            />
          ) : (
            <>
              {personalList.map((p) => {
                const outlet = planOutlet(p, w.lines, !!personal?.remote)
                const check = p.checks?.[0]
                return (
                  <div className="resource-row plan-account" key={p.id}>
                    <div className="plan-account-info account-summary">
                      <div className="row wrap account-identity">
                        <span className="symbol">
                          <MessagesSquare />
                        </span>
                        <b>{p.email || p.label}</b>
                        <span className="badge">ChatGPT</span>
                        <span className={'badge' + (p.status === 'ready' ? ' green' : '')}>
                          {p.status === 'ready'
                            ? '主授权已连接'
                            : p.status === 'signed_out'
                              ? '主授权已退出'
                              : '仅身份'}
                        </span>
                        <span className={'badge' + (p.management?.nextAt ? ' green' : '')}>
                          OS OAuth{' '}
                          {p.management ? (p.management.nextAt ? '已连接' : '需重连') : '待授权'}
                        </span>
                        {p.pool && (
                          <span
                            className={'badge' + (p.pool.paused || outlet.issue ? '' : ' green')}
                          >
                            {p.pool.paused ? '调度暂停' : '已加入套餐号池'}
                          </span>
                        )}
                      </div>
                      <small>
                        {p.label} · {p.backupLineId ? '当前出口 · ' : ''}
                        {outlet.label} ·{' '}
                        {p.pool
                          ? '套餐 API · ' +
                            (p.checks?.filter((c) => c.status === 200).length ?? 0) +
                            ' 个模型'
                          : '未加入套餐号池'}
                      </small>
                      {outlet.summary && <small>{outlet.summary}</small>}
                      {p.management && <QuotaSummary value={p.management} />}
                      {p.status === 'ready' && (
                        <small>
                          {check ? (
                            <>
                              {check.model} · {checkLabel(check)} ·{' '}
                              {formatCheckTime(check.checkedAt)} · {check.duration} ms
                              {p.checks &&
                                p.checks.length > 1 &&
                                ' · 共 ' + p.checks.length + ' 个模型'}
                            </>
                          ) : (
                            '尚未质检 · 确认后才会消耗套餐额度'
                          )}
                        </small>
                      )}
                      {(outlet.issue || outlet.notice) && (
                        <small className="warning">{outlet.issue || outlet.notice}</small>
                      )}
                    </div>
                    <div className="account-actions plan-account-actions">
                      <div className="row wrap">
                        <button
                          className="btn small resource-open"
                          disabled={switching}
                          onClick={() => void chat(p)}
                        >
                          {p.status === 'ready' ? '打开对话' : '管理连接'} <ArrowRight />
                        </button>
                        {p.status === 'ready' && (
                          <button
                            className="btn small"
                            disabled={switching || !!outlet.issue}
                            onClick={() => setQualityId(p.id)}
                          >
                            模型质检
                          </button>
                        )}
                        {p.status !== 'signed_out' && (
                          <button className="btn small" onClick={() => setManagementId(p.id)}>
                            {p.management ? '管理额度' : '管理授权'}
                          </button>
                        )}
                      </div>
                      <div className="row wrap account-more">
                        {p.status === 'ready' && (!p.pool || !!p.pool.paused) && (
                          <button
                            className="btn small primary"
                            disabled={!!outlet.issue || !p.checks?.some((c) => c.status === 200)}
                            onClick={() => setChangePool({ id: p.id, join: true })}
                          >
                            {p.pool ? '恢复调度' : '加入套餐号池'}
                          </button>
                        )}
                        {p.pool && (
                          <button
                            className="btn small"
                            onClick={() => setChangePool({ id: p.id, join: false })}
                          >
                            移出套餐号池
                          </button>
                        )}
                        {p.lineId && (
                          <button className="btn small" onClick={() => setRouteId(p.id)}>
                            线路管理
                          </button>
                        )}
                        <button className="btn small" onClick={() => setConnecting({ profile: p })}>
                          重新授权
                        </button>
                      </div>
                    </div>
                  </div>
                )
              })}
              {list.map((a) => {
                const outlet = describeOutlet(a, w.lines)
                return (
                  <div className="resource-row" key={a.id}>
                    <div className="account-summary">
                      <div className="row wrap account-identity">
                        <span className="symbol">
                          <KeyRound />
                        </span>
                        <b>{a.name}</b>
                        <span className="badge">{a.plan}</span>
                        <span className={'badge ' + (a.status === '正常' ? 'green' : '')}>
                          {a.status}
                        </span>
                      </div>
                      <small>当前出口 · {outlet.active}</small>
                      <small>
                        {a.models.length} 个模型 · {a.probeModel} 质检于{' '}
                        {new Date(a.checkedAt).toLocaleString('zh-CN')}
                      </small>
                      {(a.backupLineId || outlet.issue) && <small>{outlet.summary}</small>}
                      <Expiry date={a.expires} />
                      {a.reason && <small>{a.reason}</small>}
                      {(outlet.issue || outlet.notice) && (
                        <small className="warning">{outlet.issue || outlet.notice}</small>
                      )}
                      {a.cooldown > Date.now() && (
                        <small>暂时冷却至 {new Date(a.cooldown).toLocaleTimeString('zh-CN')}</small>
                      )}
                    </div>
                    <div className="account-actions">
                      <div className="row wrap">
                        <Link className="btn small resource-open" to="/keys">
                          API 密钥
                          <ArrowRight />
                        </Link>
                        <button className="btn small" onClick={() => setDetail(a.id)}>
                          详情与限额
                        </button>
                        <button
                          className="btn small"
                          disabled={!!testing}
                          onClick={() => setRouteId(a.id)}
                        >
                          线路管理
                        </button>
                      </div>
                      <div className="row wrap account-more">
                        <button
                          className="btn small"
                          disabled={!!testing || a.cooldown > Date.now() || !!outlet.issue}
                          onClick={() =>
                            setPending({
                              title: '重新质检',
                              description: `将通过「${a.name}」调用一次 ${a.probeModel}，可能计费。成功后将恢复调度，失败时暂时退出调度。`,
                              confirm: '确认质检',
                              action: () => void verify(a),
                            })
                          }
                        >
                          {testing === a.id ? '质检中…' : '重新质检'}
                        </button>
                        <button
                          className="btn small"
                          disabled={!healthy || !!testing}
                          onClick={() => {
                            setReplace(a)
                            setAdding({ mode: 'manual' })
                          }}
                        >
                          重新授权
                        </button>
                        {a.status === '正常' ||
                        (a.status === '待处理' && a.cooldown > Date.now()) ? (
                          <button
                            className="btn small"
                            onClick={() =>
                              setPending({
                                title: '暂停账号',
                                description: `暂停「${a.name}」后，该账号将暂时退出模型调度。`,
                                confirm: '暂停',
                                action: () => change(a, '已暂停'),
                              })
                            }
                          >
                            暂停
                          </button>
                        ) : (
                          a.status === '已暂停' && (
                            <button className="btn small" onClick={() => change(a, '正常')}>
                              恢复
                            </button>
                          )
                        )}
                        <button
                          className="icon-button"
                          aria-label={'移除账号 ' + a.name}
                          onClick={() =>
                            setPending({
                              title: '移除账号',
                              description: `「${a.name}」将从号池永久移除，其绑定的 ISP 会保留。`,
                              confirm: '移除',
                              action: () =>
                                void perform('accounts/delete', { id: a.id }, '已移除账号'),
                            })
                          }
                        >
                          <Trash2 />
                        </button>
                      </div>
                    </div>
                  </div>
                )
              })}
            </>
          )}
        </section>
      </div>
      <div className="row between wrap pool-info">
        <p className="muted row">
          <Info />
          {personal?.remote
            ? '套餐号池使用专用套餐密钥调用（远程模式已开启），与 API Key 账号独立调度。'
            : '套餐号池仅限本机专用密钥调用，与 API Key 账号独立调度。'}
        </p>
        <Link className="text-link" to="/chatgpt">
          <MessagesSquare />
          {personal?.remote ? '网页对话' : '本机对话'} <ArrowRight />
        </Link>
      </div>
      {connecting && (
        <ConnectChatGPT
          local={personal?.local}
          remote={personal?.remote}
          profile={connecting.profile}
          addApiKey={
            ready && !connecting.profile
              ? (initialLineId) => setAdding({ mode: 'manual', initialLineId })
              : undefined
          }
          close={() => {
            setConnecting(undefined)
            reset()
          }}
        />
      )}
      {management && (
        <Modal
          title="OS OAuth 管理授权"
          description={management.label + ' · ' + management.email}
          onClose={() => setManagementId('')}
        >
          <PlanManagement
            key={management.id}
            id={management.id}
            email={management.email}
            current={management.management}
            remote={personal?.remote}
            close={() => setManagementId('')}
          />
        </Modal>
      )}
      {poolProfile && changePool && (
        <PoolChange
          profile={poolProfile}
          join={changePool.join}
          remote={personal?.remote}
          close={() => setChangePool(undefined)}
        />
      )}
      {quality && <PlanQuality key={quality.id} profile={quality} close={() => setQualityId('')} />}
      {routing && (
        <AccountRoute
          key={[
            routing.id,
            routing.lineId,
            routing.backupLineId,
            routing.backupExitIp,
            routing.policy,
          ].join('/')}
          account={routing}
          close={() => setRouteId('')}
          reauthorize={(profile) => {
            setRouteId('')
            setConnecting({ profile })
          }}
        />
      )}
      {account && <AccountDetails account={account} close={() => setDetail('')} />}
      {adding && (
        <AddAccount
          mode={adding.mode}
          initialLineId={adding.initialLineId}
          replace={replace}
          close={() => {
            setAdding(undefined)
            setReplace(undefined)
            reset()
          }}
        />
      )}
      <Confirm value={pending} close={() => setPending(null)} />
    </>
  )
}
