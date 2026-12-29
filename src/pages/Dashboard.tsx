import { useState } from 'react'
import { Link } from 'react-router'
import {
  ArrowRight,
  Check,
  ChevronDown,
  CirclePlay,
  Network,
  Users,
  type LucideIcon,
} from 'lucide-react'
import { usePlans } from '../components/usePlans'
import { ResourceMeter } from '../components/ResourceMeter'
import { resourceFull } from '../lib/quota-form'
import { planOutlet, type PlanProfile } from '../lib/chatgpt'
import { guideAccounts, planCatalog } from '../lib/key-permissions'
import {
  channelAllowsOutlet,
  keyModels,
  resourceKinds,
  resourceLabels,
  readySteps,
  selectOutlet,
  type Workspace,
} from '../lib/workspace'
import { useWorkspace } from '../components/Workspace'
import { Choices, LoadingBlock, LoadError, Refresh, TextLink, RouterArt } from '../components/ui'
import '../styles/dashboard.css'

const apiSteps = [
  ['配置专属 ISP', '验证网络出口', '/proxy'],
  ['接入账号', '填写 API Key', '/accounts'],
  ['模型质检', '验证模型可用性', '/accounts'],
  ['创建密钥', '签发工作空间密钥', '/keys'],
] as const

const planSteps = [
  ['授权 ChatGPT', '确认套餐权限', '/accounts'],
  ['模型质检', '验证模型可用性', '/accounts'],
  ['加入套餐号池', '选择套餐渠道', '/accounts'],
  ['创建套餐密钥', '授权渠道和模型', '/keys?scope=chatgpt'],
] as const

const scopeItems = ['API Key', '套餐 API'] as const
type GuideScope = (typeof scopeItems)[number]

const compact = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 2 })
const hourFormat = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

function formatCount(n: number) {
  return n >= 10000000 ? compact.format(n) : n.toLocaleString('zh-CN')
}

function planStatus(
  p: PlanProfile,
  workspace: Workspace,
  directory: ReturnType<typeof planCatalog>,
) {
  if (p.status === 'signed_out') return '已退出'
  if (p.status === 'identity') return '仅身份'
  if (planOutlet(p, workspace.lines).issue) return '请核对 ISP'
  if (!p.pool) return '未入池'
  if (p.pool.paused) return '调度暂停'
  if (!p.checks?.some((c) => c.status === 200)) return '待质检'
  const channel = workspace.channels.find(
    (c) => c.scope === 'chatgpt' && c.accountIds.includes(p.id),
  )
  if (!channel?.enabled) return '渠道不可用'
  if (directory.blocked.includes(channel)) return '渠道暂停'
  if (!channelAllowsOutlet(channel, p, workspace.lines)) return '出口不符'
  return directory.entries.some((entry) => entry.profile.id === p.id) ? '可用' : '无可用模型'
}

function statusTone(status: string) {
  if (status === '可用') return ''
  if (status === '已退出' || status === '已暂停') return ' off'
  return ' warn'
}

function SummaryEmpty({
  icon: Icon,
  title,
  detail,
}: {
  icon: LucideIcon
  title: string
  detail: string
}) {
  return (
    <div className="dash-empty">
      <Icon size={22} aria-hidden="true" />
      <div>
        <h3>{title}</h3>
        <p>{detail}</p>
      </div>
    </div>
  )
}

