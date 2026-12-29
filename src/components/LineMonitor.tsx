import { ChevronRight, Network, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { backendLabels, protocolLabels } from '../lib/line'
import { checkIntervals, type Line } from '../lib/workspace'
import { Modal, Select } from './ui'
import { useWorkspace } from './Workspace'
import '../styles/line-monitor.css'

const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 })

const intervalOptions = checkIntervals.map((m) => ({
  value: String(m),
  label: m ? `每 ${m} 分钟` : '关闭',
}))

function timestamp(value?: number) {
  return value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '—'
}

function LineDetail({
  line,
  isDefault,
  onClose,
}: {
  line: Line
  isDefault: boolean
  onClose: () => void
}) {
  const { workspace, perform } = useWorkspace()
  const [busy, setBusy] = useState<'interval' | 'recheck' | 'default' | 'delete'>()
  const [deleting, setDeleting] = useState(false)
  const { id, name, healthy, backupBindings = 0, intervalMinutes = 5 } = line
  const primary =
    (line.planBindings ?? 0) + workspace.accounts.filter((a) => a.lineId === id).length
  const bound = primary + backupBindings > 0
  const { metrics } = line
  const count = metrics?.requests ?? 0
  const boundNames = [
    ...workspace.accounts.filter((a) => a.lineId === id).map((a) => a.name + '（主）'),
    ...workspace.accounts.filter((a) => a.backupLineId === id).map((a) => a.name + '（备）'),
  ]

  async function update(action: NonNullable<typeof busy>, message: string, minutes?: number) {
    if (busy) return false
    setBusy(action)
    const ok = await perform('lines/' + action, { id, minutes }, message)
    setBusy(undefined)
    return ok
  }

  return (
    <Modal size="drawer" title={name} onClose={onClose} className="proxy-detail-drawer">
      <div className="between line-detail-meta">
        <span className="muted">
          {protocolLabels[line.protocol ?? 'socks5']}
          {line.protocol && line.protocol !== 'socks5' && line.backend
            ? ' · ' + backendLabels[line.backend]
            : ''}
        </span>
        <span className={healthy ? 'status' : 'status warn'}>
          <i />
          {healthy ? '检测通过' : '线路不可用'}
        </span>
      </div>
      <small className="line-detail-endpoint">
        {line.host}:{line.port}
        {line.summary && ' · ' + line.summary}
      </small>
      {line.note && <p className="line-detail-note">{line.note}</p>}

      <dl className="metrics line-metrics line-top-metrics" aria-label="出口检测">
        <div>
          <dt>{healthy ? '出口 IP' : '上次可用 IP'}</dt>
          <dd>
            {line.exitIp}
            {line.country ? ' ' + line.country : ''}
          </dd>
        </div>
        <div>
          <dt>{healthy ? '探测延迟' : '上次成功延迟'}</dt>
          <dd>{line.latency} ms</dd>
        </div>
        <div>
          <dt>连续失败</dt>
          <dd className={line.failures ? 'line-failed' : undefined}>{line.failures ?? 0} 次</dd>
        </div>
      </dl>

      <section className="line-detail-section">
        <div className="sub">
          <h2>模型请求统计</h2>
        </div>
        <dl className="metrics line-metrics line-model-metrics" aria-label="模型请求统计">
          <div>
            <dt>模型请求数</dt>
            <dd>{count.toLocaleString('zh-CN')}</dd>
          </div>
          <div>
            <dt>成功率</dt>
            <dd>{metrics && count ? percent.format(metrics.successes / count) : '—'}</dd>
          </div>
          <div>
            <dt>错误率</dt>
            <dd className={metrics?.failures ? 'line-failed' : undefined}>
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
      </section>

      <div className="list">
        <div className="record pref">
          <div>
            <b>定时检测</b>
            <small>
              {intervalMinutes
                ? `每 ${intervalMinutes} 分钟 · 上次检测 ${timestamp(line.checkedAt)}`
                : '定时检测已关闭'}
            </small>
          </div>
          <Select
            label="定时检测"
            value={String(intervalMinutes)}
            disabled={!!busy}
            options={intervalOptions}
            onChange={(value) => {
              const minutes = Number(value)
              void update(
                'interval',
                minutes ? '已更新定时检测间隔' : '已关闭定时检测，仍可手动检测',
                minutes,
              )
            }}
          />
        </div>
        <div className="record pref">
          <div>
            <b>下次检测</b>
            <small>
              {intervalMinutes ? '预计下次 ' + timestamp(line.nextCheckAt) : '定时检测已关闭'}
            </small>
          </div>
          <button
            type="button"
            className="btn small"
            disabled={!!busy}
            onClick={() => void update('recheck', '已更新出口检测结果')}
          >
            {busy === 'recheck' ? '检测中…' : '重新检测'}
          </button>
        </div>
        <div className="record pref">
          <div>
            <b>出口 IP 变更</b>
            <small>
              {line.previousIp
                ? `出口 IP 上次变更于 ${timestamp(line.changedAt)}，原 IP ${line.previousIp}`
                : '暂无变更'}
            </small>
          </div>
        </div>
      </div>

      <section className="line-detail-section">
        <div className="sub">
          <h2>绑定账号</h2>
          <Link className="text-link" to="/accounts">
            管理主备线路
            <ChevronRight size={14} />
          </Link>
        </div>
        <p className="line-bound">{boundNames.length ? boundNames.join('、') : '没有绑定账号'}</p>
        <small>{`主用 ${primary} · 备用 ${backupBindings}`}</small>
      </section>

      {deleting && !bound ? (
        <div className="line-delete-confirm" role="group" aria-label="确认删除线路">
          <p>确认删除「{name}」？删除后将停止该线路的定时检测，此操作无法撤销。</p>
          <div className="row wrap end">
            <button
              type="button"
              className="btn"
              disabled={!!busy}
              onClick={() => setDeleting(false)}
            >
              取消
            </button>
            <button
              type="button"
              className="btn danger"
              disabled={!!busy}
              onClick={() => {
                void update('delete', '已删除线路').then((ok) => {
                  if (ok) onClose()
                })
              }}
            >
              {busy === 'delete' ? '正在删除…' : '确认删除'}
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="between line-detail-actions">
            <button
              type="button"
              className="btn danger"
              aria-label={'删除线路 ' + name}
              title={bound ? '请先解除账号的主用和备用绑定' : '删除线路'}
              disabled={bound || !!busy}
              onClick={() => setDeleting(true)}
            >
              <Trash2 size={14} />
              删除线路
            </button>
            {!isDefault ? (
              <button
                type="button"
                className="btn"
                disabled={!!busy}
                onClick={() => void update('default', '已设为默认线路')}
              >
                设为默认
              </button>
            ) : (
              <span className="status">
                <i />
                默认线路
              </span>
            )}
          </div>
          {bound && <small>解除主备绑定后才能删除该线路。</small>}
        </>
      )}
    </Modal>
  )
}

