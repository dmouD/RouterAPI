import { useState } from 'react'
import { useSearchParams } from 'react-router'
import { Bell, BellOff, Check, CircleCheck, Mail, Settings2 } from 'lucide-react'
import { AdminPager, AdminRefresh, AdminState, adminTime } from '../components/AdminUI'
import { AlertDialog, type AlertDialogValue } from '../components/AlertDialog'
import { Choices, Empty, PageTitle, Select, TextLink } from '../components/ui'
import { useAdminPolling } from '../components/useAdminMonitor'
import { useWorkspace } from '../components/Workspace'
import { alertReading } from '../lib/alert-reading'
import {
  adminAlertsSchema,
  alertCondition,
  alertHistoryDays,
  alertInterval,
  alertKinds,
  alertLabels,
  alertStateLabels,
  alertStates,
  canAdmin,
  type AdminAlertsData,
  type AlertItem,
} from '../lib/workspace'
import '../styles/admin-alerts.css'

const clock = new Intl.DateTimeFormat('zh-CN', { timeStyle: 'medium', hourCycle: 'h23' })
const tabs = ['告警记录', '规则设置'] as const
const kindOptions = [
  { value: '', label: '全部类型' },
  ...alertKinds.map((value) => ({ value, label: alertLabels[value] })),
]
type Open = (value: AlertDialogValue) => void
function Notifications({ email, open }: { email: AdminAlertsData['email']; open: Open }) {
  return (
    <section className="panel alert-email between">
      <div className="stack-sm">
        <h2 className="row">
          <Mail size={17} aria-hidden="true" />
          邮件通知
        </h2>
        <small>
          {!email.enabled
            ? '实例未启用 SMTP，当前仅提供站内告警。'
            : email.subscribed
              ? '已订阅到本人账号邮箱。'
              : '尚未订阅。开启后将收到新告警和对应的恢复邮件。'}
        </small>
        {email.subscribed && (
          <small>
            排队中 {email.pending} 封 · 失败 {email.failed} 封 · 最近发送 {adminTime(email.sent)}
          </small>
        )}
      </div>
      <button
        type="button"
        className="btn small"
        disabled={!email.subscribed && !email.enabled}
        onClick={() => open({ action: 'email', enabled: !email.subscribed })}
      >
        {email.subscribed ? '取消邮件订阅' : '订阅告警邮件'}
      </button>
    </section>
  )
}
function Rules({ rules, open }: { rules: AdminAlertsData['rules']; open: Open }) {
  return (
    <section className="stack">
      <div className="between">
        <h2>实例告警规则</h2>
        <small>使用现有请求和检测结果，不主动调用模型。</small>
      </div>
      <div className="panel alert-list">
        {rules.map((rule) => (
          <div key={rule.kind} className="alert-rule">
            <div className="stack-sm">
              <div className="row wrap">
                <h3>{alertLabels[rule.kind]}</h3>
                <span className="alert-status" data-state={rule.enabled ? 'enabled' : 'off'}>
                  {rule.enabled ? '已开启' : '已停用'}
                </span>
              </div>
              <p>{alertCondition(rule)}</p>
              <small>同一对象的再次告警邮件冷却 {rule.cooldownMinutes} 分钟</small>
            </div>
            <button
              type="button"
              className="btn small"
              aria-label={'编辑' + alertLabels[rule.kind] + '规则'}
              onClick={() => open({ action: 'rule', rule })}
            >
              <Settings2 size={14} aria-hidden="true" />
              编辑
            </button>
          </div>
        ))}
      </div>
      <p className="muted">
        按 30
        秒间隔采样。连续条件要求同一对象持续超限，缺样、重启或规则调整会重新计时。未设置并发上限的渠道不参与并发告警。
      </p>
    </section>
  )
}
function Record({ item: r, open }: { item: AlertItem; open: Open }) {
  const {
    workspace: { user },
  } = useWorkspace()
  const state =
    r.resolution === 'disabled'
      ? '规则已停用'
      : r.resolution === 'removed'
        ? '上游已移除或停用'
        : alertStateLabels[r.state]
  return (
    <article className="alert-record">
      <div className="stack-sm">
        <div className="row wrap">
          <span className="alert-status" data-state={r.state}>
            {state}
          </span>
          <h3>{alertLabels[r.kind]}</h3>
          <small>
            {r.subject} · {r.id.slice(0, 8)}
          </small>
        </div>
        <p>
          {r.resolved !== null && '最近异常读数 · '}
          {alertReading(r)}
        </p>
        <small>
          首次触发 {adminTime(r.opened)} · 最近触发 {adminTime(r.lastSeen)} · 合并 {r.hits} 次
        </small>
        {r.acknowledged !== null && <small>确认于 {adminTime(r.acknowledged)}</small>}
        {r.state === 'muted' && <small>静默至 {adminTime(r.mutedUntil)}</small>}
        {r.resolved !== null && (
          <small>
            {r.resolution === 'recovered' ? '恢复' : '结束'}于 {adminTime(r.resolved)}
          </small>
        )}
        {r.missing && <small className="alert-waiting">等待足够的新样本，保留上次异常读数。</small>}
      </div>
      <div className="alert-actions">
        {r.upstreamId && canAdmin(user, 'monitor') && (
          <TextLink to={'/admin/monitor?upstreamId=' + encodeURIComponent(r.upstreamId)}>
            上游监控
          </TextLink>
        )}
        {r.kind === 'cache' && canAdmin(user, 'cache') && (
          <TextLink to="/admin/cache?range=1h">缓存分析</TextLink>
        )}
        {r.state !== 'resolved' && (
          <div className="row wrap">
            {r.state === 'pending' && (
              <button
                type="button"
                className="btn small"
                onClick={() => open({ action: 'ack', alert: r })}
              >
                <Check size={14} aria-hidden="true" />
                确认
              </button>
            )}
            {r.state === 'muted' ? (
              <button
                type="button"
                className="btn small"
                onClick={() => open({ action: 'unmute', alert: r })}
              >
                <Bell size={14} aria-hidden="true" />
                解除静默
              </button>
            ) : (
              <button
                type="button"
                className="btn small"
                onClick={() => open({ action: 'mute', alert: r })}
              >
                <BellOff size={14} aria-hidden="true" />
                静默
              </button>
            )}
          </div>
        )}
      </div>
    </article>
  )
}

