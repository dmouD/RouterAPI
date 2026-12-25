import { Link } from 'react-router'
import {
  Activity,
  ArrowRight,
  ChartColumn,
  Check,
  Clock3,
  CodeXml,
  Globe,
  Key,
  Layers,
  Network,
  ShieldCheck,
  Users,
  UserPlus,
} from 'lucide-react'
import { usePlans } from '../components/usePlans'
import { planOutlet, poolModels, type PlanProfile } from '../lib/chatgpt'
import { availableAccounts, readySteps } from '../lib/workspace'
import { useWorkspace } from '../components/Workspace'
import { Empty, LoadingBlock, LoadError, PageTitle, Refresh, TextLink } from '../components/ui'
import '../styles/dashboard.css'

const apiSteps = ['配置专属 ISP', '授权接入账号', '通过质量检测', '创建密钥调用']
const apiDescriptions = [
  '绑定并测通独立代理出口',
  '验证上游 API Key',
  '真实推理验证后自动启用',
  '签发私人分组专属 Key',
]

export function Dashboard() {
  const { workspace: w } = useWorkspace()
  const { profiles, loading, issue, retry } = usePlans()
  const loadingSteps = loading && !w.accounts.length
  const plan = profiles.length > 0 && !w.accounts.length
  const total = w.accounts.length + profiles.length
  const usable = poolModels(profiles, w.lines).length
    ? profiles.filter((p) => poolModels([p], w.lines).length).length
    : 0
  function planStatus(p: PlanProfile) {
    if (p.status === 'signed_out') return '已退出'
    if (p.status === 'identity') return '仅身份'
    if (planOutlet(p, w.lines).issue) return '请核对 ISP'
    if (!p.pool) return '未加入套餐号池'
    if (p.pool.paused) return '调度暂停'
    if (!poolModels([p], w.lines).length) return '待质检'
    return usable ? '已加入套餐号池' : '号池暂停'
  }
  const available = availableAccounts(w).length + usable
  const names = plan ? ['授权 ChatGPT', '通过模型质检', '加入套餐号池', '创建套餐密钥'] : apiSteps
  const descriptions = plan
    ? ['核对主授权权限', '确认后测试所选模型', '允许本机工具调用', '单独授权使用套餐额度']
    : apiDescriptions
  const steps = plan
    ? [
        profiles.some((p) => p.status === 'ready'),
        profiles.some((p) => p.status === 'ready' && p.checks?.some((c) => c.status === 200)),
        usable > 0,
        w.keys.some((k) => k.scope === 'chatgpt' && k.active),
      ]
    : readySteps(w)
  const first = steps.indexOf(false)
  const paths = plan
    ? ['/accounts', '/accounts', '/accounts', '/keys?scope=chatgpt']
    : ['/proxy', w.lines.length ? '/accounts' : '/proxy', '/accounts', '/keys']
  const guide = plan ? '/guide?scope=chatgpt' : '/guide'
  const next = paths[first] ?? guide
  const stats = [
    [
      '我的号池',
      loading ? '—' : total,
      loading ? '正在读取号池…' : `${available} 个当前可用并参与调度`,
      Users,
      '/accounts',
    ],
    [
      '今日请求',
      w.totals.todayRequests,
      `历史累计 ${w.totals.requests} 次调用`,
      ChartColumn,
      '/usage',
    ],
    ['今日 Token', w.totals.todayTokens, `累计 ${w.totals.tokens} Tokens`, CodeXml, '/usage'],
    ['有效 API Key', w.keys.filter((k) => k.active).length, '自动锁定你的私人分组', Key, '/keys'],
  ] as const
  return (
    <>
      <PageTitle
        icon={Activity}
        eyebrow="WORKSPACE OVERVIEW"
        title={
          <>
            你好，欢迎回来<span className="accent">.</span>
          </>
        }
        description="你的专属账号池、独立网络出口与实时调用概览，都在这里一目了然。"
      >
        <Link className="btn" to="/invite">
          <UserPlus />
          邀请注册 <span className="badge green">免 CDK</span>
        </Link>
        <Refresh>刷新状态</Refresh>
      </PageTitle>
      {issue && (
        <LoadError issue={'未能读取个人连接，当前只统计 API Key 账号。' + issue} retry={retry} />
      )}
      <section className="hero">
        <div className="orbits" />
        <div>
          <span className="badge">私人工作空间运行中</span>
          <h2>专属资源，始终为你独享调度。</h2>
          <p>仅在同一私人分组内智能轮询你的可用账号，绝不跨组共享或回退公共资源。</p>
          <div className="row wrap">
            <span>
              <ShieldCheck />
              {loading
                ? '正在读取账号状态…'
                : total
                  ? '私人分组已建立'
                  : '首次接入后自动建立私人分组'}
            </span>
            <span>
              <Clock3 />
              {loading
                ? '正在核对调度状态…'
                : available
                  ? `已有 ${available} 个可用账号`
                  : '暂无可用账号'}
            </span>
          </div>
        </div>
        {loadingSteps ? (
          <span className="btn green" aria-hidden="true">
            <Network /> 正在读取…
          </span>
        ) : (
          <Link className="btn green" to={next}>
            <Network />
            {!plan && first === 0 ? '先配置 ISP' : (names[first] ?? '查看接入指南')}
          </Link>
        )}
      </section>
      <div className="stack-lg">
        <section className="panel ready" data-tour="ready">
          {loadingSteps ? (
            <LoadingBlock label="正在加载接入指引…" layout="summary" />
          ) : (
            <>
              <div className="row between wrap">
                <h3 className="row">
                  <Layers />
                  {plan ? '套餐号池接入指引' : '工作空间就绪指引'}{' '}
                  <span className="badge count">{steps.filter(Boolean).length} / 4</span>
                </h3>
                <TextLink to={guide}>查看接入指南</TextLink>
              </div>
              <div className="grid-4">
                {names.map((name, i) => (
                  <Link className={'step' + (first === i ? ' next' : '')} to={paths[i]} key={name}>
                    <span>{steps[i] ? <Check /> : `0${i + 1}`}</span>
                    <div>
                      <b>{name}</b>
                      <small>{descriptions[i]}</small>
                    </div>
                  </Link>
                ))}
              </div>
            </>
          )}
        </section>
        <div className="grid-4 stats">
          {stats.map(([label, n, caption, Icon, to]) => (
            <Link to={to} className="panel" key={label}>
              <div className="row between">
                {label}
                <span>
                  <Icon />
                </span>
              </div>
              <strong key={n}>{n.toLocaleString()}</strong>
              <small>{caption}</small>
            </Link>
          ))}
        </div>
        <div className="two-col overview">
          <section className="panel">
            <div className="panel-head">
              <div>
                <h2>账号池状态</h2>
                <p>检查上游授权、模型质检和可用线路。</p>
              </div>
              <TextLink to="/accounts">全部账号</TextLink>
            </div>
            {loading ? (
              <LoadingBlock label="正在加载账号池状态…" />
            ) : total ? (
              <div className="padded stack">
                {profiles.slice(0, 5).map((p) => (
                  <div className="row between wrap" key={p.id}>
                    <b>{p.label}</b>
                    <span className="badge">ChatGPT</span>
                    <span
                      className={
                        'badge' + (usable && poolModels([p], w.lines).length ? ' green' : '')
                      }
                    >
                      {planStatus(p)}
                    </span>
                  </div>
                ))}
                {w.accounts.slice(0, Math.max(0, 5 - profiles.length)).map((a) => (
                  <div key={a.id} className="row between">
                    <b>{a.name}</b>
                    <span className="badge">{a.plan}</span>
                    <span className={'badge ' + (a.status === '正常' ? 'green' : '')}>
                      {a.status}
                    </span>
                  </div>
                ))}
              </div>
            ) : issue ? (
              <Empty icon={Users} title="个人连接状态未知">
                当前没有已保存的 API Key 账号。
              </Empty>
            ) : (
              <Empty
                icon={Users}
                title="连接你的第一个上游账号"
                action={
                  <Link to={paths[1]} className="btn primary">
                    开始接入
                    <ArrowRight />
                  </Link>
                }
              >
                先配置专属 ISP 出口，再验证上游 API Key 并完成模型质检。
              </Empty>
            )}
          </section>
          <section className="panel">
            <div className="panel-head">
              <div>
                <h2>专属 ISP 出口</h2>
                <p>账号通过绑定的 ISP 调用模型。未绑定的 ChatGPT 账号从本机直连 OpenAI。</p>
              </div>
              <span className="symbol">
                <Globe />
              </span>
            </div>
            <div className="lines-summary">
              {w.lines.length ? (
                w.lines.slice(0, 5).map((l, i) => (
                  <p key={l.id}>
                    {l.name} · {l.healthy ? l.exitIp : '检测失败'}{' '}
                    {i === 0 && <span className="badge green">默认</span>}
                  </p>
                ))
              ) : (
                <>
                  <h3>尚未配置 ISP</h3>
                  <p>保存第一条线路后再添加账号。</p>
                </>
              )}
              <Link to="/proxy" className="btn full">
                管理 ISP 出口 <ArrowRight />
              </Link>
            </div>
          </section>
        </div>
        <div className="panel subscription">
          <span className="symbol">
            <ShieldCheck />
          </span>
          <div>
            <h3>私人组用量</h3>
            <p>接口调用、质检与模型测试使用你的上游 API 额度。实际费用以上游账单为准。</p>
          </div>
          <span className="badge">
            账号名额 {w.accounts.length} / {w.user.limit}
          </span>
        </div>
      </div>
    </>
  )
}