export function LineMonitor({ onAdd }: { onAdd?: () => void }) {
  const {
    workspace: { lines, user },
  } = useWorkspace()
  const [selectedId, setSelectedId] = useState<string>()
  const selectedLine = lines.find((l) => l.id === selectedId)

  return (
    <section className="isp-monitor proxy-monitor">
      <div className="sub">
        <h2>线路监控</h2>
        <small>
          已配置 {lines.length} / {user.quotas.lines} 条
        </small>
      </div>
      {lines.length ? (
        <>
          <div className="list">
            {lines.map((line, index) => {
              const interval = line.intervalMinutes ?? 5
              const healthy = line.healthy
              return (
                <button
                  key={line.id}
                  type="button"
                  className="record line proxy-line"
                  onClick={() => setSelectedId(line.id)}
                >
                  <span className="identity">
                    <Network size={20} />
                    <span className="identity-text">
                      <b>{line.name}</b>
                      <small>
                        {protocolLabels[line.protocol ?? 'socks5']}
                        {line.protocol && line.protocol !== 'socks5' && line.backend
                          ? ' · ' + backendLabels[line.backend]
                          : ''}
                        {!index ? ' · 默认' : ''}
                      </small>
                    </span>
                  </span>
                  <span className="ip">
                    <code>{line.exitIp}</code>
                    <small>{healthy ? '已确认出口' : '线路不可用 · 上次可用 IP'}</small>
                  </span>
                  <span className="latency">
                    {healthy ? line.latency + ' ms' : '—'}
                    <small>{interval ? `每 ${interval} 分钟` : '定时已关闭'}</small>
                  </span>
                  <span className={healthy ? 'status' : 'status warn'}>
                    <i />
                    {healthy ? '正常' : '超时'}
                  </span>
                  <ChevronRight size={16} className="proxy-chevron" />
                </button>
              )
            })}
          </div>
          <small className="isp-monitor-note">
            按线路统计 API Key 和 ChatGPT
            实际发出的推理、质检及定时模型测试请求；点击线路查看详情与定时检测设置。
          </small>
        </>
      ) : (
        <div className="empty proxy-empty">
          <Network size={25} />
          <span>暂无线路</span>
          {onAdd && (
            <button type="button" className="btn primary" onClick={onAdd}>
              配置第一条线路
            </button>
          )}
        </div>
      )}
      {selectedLine && (
        <LineDetail
          key={selectedLine.id}
          line={selectedLine}
          isDefault={lines[0]?.id === selectedLine.id}
          onClose={() => setSelectedId(undefined)}
        />
      )}
    </section>
  )
}
