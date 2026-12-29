import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import {
  ArrowRight,
  Check,
  ChevronRight,
  Info,
  KeyRound,
  MessageSquare,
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
import { PoolChange, PoolSummary } from '../components/PlanPool'
import { PlanQuality, checkLabel } from '../components/PlanQuality'
import { formatCheckTime } from '../lib/connection'
import { AccountDetails, Expiry } from '../components/AccountDetails'
import { AccountRoute } from '../components/AccountRoute'
import { describeOutlet, policyNames } from '../lib/outlet'
import { useWorkspace } from '../components/Workspace'
import {
  Confirm,
  Empty,
  Modal,
  LoadingBlock,
  LoadError,
  PageTitle,
  Refresh,
  Select,
  type Confirmation,
} from '../components/ui'
import * as z from 'zod/mini'
import { message, post, submit } from '../lib/api'
import { usePlans } from '../components/usePlans'
import { planOutlet, type PlanProfile } from '../lib/chatgpt'
import { chatCompatibility, planMembership, protocolNames } from '../lib/key-permissions'
import { resourceFull } from '../lib/quota-form'
import {
  defaultChannelId,
  channelAllowsOutlet,
  plans,
  type Account,
  type Line,
  type PlanPoolOrder,
} from '../lib/workspace'
import '../styles/resources.css'
import '../styles/accounts.css'

type Mode = 'manual' | 'auto'
const statuses = ['全部', '正常', '掉授权', '待处理', '已暂停'] as const
const tiers = ['全部套餐', 'ChatGPT', ...plans] as const
const statusTones: Record<string, string> = {
  正常: '',
  已暂停: ' off',
  待处理: ' warn',
  掉授权: ' warn',
}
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
  initialChannelId,
  replace,
  close,
}: {
  mode: Mode
  initialLineId?: string
  initialChannelId?: string
  replace?: Account
  close: () => void
}) {
  const { workspace: w, notify, refresh } = useWorkspace()
  const channels = w.channels.filter((c) => c.scope === 'api')
  const [channelId, setChannelId] = useState(
    replace?.channelId ?? initialChannelId ?? defaultChannelId('api'),
  )
  const channel = channels.find((c) => c.id === channelId)
  const protocol = channel && protocolNames[channel.protocol]
  const upstream = w.upstreams.find((u) => u.id === channel?.upstreamId)
  const available = !!channel?.enabled && !!upstream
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
  const full = !replace && resourceFull(w.user, 'accounts')
  const invalid =
    busy ||
    full ||
    !available ||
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
        selected = await post(
          'accounts/discover',
          { channelId, replace: replace?.id, lineId, token: token.trim() },
          discovered,
        )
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
        channelId,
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
      description="使用你有权使用的上游 API Key，经绑定的 ISP 连接所选渠道。不要输入网站密码或登录令牌。"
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
        {full && (
          <p role="alert" className="warning">
            API Key 账号名额已满，暂时无法新增。
          </p>
        )}
        {duplicate && (
          <div role="alert" className="warning">
            已有同名账号，请使用其他别名。
          </div>
        )}
        {replace?.backupLineId && (
          <p className="warning">重新接入成功后会清空该账号的备用线路，仅使用本次选定的 ISP。</p>
        )}
        <div className="field">
          所属渠道
          <Select
            label="所属渠道"
            value={channelId}
            disabled={!!replace || !!ticket || !!busy}
            onChange={(id) => {
              if (id === channelId) return
              setChannelId(id)
              setToken('')
              setModel('')
              setConsent(false)
              setError('')
            }}
            options={[
              ...(!channel ? [{ value: channelId, label: '渠道不可用', disabled: true }] : []),
              ...channels.map((c) => {
                const target = w.upstreams.find((u) => u.id === c.upstreamId)
                return {
                  value: c.id,
                  label:
                    c.name +
                    ' · ' +
                    protocolNames[c.protocol] +
                    (!c.enabled ? ' · 已停用' : !target ? ' · 未配置上游' : ''),
                  disabled: !c.enabled || !target,
                }
              }),
            ]}
          />
          {available ? (
            <small>
              上游为 {upstream.name}（{upstream.host}），使用 {protocol} 协议。
              {replace ? '重新授权将保留原渠道。' : '切换渠道会清空已填的凭据。'}
              {channel.outletPolicy === 'backup' &&
                '此渠道仅允许备用线路，保存后请设置并切换到备用线路。'}
            </small>
          ) : (
            <small className="warning" role="alert">
              此渠道不可用。请先在 <Link to="/channels">渠道管理</Link> 核对渠道状态和上游配置。
            </small>
          )}
        </div>
        {channel?.protocol === 'chat_completions' && <p className="warning">{chatCompatibility}</p>}
        <div className="grid-2">
          <div className="field">
            绑定 ISP
            <Select
              label="绑定 ISP"
              value={lineId}
              onChange={(id) => {
                setLineId(id)
                setConsent(false)
              }}
              disabled={!!ticket || !!busy}
              options={lines.map((l) => ({
                value: l.id,
                label: l.name + (l.id === w.lines[0]?.id ? '（默认）' : ''),
              }))}
            />
          </div>
          <div className="field">
            套餐标签（仅分类）
            <Select
              label="套餐标签"
              value={plan}
              onChange={(v) => {
                const nextPlan = plans.find((p) => p === v)
                if (nextPlan) setPlan(nextPlan)
              }}
              disabled={!!busy}
              options={plans}
            />
          </div>
        </div>
        {!ticket ? (
          <label className="field">
            上游 API Key
            <input
              type="password"
              autoComplete="new-password"
              value={token}
              disabled={!!busy || !available}
              onChange={(e) => {
                setToken(e.target.value)
                setConsent(false)
              }}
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
            <div className="field">
              质检模型
              {ticket ? (
                <Select
                  label="质检模型"
                  value={model}
                  onChange={(v) => {
                    setModel(v)
                    setConsent(false)
                  }}
                  disabled={!!busy}
                  options={ticket.models}
                />
              ) : (
                <input
                  aria-label="质检模型"
                  value={model}
                  onChange={(e) => {
                    setModel(e.target.value)
                    setConsent(false)
                  }}
                  disabled={!!busy}
                  required
                  placeholder={protocol ? '输入可用的 ' + protocol + ' 模型 ID' : '请先选择渠道'}
                />
              )}
              <small>
                {ticket
                  ? '从已授权的目录选择支持 ' + (protocol ?? '当前渠道') + ' 的模型，5 分钟内完成。'
                  : '依次检查凭据、读取模型目录并质检指定模型，通过后自动保存。'}
              </small>
            </div>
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

function PlanDetailDrawer({
  profile: p,
  remote,
  switching,
  poolOrder,
  close,
  onChat,
  onRoute,
  onQuality,
  onManagement,
  onPool,
  onPrioritize,
  onReauthorize,
}: {
  profile: PlanProfile
  remote: boolean
  switching: boolean
  poolOrder: PlanPoolOrder
  close: () => void
  onChat: (profile: PlanProfile) => void
  onRoute: (id: string) => void
  onQuality: (id: string) => void
  onManagement: (id: string) => void
  onPool: (change: { id: string; join: boolean }) => void
  onPrioritize: (profile: PlanProfile) => void
  onReauthorize: (profile: PlanProfile) => void
}) {
  const {
    workspace: { lines, channels },
  } = useWorkspace()
  const { channel, poolText, mayPrioritize } = planMembership(channels, p, poolOrder)
  const outlet = planOutlet(p, lines, remote)
  const check = p.checks?.[0]
  const st = planFilter(p, lines)
  const authText =
    p.status === 'ready' ? '主授权已连接' : p.status === 'signed_out' ? '主授权已退出' : '仅身份'
  const osText = p.management ? (p.management.nextAt ? '已连接' : '需重连') : '待授权'
  const checkText = check
    ? `${check.model} · ${checkLabel(check)} · ${formatCheckTime(check.checkedAt)} · ${check.duration} ms` +
      (p.checks && p.checks.length > 1 ? ` · 共 ${p.checks.length} 个模型` : '')
    : '尚未质检 · 确认后才会消耗套餐额度'
  const okCount = p.checks?.filter((c) => c.status === 200).length ?? 0

  return (
    <Modal
      title={p.label || p.email}
      description={`${p.email} · ChatGPT 套餐`}
      size="drawer"
      onClose={close}
    >
      <div className="between">
        <span className="muted">{p.pool ? '已加入套餐号池' : '未加入套餐号池'}</span>
        <span className={'status' + (statusTones[st] ?? '')}>
          <i />
          {st}
        </span>
      </div>
      <div className="list">
        {channel && (
          <div className="record pref">
            <div>
              <b>
                {channel.name}
                {!channel.enabled && ' · 已停用'}
              </b>
              <small>ChatGPT 套餐 · OpenAI 官方</small>
              {!outlet.issue && !channelAllowsOutlet(channel, p, lines) && (
                <small className="acct-warn-text">当前出口不符合本渠道要求</small>
              )}
            </div>
            <Link className="text-link" to="/channels">
              渠道管理
            </Link>
          </div>
        )}
        <div className="record pref">
          <div>
            <b>当前出口</b>
            <small>
              {(p.backupLineId ? '当前出口 · ' : '') + outlet.label}
              {outlet.summary ? ` · ${outlet.summary}` : ''}
            </small>
          </div>
          {p.lineId && (
            <button type="button" className="btn small" onClick={() => onRoute(p.id)}>
              主备设置
            </button>
          )}
        </div>
        <div className="record pref">
          <div>
            <b>模型质检</b>
            <small>{checkText}</small>
          </div>
          {p.status === 'ready' && (
            <button
              type="button"
              className="btn small"
              disabled={switching || !!outlet.issue}
              onClick={() => onQuality(p.id)}
            >
              模型质检
            </button>
          )}
        </div>
        <div className="record pref">
          <div>
            <b>模型目录</b>
            <small>{p.pool ? `${okCount} 个模型已通过质检` : '可用模型与授权范围'}</small>
          </div>
          <button
            type="button"
            className="btn small"
            disabled={p.status !== 'ready'}
            onClick={() => onQuality(p.id)}
          >
            查看模型
          </button>
        </div>
        <div className="record pref">
          <div>
            <b>主授权</b>
            <small>{authText}</small>
          </div>
          <button type="button" className="btn small" onClick={() => onReauthorize(p)}>
            重新授权
          </button>
        </div>
        <div className="record pref">
          <div>
            <b>OS OAuth</b>
            <small>{'OS OAuth ' + osText}</small>
          </div>
          {p.status !== 'signed_out' && (
            <button type="button" className="btn small" onClick={() => onManagement(p.id)}>
              {p.management ? '管理额度' : '管理授权'}
            </button>
          )}
        </div>
        <div className="record pref">
          <div>
            <b>Codex 额度</b>
            {p.management ? (
              <QuotaSummary value={p.management} />
            ) : (
              <small>额度未知 · 完成 OS OAuth 后可见</small>
            )}
          </div>
          <Link className="text-link" to="/chatgpt">
            查看套餐
          </Link>
        </div>
        <div className="record pref">
          <div>
            <b>套餐号池</b>
            <small>{poolText}</small>
          </div>
          <div className="row wrap end">
            {p.status === 'ready' && (!p.pool || !!p.pool.paused) && (
              <button
                type="button"
                className="btn small primary"
                disabled={!!outlet.issue || !p.checks?.some((c) => c.status === 200)}
                onClick={() => onPool({ id: p.id, join: true })}
              >
                {p.pool ? '恢复调度' : '加入套餐号池'}
              </button>
            )}
            {mayPrioritize && (
              <button
                type="button"
                className="btn small"
                disabled={switching}
                onClick={() => onPrioritize(p)}
              >
                设为优先
              </button>
            )}
            {p.pool && (
              <button
                type="button"
                className="btn small"
                onClick={() => onPool({ id: p.id, join: false })}
              >
                移出套餐号池
              </button>
            )}
          </div>
        </div>
      </div>
      {(outlet.issue || outlet.notice) && (
        <p className="warning">{outlet.issue || outlet.notice}</p>
      )}
      <div className="row wrap acct-drawer-foot">
        <button type="button" className="text-link" disabled={switching} onClick={() => onChat(p)}>
          {p.status === 'ready' ? '打开对话' : '管理连接'}{' '}
          <ArrowRight size={14} aria-hidden="true" />
        </button>
      </div>
    </Modal>
  )
}

export function Accounts() {
  const { workspace: w, perform, notify, routePending } = useWorkspace()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const initialChannelId = params.get('channel') ?? undefined
  const planChannelId =
    initialChannelId === undefined ? (params.get('planChannel') ?? undefined) : undefined
  const planChannel = w.channels.find((c) => c.scope === 'chatgpt' && c.id === planChannelId)
  const planSelection: Record<string, string> =
    planChannelId !== undefined ? { planChannel: planChannelId } : {}
  const [connecting, setConnecting] = useState<{ profile?: PlanProfile }>()
  const { personal, profiles, issue, retry, loading } = usePlans({ syncQuota: true })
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
  const detail = initialChannelId === undefined ? params.get('account') : null
  const account = w.accounts.find((a) => a.id === detail)
  const planDetail = initialChannelId === undefined && !detail ? params.get('profile') : null
  const detailProfile = profiles.find((p) => p.id === planDetail)
  const missingDetail =
    !routePending && ((detail && !account) || (planDetail && !loading && !issue && !detailProfile))
  const closeDetails = () => setParams(planSelection, { replace: true })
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
  const apiFull = resourceFull(w.user, 'accounts')
  const planFull = resourceFull(w.user, 'profiles')
  const ready = healthy && !apiFull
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
  const poolPolicy = personal?.poolPolicy ?? w.user.planPolicy
  const poolOrder = personal?.poolOrder ?? w.user.planOrder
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
  async function prioritize(profile: PlanProfile) {
    setSwitching(true)
    await perform('chatgpt/pool/prioritize', { id: profile.id }, '已设为优先主号')
    setSwitching(false)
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
  function requestPause(a: Account) {
    setPending({
      title: '暂停账号',
      description: `暂停「${a.name}」后，将不再分配新请求，已经发出的请求会继续执行。你可以随时恢复调度。`,
      confirm: '暂停',
      action: () => change(a, '已暂停'),
    })
  }
  function requestRemove(a: Account) {
    setPending({
      title: '移除账号',
      description: `将永久移除「${a.name}」，立即中断该账号正在进行的请求。已发送到上游的请求仍可能计费。ISP 线路和历史用量会保留。`,
      confirm: '移除',
      action: () => {
        if (detail) closeDetails()
        void perform('accounts/delete', { id: a.id }, '已移除账号')
      },
    })
  }
  async function verify(a: Account) {
    setTesting(a.id)
    await perform('accounts/check', { id: a.id, confirm: true }, '质检已通过，账号已恢复调度')
    setTesting('')
  }
  return (
    <div className="accounts-page">
      <PageTitle title="我的号池">
        <div className="row wrap account-create" data-tour="add">
          <button
            type="button"
            disabled={!ready}
            className="btn"
            onClick={() => setAdding({ mode: 'auto' })}
          >
            <Zap size={15} />
            一键自动上号
          </button>
          <button
            type="button"
            disabled={!ready}
            className="btn"
            onClick={() => setAdding({ mode: 'manual' })}
          >
            添加 API Key
          </button>
          <button
            type="button"
            disabled={!healthy || planFull}
            className="btn primary"
            onClick={() => setConnecting({})}
          >
            <Plus size={15} />
            添加账号
          </button>
        </div>
      </PageTitle>
      {missingDetail && (
        <div className="warning account-warning" role="alert">
          指定账号不可用，请重新选择。{' '}
          <button type="button" className="text-link" onClick={closeDetails}>
            返回号池
          </button>
        </div>
      )}
      {issue && total > 0 && (
        <LoadError issue={'未能读取个人连接，当前仅显示 API Key 账号。' + issue} retry={retry} />
      )}
      {apiFull && (
        <div className="warning account-warning" role="status">
          API Key 账号名额已满（{w.user.resourceUsage.accounts} / {w.user.quotas.accounts}）。
          {w.user.quotas.stackRewards ? (
            <>
              可通过 <Link to="/invite">邀请注册</Link> 获取更多名额。
            </>
          ) : (
            '如需增加名额，请联系管理员。'
          )}
        </div>
      )}
      {planFull && (
        <div className="warning account-warning" role="status">
          ChatGPT 账号名额已满（{w.user.resourceUsage.profiles} / {w.user.quotas.profiles}
          ）。仍可重新授权已有账号。
        </div>
      )}
      {!healthy && (total > 0 || issue || initialChannelId !== undefined) && (
        <div className="warning account-warning">
          <strong>尚无可用的专属网络出口</strong>请先前往 <Link to="/proxy">我的 ISP</Link>{' '}
          完成代理检测与保存，再绑定账号。
        </div>
      )}
      {personal?.local && <PoolSummary profiles={profiles} policy={poolPolicy} order={poolOrder} />}
      {planChannelId !== undefined && (
        <div className={planChannel?.enabled ? 'note' : 'warning'} role="status">
          {planChannel?.enabled
            ? '已预选套餐渠道「' +
              planChannel.name +
              '」。请完成授权和质检，点击账号的「加入套餐号池」确认。'
            : '指定套餐渠道不可用，请重新选择。'}{' '}
          <button className="text-link" onClick={() => setParams({}, { replace: true })}>
            取消预选
          </button>
        </div>
      )}
      <section className="stack filters" data-tour="filters">
        <div className="row wrap acct-filter-bar">
          <div className="searchbox">
            <Search size={15} aria-hidden="true" />
            <input
              type="search"
              aria-label="搜索账号"
              placeholder="搜索账号名称或邮箱"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <Select
            label="账号套餐"
            aria-label="账号套餐"
            value={tier}
            onChange={(v) => {
              const nextTier = tiers.find((item) => item === v)
              if (nextTier) setTier(nextTier)
            }}
            options={tiers}
          />
          <Select
            label="筛选 ISP"
            aria-label="筛选 ISP"
            value={line}
            onChange={setLine}
            options={[
              { value: '', label: '全部 ISP' },
              ...w.lines.map((l) => ({ value: l.id, label: l.name })),
            ]}
          />
          <button type="button" className="btn small" onClick={reset}>
            重置
          </button>
          <small className="acct-count muted">
            {loading ? (
              <span className="loading-label">正在读取…</span>
            ) : (
              `${list.length + personalList.length} / ${total} 个`
            )}
          </small>
          <Refresh />
        </div>
        <div className="railTabs under acct-status-tabs" role="group" aria-label="账号状态">
          {statuses.map((item, i) => (
            <button
              key={item}
              type="button"
              aria-pressed={status === item}
              onClick={() => setStatus(item)}
            >
              {item}{' '}
              <small>
                {loading
                  ? '…'
                  : i === 0
                    ? total
                    : w.accounts.filter((a) => a.status === item).length +
                      profiles.filter((p) => planFilter(p, w.lines) === item).length}
              </small>
            </button>
          ))}
        </div>
      </section>
      <section className="list account-list" aria-label="账号列表" data-tour="list">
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
                    type="button"
                    className={healthy ? 'btn primary' : 'btn'}
                    disabled={planFull}
                    onClick={() => setConnecting({})}
                  >
                    连接 ChatGPT 账号 <ArrowRight />
                  </button>
                </div>
              }
            >
              {planFull && apiFull
                ? '如需新增账号，请联系管理员调整配额。'
                : healthy
                  ? '连接本人的 ChatGPT 账号，或添加上游 API Key 并完成模型质检。'
                  : '请先在「我的 ISP」检测并保存一条可用线路，再连接账号。'}
            </Empty>
          </div>
        ) : !list.length && !personalList.length ? (
          <Empty
            title="没有符合条件的账号"
            icon={Search}
            action={
              <button type="button" className="btn" onClick={reset}>
                清空筛选
              </button>
            }
          />
        ) : (
          <>
            <div className="labels acct">
              <span>账号与套餐</span>
              <span>当前出口</span>
              <span className="model">模型与质检</span>
              <span>状态</span>
              <span />
            </div>
            {personalList.map((p) => {
              const outlet = planOutlet(p, w.lines, !!personal?.remote)
              const outParts = outlet.label.split(' · ')
              const outName = outParts.length > 2 ? outParts[1] : outlet.label
              const check = p.checks?.[0]
              const st = planFilter(p, w.lines)
              const { channel, poolText, mayPrioritize } = planMembership(w.channels, p, poolOrder)
              const authText =
                p.status === 'ready'
                  ? '主授权已连接'
                  : p.status === 'signed_out'
                    ? '主授权已退出'
                    : '仅身份'
              const osText = p.management ? (p.management.nextAt ? '已连接' : '需重连') : '待授权'
              const checkText = check
                ? `${check.model} · ${checkLabel(check)} · ${formatCheckTime(check.checkedAt)} · ${check.duration} ms` +
                  (p.checks && p.checks.length > 1 ? ` · 共 ${p.checks.length} 个模型` : '')
                : '尚未质检 · 确认后才会消耗套餐额度'
              return (
                <div
                  className="record acct resource-row plan-account"
                  key={p.id}
                  onClick={(e) => {
                    if (e.target instanceof Element && e.target.closest('button, a')) return
                    setParams({ ...planSelection, profile: p.id }, { replace: true })
                  }}
                >
                  <div className="identity">
                    <MessageSquare size={20} aria-hidden="true" />
                    <div>
                      <b>{p.email || p.label}</b>
                      <small>{p.label + ' · ' + poolText}</small>
                      <small>{authText + ' · OS OAuth ' + osText}</small>
                      {channel && (
                        <small>
                          {channel.name}
                          {!channel.enabled && ' · 已停用'}
                        </small>
                      )}
                    </div>
                  </div>
                  <span className="out">
                    {outName}
                    <small>当前出口 · {outlet.label}</small>
                    {(outlet.issue || outlet.notice) && (
                      <small className="acct-warn-text">{outlet.issue || outlet.notice}</small>
                    )}
                    {channel && !outlet.issue && !channelAllowsOutlet(channel, p, w.lines) && (
                      <small className="acct-warn-text">当前出口不符合本渠道要求</small>
                    )}
                  </span>
                  <span className="model">
                    {check
                      ? check.model
                      : p.pool
                        ? `${p.checks?.filter((c) => c.status === 200).length ?? 0} 个模型已通过质检`
                        : '未质检'}
                    <small>{checkText}</small>
                  </span>
                  <span className="acct-state">
                    <span className={'status' + (statusTones[st] ?? '')}>
                      <i />
                      {st}
                    </span>
                    <small>{policyNames[p.policy ?? 'primary']}</small>
                  </span>
                  <ChevronRight size={16} aria-hidden="true" className="acct-chevron" />
                  {p.management && <QuotaSummary value={p.management} />}
                  <div className="acct-actions">
                    <button
                      type="button"
                      className="acct-action"
                      disabled={switching}
                      onClick={() => void chat(p)}
                    >
                      {p.status === 'ready' ? '打开对话' : '管理连接'}
                    </button>
                    {p.status === 'ready' && (
                      <button
                        type="button"
                        className="acct-action"
                        disabled={switching || !!outlet.issue}
                        onClick={() => setQualityId(p.id)}
                      >
                        模型质检
                      </button>
                    )}
                    {p.status !== 'signed_out' && (
                      <button
                        type="button"
                        className="acct-action"
                        onClick={() => setManagementId(p.id)}
                      >
                        {p.management ? '管理额度' : '管理授权'}
                      </button>
                    )}
                    {p.status === 'ready' && (!p.pool || !!p.pool.paused) && (
                      <button
                        type="button"
                        className="acct-action"
                        disabled={!!outlet.issue || !p.checks?.some((c) => c.status === 200)}
                        onClick={() => setChangePool({ id: p.id, join: true })}
                      >
                        {p.pool ? '恢复调度' : '加入套餐号池'}
                      </button>
                    )}
                    {mayPrioritize && (
                      <button
                        type="button"
                        className="acct-action"
                        disabled={switching}
                        onClick={() => void prioritize(p)}
                      >
                        设为优先
                      </button>
                    )}
                    {p.pool && (
                      <button
                        type="button"
                        className="acct-action"
                        onClick={() => setChangePool({ id: p.id, join: false })}
                      >
                        移出套餐号池
                      </button>
                    )}
                    {p.lineId && (
                      <button
                        type="button"
                        className="acct-action"
                        onClick={() => setRouteId(p.id)}
                      >
                        线路管理
                      </button>
                    )}
                    <button
                      type="button"
                      className="acct-action"
                      onClick={() => setConnecting({ profile: p })}
                    >
                      重新授权
                    </button>
                  </div>
                </div>
              )
            })}
            {list.map((a) => {
              const outlet = describeOutlet(a, w.lines)
              const channel = w.channels.find((c) => c.id === a.channelId)
              const upstream = w.upstreams.find((u) => u.id === channel?.upstreamId)
              return (
                <div
                  className="record acct resource-row"
                  key={a.id}
                  onClick={(e) => {
                    if (e.target instanceof Element && e.target.closest('button, a')) return
                    setParams({ account: a.id }, { replace: true })
                  }}
                >
                  <div className="identity">
                    <KeyRound size={20} aria-hidden="true" />
                    <div>
                      <b>{a.name}</b>
                      <small>
                        {a.plan} · {a.models.length} 个模型
                        {channel && ' · ' + protocolNames[channel.protocol]}
                      </small>
                      <small>
                        {channel?.name ?? '渠道不可用'} · {upstream?.name ?? '未配置上游'}
                        {channel && !channel.enabled && ' · 已停用'}
                      </small>
                      <Expiry date={a.expires} />
                    </div>
                  </div>
                  <span className="out">
                    <span className="out-active">
                      {outlet.current ? `当前出口 · ${outlet.active}` : '未绑定线路'}
                    </span>
                    {a.backupLineId && <small>{outlet.summary}</small>}
                    {(outlet.issue || outlet.notice) && (
                      <small className="acct-warn-text">{outlet.issue || outlet.notice}</small>
                    )}
                    {channel && !outlet.issue && !channelAllowsOutlet(channel, a, w.lines) && (
                      <small className="acct-warn-text">当前出口不符合本渠道要求</small>
                    )}
                  </span>
                  <span className="model">
                    {a.probeModel}
                    <small>
                      {a.probeModel} 质检于 {new Date(a.checkedAt).toLocaleString('zh-CN')}
                    </small>
                    {a.reason && <small>{a.reason}</small>}
                    {a.cooldown > Date.now() && (
                      <small>暂时冷却至 {new Date(a.cooldown).toLocaleTimeString('zh-CN')}</small>
                    )}
                  </span>
                  <span className="acct-state">
                    <span className={'status' + (statusTones[a.status] ?? '')}>
                      <i />
                      {a.status}
                    </span>
                    <small>{policyNames[a.policy ?? 'primary']}</small>
                  </span>
                  <ChevronRight size={16} aria-hidden="true" className="acct-chevron" />
                  <div className="acct-actions">
                    <button
                      type="button"
                      className="acct-action"
                      onClick={() => setParams({ account: a.id }, { replace: true })}
                    >
                      详情与限额
                    </button>
                    <Link className="acct-action" to="/keys">
                      API 密钥
                    </Link>
                    <button
                      type="button"
                      className="acct-action"
                      disabled={!!testing}
                      onClick={() => setRouteId(a.id)}
                    >
                      线路管理
                    </button>
                    <button
                      type="button"
                      className="acct-action"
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
                      type="button"
                      className="acct-action"
                      disabled={!healthy || !!testing}
                      onClick={() => {
                        setReplace(a)
                        setAdding({ mode: 'manual' })
                      }}
                    >
                      重新授权
                    </button>
                    {a.status === '正常' || (a.status === '待处理' && a.cooldown > Date.now()) ? (
                      <button type="button" className="acct-action" onClick={() => requestPause(a)}>
                        暂停
                      </button>
                    ) : (
                      a.status === '已暂停' && (
                        <button
                          type="button"
                          className="acct-action"
                          onClick={() => change(a, '正常')}
                        >
                          恢复
                        </button>
                      )
                    )}
                    <button
                      type="button"
                      className="acct-icon-action"
                      aria-label={'移除账号 ' + a.name}
                      onClick={() => requestRemove(a)}
                    >
                      <Trash2 size={13} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )
            })}
          </>
        )}
      </section>
      <div className="row between wrap pool-info">
        <p className="muted row">
          <Info size={15} aria-hidden="true" />
          {personal?.remote
            ? '套餐号池使用专用套餐密钥调用（远程模式已开启），与 API Key 账号独立调度。'
            : '套餐号池仅限本机专用密钥调用，与 API Key 账号独立调度。'}
        </p>
        <Link className="text-link" to="/chatgpt">
          <MessagesSquare size={15} aria-hidden="true" />
          {personal?.remote ? '网页对话' : '本机对话'} <ArrowRight size={14} aria-hidden="true" />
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
          initialChannelId={planChannelId}
          remote={personal?.remote}
          close={(saved) => {
            setChangePool(undefined)
            if (saved && changePool.join && !poolProfile.pool && planChannelId !== undefined) {
              const next = new URLSearchParams(params)
              next.delete('planChannel')
              setParams(next, { replace: true })
            }
          }}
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
      {account && (
        <AccountDetails
          key={account.id}
          account={account}
          close={closeDetails}
          testing={testing === account.id}
          healthy={healthy}
          onRoute={() => setRouteId(account.id)}
          onReauthorize={() => {
            setReplace(account)
            setAdding({ mode: 'manual' })
          }}
          onVerify={() =>
            setPending({
              title: '重新质检',
              description: `将通过「${account.name}」调用一次 ${account.probeModel}，可能计费。成功后将恢复调度，失败时暂时退出调度。`,
              confirm: '确认质检',
              action: () => void verify(account),
            })
          }
          onChangeStatus={(s) => {
            if (s === '正常') change(account, '正常')
            else requestPause(account)
          }}
          onRemove={() => requestRemove(account)}
        />
      )}
      {detailProfile && (
        <PlanDetailDrawer
          profile={detailProfile}
          remote={!!personal?.remote}
          switching={switching}
          poolOrder={poolOrder}
          close={closeDetails}
          onChat={(p) => void chat(p)}
          onRoute={(id) => setRouteId(id)}
          onQuality={(id) => setQualityId(id)}
          onManagement={(id) => setManagementId(id)}
          onPool={setChangePool}
          onPrioritize={(p) => void prioritize(p)}
          onReauthorize={(p) => setConnecting({ profile: p })}
        />
      )}
      {(adding || (initialChannelId !== undefined && ready)) && (
        <AddAccount
          key={initialChannelId}
          mode={adding?.mode ?? 'manual'}
          initialLineId={adding?.initialLineId}
          initialChannelId={initialChannelId}
          replace={replace}
          close={() => {
            setAdding(undefined)
            setReplace(undefined)
            if (initialChannelId !== undefined) setParams({}, { replace: true })
            reset()
          }}
        />
      )}
      <Confirm value={pending} close={() => setPending(null)} />
    </div>
  )
}
