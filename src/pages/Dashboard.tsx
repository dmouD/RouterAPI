import { Link } from 'react-router'
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronRight,
  CirclePlay,
  Globe2,
  KeyRound,
  Layers3,
  Network,
  ContactRound,
  Users,
  UserPlus,
  Zap,
  type LucideIcon,
} from 'lucide-react'
import { usePlans } from '../components/usePlans'
import { planOutlet, poolModels, type PlanProfile } from '../lib/chatgpt'
import { availableAccounts, readySteps, selectOutlet, type Line } from '../lib/workspace'
import { useWorkspace } from '../components/Workspace'
import { LoadingBlock, LoadError, Refresh, TextLink } from '../components/ui'
import router from '../router.svg'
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
  ['加入套餐号池', '开启本机调度', '/accounts'],
  ['创建套餐密钥', '用于本机调用', '/keys?scope=chatgpt'],
] as const

const compact = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 2 })

function formatCount(n: number) {
  return n >= 10000000 ? compact.format(n) : n.toLocaleString('zh-CN')
}

function planStatus(p: PlanProfile, lines: Line[], paused: boolean) {
  if (p.status === 'signed_out') return '已退出'
  if (p.status === 'identity') return '仅身份'
  if (planOutlet(p, lines).issue) return '请核对 ISP'
  if (!p.pool) return '未入池'
  if (p.pool.paused) return '调度暂停'
  if (!poolModels([p], lines).length) return '待质检'
  return paused ? '号池暂停' : '可用'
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
      <span>
        <Icon />
      </span>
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
  const paused = policy === 'pool_pause' && profiles.some((p) => p.pool?.paused)
  const usable = paused
    ? 0
    : profiles.filter((p) => poolModels([p], w.lines, policy).length > 0).length
  const available = availableAccounts(w).length + usable
  const accounts = [
    ...profiles.slice(0, 5).map((p) => ({
      id: p.id,
      name: p.label,
      outlet: p.lineId
        ? (selectOutlet(p, w.lines)?.name ?? '线路不可用')
        : personal?.remote
          ? '服务器直连'
          : '本机直连',
      status: planStatus(p, w.lines, paused),
    })),
    ...w.accounts.slice(0, Math.max(0, 5 - profiles.length)).map((a) => {
      const outlet = selectOutlet(a, w.lines)
      return {
        id: a.id,
        name: a.name,
        outlet: outlet?.name ?? '线路不可用',
        status: a.status === '正常' ? (outlet ? '可用' : '请核对 ISP') : a.status,
      }
    }),
  ]
  const steps = plan ? planSteps : apiSteps
  const completed = plan
    ? [
        profiles.some((p) => p.status === 'ready'),
        profiles.some((p) => p.status === 'ready' && p.checks?.some((c) => c.status === 200)),
        usable > 0,
        w.keys.some((k) => k.scope === 'chatgpt' && k.active),
      ]
    : readySteps(w)
  const first = completed.indexOf(false)
  const guide = plan ? '/guide?scope=chatgpt' : '/guide'
  const next = steps[first]
  const fresh = !w.lines.length && !total && !w.keys.length
  const healthy = w.lines.filter((l) => l.healthy).length
  const stats = [
    [
      '可调度账号',
      loading ? null : available,
      loading ? '正在读取号池…' : '共 ' + total + ' 个账号',
      Users,
      '/accounts',
    ],
    [
      '今日请求',
      w.totals.todayRequests,
      '累计 ' + formatCount(w.totals.requests) + ' 次',
      Zap,
      '/usage',
    ],
    [
      '今日 Token',
      w.totals.todayTokens,
      '累计 ' + formatCount(w.totals.tokens) + ' Token',
      Layers3,
      '/usage',
    ],
    [
      '已启用密钥',
      w.keys.filter((k) => k.active).length,
      '共 ' + w.keys.length + ' 把密钥',
      KeyRound,
      '/keys',
    ],
  ] as const
  return (
    <div className="dashboard page-sections">
      {issue && (
        <LoadError issue={'未能读取个人连接，当前只统计 API Key 账号。' + issue} retry={retry} />
      )}
      <section className="panel dash-intro">
        <div className="hero">
          <div className="dash-copy">
            <div className="dash-live">
              <i />
              工作空间在线
            </div>
            <h1>
              {fresh && !loadingSteps ? (
                <>
                  欢迎使用 <span>RouterAPI</span>
                </>
              ) : (
                <>
                  <span>RouterAPI</span> 工作台
                </>
              )}
            </h1>
            <p>
              {loadingSteps
                ? '正在读取账号和线路状态…'
                : fresh
                  ? '配置第一条 ISP 线路，连接模型账号并创建 API 密钥。'
                  : next
                    ? '下一步，' + next[1] + '。完成配置后即可接入客户端。'
                    : plan
                      ? '套餐号池已就绪，可在本机通过 Responses API 调用模型。'
                      : '工作空间已就绪，在接入指南中复制配置即可调用模型。'}
            </p>
            <div className="row wrap dash-actions">
              {loadingSteps ? (
                <button className="btn primary" disabled>
                  正在读取…
                </button>
              ) : (
                <Link className="btn primary" to={next?.[2] ?? guide}>
                  {!plan && first === 0
                    ? w.lines.length
                      ? '重新检测 ISP'
                      : '先配置 ISP'
                    : (next?.[0] ?? '查看接入指南')}
                  <ArrowRight />
                </Link>
              )}
              <Link className="btn" to="/tutorial">
                <CirclePlay />
                观看教程
              </Link>
            </div>
          </div>
          <img className="orbits" src={router} alt="" width="500" height="260" />
        </div>
        <div className="ready" data-tour="ready">
          {loadingSteps ? (
            <LoadingBlock label="正在加载接入指引…" layout="summary" />
          ) : (
            <>
              <div className="row between wrap">
                <h2 className="row">
                  {plan ? '套餐号池接入指引' : '工作空间就绪指引'}
                  <span>{completed.filter(Boolean).length} / 4</span>
                </h2>
                <TextLink to={guide}>接入文档</TextLink>
              </div>
              <div className="grid-4">
                {steps.map(([name, description, path], i) => (
                  <Link
                    className={'step' + (completed[i] ? ' done' : i === first ? ' next' : '')}
                    aria-current={i === first ? 'step' : undefined}
                    to={!plan && i === 1 && !w.lines.length ? '/proxy' : path}
                    key={name}
                  >
                    <span>{completed[i] ? <Check aria-label="已完成" /> : i + 1}</span>
                    <div>
                      <b>{name}</b>
                      <small>{description}</small>
                    </div>
                    {i !== steps.length - 1 && <ChevronRight aria-hidden="true" />}
                  </Link>
                ))}
              </div>
            </>
          )}
        </div>
      </section>
      <section aria-labelledby="dash-overview">
        <div className="dash-heading row between wrap">
          <h2 id="dash-overview">运行概览</h2>
          <div className="row refresh-small">
            <Link className="btn small" to="/invite">
              <UserPlus />
              邀请注册
            </Link>
            <Refresh>刷新状态</Refresh>
          </div>
        </div>
        <div className="stats">
          {stats.map(([label, value, caption, Icon, to]) => (
            <Link to={to} className="panel" key={label}>
              <div className="row">
                <span>
                  <Icon />
                </span>
                {label}
                <ArrowUpRight />
              </div>
              <strong key={value} title={value?.toLocaleString('zh-CN')}>
                {value === null ? '—' : formatCount(value)}
              </strong>
              <small>{caption}</small>
            </Link>
          ))}
        </div>
      </section>
      <div className="dash-details">
        <section className="panel">
          <div className="panel-head">
            <h2>
              <ContactRound />
              账号池状态
            </h2>
            <TextLink to="/accounts">管理账号</TextLink>
          </div>
          {loading ? (
            <LoadingBlock label="正在加载账号池状态…" />
          ) : total ? (
            <ul className="dash-list">
              {accounts.map((a) => (
                <li key={a.id}>
                  <b>{a.name}</b>
                  <small>{a.outlet}</small>
                  <span className={'dash-state' + (a.status === '可用' ? ' online' : '')}>
                    {a.status}
                  </span>
                </li>
              ))}
            </ul>
          ) : issue ? (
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
          <div className="panel-foot">
            <span>API 账号名额</span>
            <b>
              {w.accounts.length} / {w.user.limit}
            </b>
          </div>
        </section>
        <section className="panel">
          <div className="panel-head">
            <h2>
              <Globe2 />
              ISP 出口
            </h2>
            <TextLink to="/proxy">管理线路</TextLink>
          </div>
          {w.lines.length ? (
            <ul className="dash-list">
              {w.lines.slice(0, 5).map((l, i) => (
                <li key={l.id}>
                  <b>
                    {l.name}
                    {i === 0 && <em>默认</em>}
                  </b>
                  <small>{l.exitIp}</small>
                  <span className={'dash-state' + (l.healthy ? ' online' : '')}>
                    {l.healthy ? l.latency + ' ms' : '不可用'}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <SummaryEmpty
              icon={Network}
              title="暂未配置 ISP"
              detail="保存线路后可查看出口 IP 和检测延迟。"
            />
          )}
          <div className="panel-foot">
            <span>可用线路</span>
            <b>
              {healthy} / {w.lines.length}
            </b>
          </div>
        </section>
      </div>
    </div>
  )
}