export function AdminAlerts() {
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') === 'rules' ? tabs[1] : tabs[0]
  const state = alertStates.find((s) => s === params.get('state')) ?? 'active'
  const kind = alertKinds.find((k) => k === params.get('kind'))
  const p = Number(params.get('page'))
  const page = Number.isInteger(p) && p > 0 && p <= 1_000_000 ? p : 1
  const [dialog, open] = useState<AlertDialogValue>()
  const query = useAdminPolling('alerts', { page, state, kind }, adminAlertsSchema, alertInterval)
  const data = query.data
  function filter(key: string, value: string) {
    const next = new URLSearchParams(params)
    next.delete('page')
    if (!value || value === 'active') next.delete(key)
    else next.set(key, value)
    setParams(next)
  }
  return (
    <div className="admin-stack alerts-page">
      <PageTitle title="异常告警">
        <small>
          {data?.checked ? '最近采样 ' + clock.format(data.checked) : '等待首次采样'} · 每 30 秒刷新
        </small>
        <AdminRefresh {...query} />
      </PageTitle>
      <div className="between">
        <Choices
          label="告警视图"
          items={tabs}
          value={tab}
          change={(v) => filter('tab', v === tabs[1] ? 'rules' : '')}
        />
        {tab === tabs[0] && (
          <Select
            label="告警类型"
            options={kindOptions}
            value={kind ?? ''}
            onChange={(kind) => filter('kind', kind)}
          />
        )}
      </div>
      <AdminState {...query} />
      {data && (
        <>
          {data.degraded && (
            <p className="warning" role="alert">
              最近一次告警检查未完整执行。请检查数据库、磁盘空间和服务状态，部分读数可能已过期。
            </p>
          )}
          {tab === tabs[1] ? (
            <Rules rules={data.rules} open={open} />
          ) : (
            <>
              <div className="alert-filters" role="group" aria-label="告警状态">
                <button
                  type="button"
                  aria-pressed={state === 'active'}
                  onClick={() => filter('state', 'active')}
                >
                  全部未恢复{' '}
                  <strong>
                    {data.counts.pending + data.counts.acknowledged + data.counts.muted}
                  </strong>
                </button>
                {alertStates.map((key) => (
                  <button
                    type="button"
                    key={key}
                    aria-pressed={key === state}
                    onClick={() => filter('state', key)}
                  >
                    {alertStateLabels[key]} <strong>{data.counts[key]}</strong>
                  </button>
                ))}
              </div>
              {data.items.length ? (
                <>
                  <section className="panel alert-list" aria-label="告警记录">
                    {data.items.map((item) => (
                      <Record key={item.id} item={item} open={open} />
                    ))}
                  </section>
                  <AdminPager {...data} onChange={(n) => filter('page', String(n))} />
                </>
              ) : (
                <div className="panel">
                  <Empty icon={CircleCheck} title="当前筛选下暂无告警">
                    {data.checked
                      ? '新的异常会自动出现在这里。'
                      : '首次检查后，将根据已有数据判断是否触发告警。'}
                  </Empty>
                </div>
              )}
              <small>
                相同对象的异常合并显示。恢复记录保留 {alertHistoryDays}{' '}
                天，规则停用或上游移除时单独标明结束原因。
              </small>
            </>
          )}
          <Notifications email={data.email} open={open} />
        </>
      )}
      {dialog && (
        <AlertDialog
          value={dialog}
          close={() => open(undefined)}
          saved={() => {
            open(undefined)
            query.reload()
          }}
        />
      )}
    </div>
  )
}