export function Dashboard() {
  const { workspace: w } = useWorkspace()
  const { profiles, personal, loading, issue, retry } = usePlans()
  const loadingSteps = loading && !w.accounts.length
  const plan = profiles.length > 0 && !w.accounts.length
  const total = w.accounts.length + profiles.length
  const policy = personal?.poolPolicy ?? w.user.planPolicy
  const directory = planCatalog(w, profiles, policy)
  const api = guideAccounts(w)
  const available = api.length + directory.entries.length
  const accounts = [
    ...profiles.slice(0, 5).map((p) => ({
      id: p.id,
      name: p.label,
      outlet: p.lineId
        ? (selectOutlet(p, w.lines)?.name ?? '线路不可用')
        : personal?.remote
          ? '服务器直连'
          : '本机直连',
      status: planStatus(p, w, directory),
    })),
    ...w.accounts.slice(0, Math.max(0, 5 - profiles.length)).map((a) => {
      const outlet = selectOutlet(a, w.lines)
      const channel = w.channels.find((c) => c.id === a.channelId)
      const status = () => {
        if (a.status !== '正常') return a.status
        if (!outlet) return '请核对 ISP'
        if (!channel?.enabled) return '渠道不可用'
        if (!channelAllowsOutlet(channel, a, w.lines)) return '出口不符'
        if (a.cooldown > Date.now()) return '冷却中'
        return api.some((account) => account.id === a.id) ? '可用' : '无可用模型'
      }
      return {
        id: a.id,
        name: a.name,
        outlet: outlet?.name ?? '线路不可用',
        status: status(),
      }
    }),
  ]
  const [scopeChoice, setScopeChoice] = useState<GuideScope | null>(null)
  const [fold, setFold] = useState(false)
  const scope: GuideScope = scopeChoice ?? (plan ? '套餐 API' : 'API Key')
  const planScope = scope === '套餐 API'
  const keysFull = resourceFull(w.user, 'keys')
  const steps = (planScope ? planSteps : apiSteps).map((step, index) =>
    keysFull && index === 3
      ? (['管理密钥', '已达密钥配额上限，可管理已有密钥', '/keys'] as const)
      : step,
  )
  const completed = planScope
    ? [
        profiles.some((p) => p.status === 'ready'),
        profiles.some((p) => p.status === 'ready' && p.checks?.some((c) => c.status === 200)),
        directory.entries.length > 0,
        w.keys.some(
          (k) => k.scope === 'chatgpt' && k.active && keyModels(w.channels, k).length > 0,
        ),
      ]
    : readySteps(w)
  const first = completed.indexOf(false)
  const guide = planScope ? '/guide?scope=chatgpt' : '/guide'
  const healthy = w.lines.filter((l) => l.healthy).length
  const reauth =
    w.accounts.some((a) => a.status === '掉授权') || profiles.some((p) => p.status === 'signed_out')
  const stats = [
    [
      '可调度账号',
      loading ? null : available,
      loading ? '正在读取号池…' : '共 ' + total + ' 个账号',
      '/accounts',
    ],
    [
      '今日请求',
      w.totals.todayRequests,
      '累计 ' + formatCount(w.totals.requests) + ' 次',
      '/usage',
    ],
    [
      '今日 Token',
      w.totals.todayTokens,
      '累计 ' + formatCount(w.totals.tokens) + ' Token',
      '/usage',
    ],
    [
      '已启用密钥',
      w.keys.filter((k) => k.active).length,
      '共 ' + w.keys.length + ' 把密钥',
      '/keys',
    ],
  ] as const

  const hourMs = 3_600_000
  const nowHour = new Date().setMinutes(0, 0, 0)
  const startHour = nowHour - 11 * hourMs
  const trend = Array.from({ length: 12 }, (_, i) => ({
    start: startHour + i * hourMs,
    count: 0,
    tokens: 0,
  }))
  for (const h of w.history) {
    const idx = Math.floor((h.time - startHour) / hourMs)
    if (idx >= 0 && idx < trend.length) {
      trend[idx].count += 1
      trend[idx].tokens += h.input + h.output
    }
  }
  const trendMax = Math.max(1, ...trend.map((t) => t.tokens))
  const trendCount = trend.reduce((sum, t) => sum + t.count, 0)

  return (
    <div className="dashboard">
      {issue && (
        <LoadError issue={'未能读取个人连接，当前只统计 API Key 账号。' + issue} retry={retry} />
      )}
      <section className="hero">
        <div>
          <h1>RouterAPI 工作台</h1>
          <p>
            {loadingSteps
              ? '正在读取账号和线路状态…'
              : `${healthy} 条线路可用，${available} 个账号可调度。${reauth ? '有账号需要重新授权。' : ''}`}
          </p>
          <div className="row wrap dash-actions">
            <Link className="btn primary" to={guide}>
              查看接入指南
              <ArrowRight size={16} aria-hidden="true" />
            </Link>
            <Link className="btn bare" to="/tutorial">
              <CirclePlay size={18} aria-hidden="true" />
              观看教程
            </Link>
          </div>
        </div>
        <div className="art">
          <RouterArt />
        </div>
      </section>

      <section className="progress ready" data-tour="ready" aria-label="接入就绪指引">
        <div className="between wrap progress-head">
          <h2>
            {planScope ? '套餐号池接入指引' : '工作空间就绪指引'}{' '}
            <small>{completed.filter(Boolean).length} / 4</small>
          </h2>
          <div className="row progress-tools">
            <Choices
              items={scopeItems}
              value={scope}
              change={(v) => setScopeChoice(v)}
              label="就绪指引类型"
            />
            <button
              type="button"
              className={'icon-button progress-fold' + (fold ? ' folded' : '')}
              aria-label={fold ? '展开步骤' : '收起步骤'}
              aria-expanded={!fold}
              onClick={() => setFold((f) => !f)}
            >
              <ChevronDown aria-hidden="true" />
            </button>
          </div>
        </div>
        {loadingSteps ? (
          <LoadingBlock label="正在加载接入指引…" layout="summary" />
        ) : (
          !fold && (
            <div className="flowsteps">
              {steps.map(([name, description, path], i) => (
                <Link
                  className={completed[i] ? 'complete' : ''}
                  aria-current={i === first ? 'step' : undefined}
                  to={!planScope && i === 1 && !w.lines.length ? '/proxy' : path}
                  key={name}
                  title={description}
                >
                  <i>{completed[i] ? <Check size={14} aria-label="已完成" /> : i + 1}</i>
                  <span>{name}</span>
                </Link>
              ))}
            </div>
          )
        )}
      </section>

      <section aria-labelledby="dash-overview">
        <div className="sub">
          <h2 id="dash-overview">运行概览</h2>
          <div className="row overview-actions">
            <TextLink to="/invite">邀请注册</TextLink>
            <Refresh />
          </div>
        </div>
        <div className="metrics stats">
          {stats.map(([label, value, caption, to]) => (
            <Link to={to} className="usage-stat" key={label}>
              <span>{label}</span>
              <strong key={value} title={value?.toLocaleString('zh-CN')}>
                {value === null ? '—' : formatCount(value)}
              </strong>
              <small>{caption}</small>
            </Link>
          ))}
        </div>
      </section>

      <div className="halves">
        <section>
          <div className="sub">
            <h2>账号池状态</h2>
            <TextLink to="/accounts">管理账号</TextLink>
          </div>
          {loading ? (
            <div className="list">
              <LoadingBlock label="正在加载账号池状态…" />
            </div>
          ) : total ? (
            <div className="list">
              {accounts.slice(0, 4).map((a) => (
                <Link className="record brief" to="/accounts" key={a.id}>
                  <b>{a.name}</b>
                  <span>{a.outlet}</span>
                  <span className={'status' + statusTone(a.status)}>
                    <i />
                    {a.status}
                  </span>
                </Link>
              ))}
            </div>
          ) : (
            <div className="list">
              {issue ? (
                <SummaryEmpty
                  icon={Users}
                  title="个人连接状态未知"
                  detail="当前没有已保存的 API Key 账号。"
                />
              ) : (
                <SummaryEmpty
                  icon={Users}
                  title="暂未接入账号"
                  detail={
                    personal?.local
                      ? '可添加上游 API Key 或连接个人 ChatGPT 套餐。'
                      : '添加上游 API Key 后，可在这里查看账号状态。'
                  }
                />
              )}
            </div>
          )}
          <p className="dash-meta">
            可调度账号{' '}
            <b>
              {loading ? '—' : available} / {total}
            </b>
          </p>
        </section>

        <section>
          <div className="sub">
            <h2>ISP 出口</h2>
            <TextLink to="/proxy">管理线路</TextLink>
          </div>
          {w.lines.length ? (
            <div className="list">
              {w.lines.slice(0, 4).map((l, i) => (
                <Link className="record brief" to="/proxy" key={l.id}>
                  <b>
                    {l.name}
                    {i === 0 && <em>默认</em>}
                  </b>
                  <span>{l.exitIp}</span>
                  <span className={'status' + (l.healthy ? '' : ' warn')}>
                    <i />
                    {l.healthy ? l.latency + ' ms' : '不可用'}
                  </span>
                </Link>
              ))}
            </div>
          ) : (
            <div className="list">
              <SummaryEmpty
                icon={Network}
                title="暂未配置 ISP"
                detail="保存线路后可查看出口 IP 和检测延迟。"
              />
            </div>
          )}
          <p className="dash-meta">
            可用线路{' '}
            <b>
              {healthy} / {w.lines.length}
            </b>
          </p>
        </section>
      </div>

      <section aria-labelledby="dash-quotas">
        <div className="sub">
          <h2 id="dash-quotas">我的资源配额</h2>
          <small>已用数量 / 上限，含已停用资源</small>
        </div>
        <div className="dash-quotas">
          {resourceKinds.map((kind) => (
            <div key={kind}>
              <span>{resourceLabels[kind]}</span>
              <ResourceMeter used={w.user.resourceUsage[kind]} limit={w.user.quotas[kind]} />
            </div>
          ))}
        </div>
        <p className="dash-meta">
          {w.user.quotas.stackRewards
            ? 'API Key 账号名额已计入邀请奖励 +' + w.user.quotas.reward + '。'
            : 'API Key 账号名额采用固定上限，未叠加邀请奖励。'}
          达到上限后仍可使用和管理已有资源。
        </p>
      </section>

      <section aria-labelledby="dash-trend">
        <div className="sub">
          <h2 id="dash-trend">请求趋势</h2>
          <TextLink to="/usage">查看使用记录</TextLink>
        </div>
        <div className="panel dash-trend">
          <div
            className="trend-bars"
            role="img"
            aria-label={`最近 12 小时请求趋势，共 ${trendCount} 次请求`}
          >
            {trend.map((t) => (
              <div
                className="trend-col"
                key={t.start}
                title={`${hourFormat.format(t.start)} · ${t.count} 次请求 · ${t.tokens.toLocaleString('zh-CN')} Token`}
              >
                <div className="trend-track" aria-hidden="true">
                  <div
                    className="trend-bar"
                    style={{
                      height: (t.tokens > 0 ? Math.max(4, (t.tokens / trendMax) * 100) : 0) + '%',
                    }}
                  />
                </div>
                <small>{hourFormat.format(t.start)}</small>
              </div>
            ))}
          </div>
          {!trendCount && <p className="trend-empty">最近 12 小时暂无请求记录</p>}
        </div>
      </section>
    </div>
  )
}
