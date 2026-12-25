import { Activity, ArrowDown, ArrowRight, CircleAlert, Clock3, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { checkIntervals, type Line } from '../lib/workspace'
import { Confirm, Refresh } from './ui'
import { useWorkspace } from './Workspace'
import '../styles/line-monitor.css'

const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 })

function timestamp(value?: number) {
  return value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '—'
}

function LineStats({ line }: { line: Line }) {
  const { metrics } = line
  const count = metrics?.requests ?? 0
  return (
    <div className="isp-stats">
      <dl aria-label="出口检测">
        <div>
          <dt>{line.healthy ? '出口 IP' : '上次可用 IP'}</dt>
          <dd>
            {line.exitIp} {line.country}
          </dd>
        </div>
        <div>
          <dt>{line.healthy ? '探测延迟' : '上次成功延迟'}</dt>
          <dd>{line.latency} ms</dd>
        </div>
        <div>
          <dt>连续失败</dt>
          <dd className={line.failures ? 'isp-failed' : undefined}>{line.failures ?? 0} 次</dd>
        </div>
      </dl>
      <dl aria-label="模型请求统计">
        <div>
          <dt>模型请求数</dt>
          <dd>{count.toLocaleString('zh-CN')}</dd>
        </div>
        <div>
          <dt>成功率</dt>
          <dd className={metrics && count && metrics.successes === count ? 'accent' : undefined}>
            {metrics && count ? percent.format(metrics.successes / count) : '—'}
          </dd>
        </div>
        <div>
          <dt>错误率</dt>
          <dd className={metrics?.failures ? 'isp-failed' : undefined}>
            {metrics && count ? percent.format(metrics.failures / count) : '—'}
          </dd>
        </div>
        <div>
          <dt>平均耗时</dt>
          <dd>
            {count && metrics?.averageMs != null ? Math.round(metrics.averageMs) + ' ms' : '—'}
          </dd>
        </div>
      </dl>
    </div>
  )
}

function LineRow({ line, isDefault }: { line: Line; isDefault: boolean }) {
  const { workspace, perform } = useWorkspace()
  const [busy, setBusy] = useState<'interval' | 'recheck' | 'default' | 'delete'>()
  const [deleting, setDeleting] = useState(false)
  const { id, name, healthy, backupBindings = 0, intervalMinutes = 5 } = line
  const primary =
    (line.planBindings ?? 0) + workspace.accounts.filter((a) => a.lineId === id).length
  const bound = primary + backupBindings > 0
  async function update(action: NonNullable<typeof busy>, message: string, minutes?: number) {
    if (busy) return
    setBusy(action)
    await perform('lines/' + action, { id, minutes }, message)
    setBusy(undefined)
  }

  return (
    <article className="isp-line" aria-label={name}>
      <div className="row wrap between">
        <div className="stack-sm">
          <div className="row wrap">
            <h3 className="isp-title">
              <i className={healthy ? 'healthy' : undefined} />
              {name}
            </h3>
            <span className={healthy ? 'badge green' : 'badge isp-failed'}>
              {healthy ? '可用' : '线路不可用'}
            </span>
            {isDefault && <span className="badge">默认</span>}
            <small>{bound ? `主用 ${primary} · 备用 ${backupBindings}` : '未绑定'}</small>
          </div>
          <small>
            {line.host}:{line.port}
            {line.note && ' · ' + line.note}
          </small>
        </div>
        <div className="row wrap">
          <label className="row isp-interval">
            定时检测
            <select
              disabled={!!busy}
              value={intervalMinutes}
              onChange={(event) => {
                const minutes = Number(event.target.value)
                void update(
                  'interval',
                  minutes ? '已更新定时检测间隔' : '已关闭定时检测，仍可手动检测',
                  minutes,
                )
              }}
            >
              {checkIntervals.map((m) => (
                <option key={m} value={m}>
                  {m ? `每 ${m} 分钟` : '关闭'}
                </option>
              ))}
            </select>
          </label>
          <button
            className="btn small"
            disabled={!!busy}
            onClick={() => void update('recheck', '已更新出口检测结果')}
          >
            {busy === 'recheck' ? '检测中…' : '重新检测'}
          </button>
          {!isDefault && (
            <button
              className="btn small"
              disabled={!!busy}
              onClick={() => void update('default', '已设为默认线路')}
            >
              设为默认
            </button>
          )}
          <button
            className="icon-button"
            aria-label={'删除线路 ' + name}
            title={bound ? '请先解除账号的主用和备用绑定' : '删除线路'}
            disabled={bound || !!busy}
            onClick={() => setDeleting(true)}
          >
            <Trash2 />
          </button>
        </div>
      </div>
      <LineStats line={line} />
      <div className="row wrap muted isp-checks">
        <span className="row">
          <Clock3 />
          上次检测 {timestamp(line.checkedAt)}
        </span>
        <span>
          {intervalMinutes ? '预计下次 ' + timestamp(line.nextCheckAt) : '定时检测已关闭'}
        </span>
        {line.previousIp && (
          <span className="row isp-change">
            <CircleAlert />
            出口 IP 上次变更于 {timestamp(line.changedAt)}，原 IP {line.previousIp}
          </span>
        )}
      </div>
      <Confirm
        value={
          deleting && !bound
            ? {
                title: '删除线路',
                description: `确认删除「${name}」？删除后将停止该线路的定时检测，此操作无法撤销。`,
                confirm: '删除',
                action: () => void update('delete', '已删除线路'),
              }
            : null
        }
        close={() => setDeleting(false)}
      />
    </article>
  )
}

export function LineMonitor() {
  const {
    workspace: { lines },
  } = useWorkspace()
  if (!lines.length) return null
  return (
    <section className="panel isp-monitor">
      <div className="panel-head">
        <h2>
          <Activity />
          专属 ISP 出口
          <span className="badge">
            {lines.filter((l) => l.healthy).length} / {lines.length} 可用
          </span>
        </h2>
        <div className="row wrap refresh-small">
          <Refresh message="已刷新线路状态">刷新状态</Refresh>
          {lines.length < 10 && (
            <button
              className="btn small"
              onClick={() => document.getElementById('isp-name')?.focus()}
            >
              添加线路 <ArrowDown />
            </button>
          )}
          <Link className="btn small primary" to="/accounts">
            添加账号 <ArrowRight />
          </Link>
        </div>
      </div>
      {lines.map((line, index) => (
        <LineRow line={line} key={line.id} isDefault={!index} />
      ))}
      <div className="panel-foot">
        <p>
          按线路统计升级后 API Key 和 ChatGPT
          实际发出的推理、质检及定时模型测试请求。发送后取消的请求计入错误。授权、读取模型目录和出口检测不计入统计。
        </p>
      </div>
    </section>
  )
}
