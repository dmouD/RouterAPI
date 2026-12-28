import { formatCheckTime } from '../lib/connection'
import { remainingText, windowName, type Managed } from '../lib/quota'
import '../styles/plan-pool.css'

function syncTime(time: number) {
  return formatCheckTime(time) + ':' + String(new Date(time).getSeconds()).padStart(2, '0')
}

export function QuotaSummary({ value }: { value: Managed }) {
  const { snapshot, error, checkedAt, nextAt } = value
  const main = snapshot.buckets.find((b) => b.id === 'codex') ?? snapshot.buckets[0]
  if (!nextAt)
    return (
      <small className="quota-summary">
        <span className="plan-warning">管理授权需重新连接</span>
      </small>
    )
  const points = main?.unlimited ? '不限' : main?.balance
  return (
    <small className="quota-summary">
      <strong>Codex 剩余</strong>
      {error && <span className="plan-warning">同步失败</span>}
      {main?.windows.map((w) => (
        <span key={w.kind}>
          {windowName(w)} <b>{remainingText(w)}</b>
        </span>
      ))}
      {points != null && (
        <span>
          可用点数 <b>{points}</b>
        </span>
      )}
      {!main?.windows.length && points == null && <span>暂无数据</span>}
      {checkedAt > 0 && (
        <span>
          {error ? '上次成功同步' : '更新于'} {syncTime(checkedAt)}
        </span>
      )}
    </small>
  )
}

export function QuotaDetails({ value }: { value: Managed }) {
  const { snapshot, checkedAt, nextAt, error } = value
  const { plan, buckets, resetCredits } = snapshot
  const main = buckets.find((b) => b.id === 'codex') ?? buckets[0]
  const others = buckets.filter((b) => b !== main)
  return (
    <section className="quota-details" aria-label="Codex 额度">
      <div className="row wrap between">
        <strong>Codex 剩余额度</strong>
        {plan !== 'unknown' && <span className="badge">{plan.toUpperCase()}</span>}
      </div>
      {error && (
        <p role="status" className="warning">
          {error}
          {checkedAt > 0 && nextAt > 0 ? '。以下为上次成功同步的数据。' : ''}
        </p>
      )}
      {!!nextAt && (
        <>
          {buckets.length === 0 && <p>暂无额度数据</p>}
          {main && <QuotaBucket bucket={main} />}
          {others.length > 0 && (
            <details className="quota-more">
              <summary>其他限额（{others.length}）</summary>
              {others.map((b) => (
                <QuotaBucket bucket={b} key={b.id} />
              ))}
            </details>
          )}
          {resetCredits !== null && (
            <p>
              可用额度重置次数 <strong>{resetCredits}</strong>
            </p>
          )}
        </>
      )}
      {checkedAt > 0 && <small>上次同步 {syncTime(checkedAt)}</small>}
      <small>Codex 额度仅供参考。RouterAPI 的可用额度请在 ChatGPT 用量页核对。</small>
    </section>
  )
}

function QuotaBucket({ bucket }: { bucket: Managed['snapshot']['buckets'][number] }) {
  return (
    <div className="quota-bucket">
      {bucket.id !== 'codex' && <strong>{bucket.id}</strong>}
      {bucket.windows.length === 0 && <small>未返回限额窗口</small>}
      {bucket.windows.map((w) => {
        const pending = w.resetsAt !== null && w.resetsAt <= Date.now()
        return (
          <div className="quota-item" key={w.kind}>
            <div className="row between">
              <span>{windowName(w)}</span>
              <strong>{remainingText(w)}</strong>
            </div>
            {!pending && (
              <progress
                aria-label={bucket.id + ' ' + windowName(w) + '剩余额度'}
                value={w.remaining}
                max={100}
              />
            )}
            <small>
              {w.resetsAt
                ? formatCheckTime(w.resetsAt) + (pending ? ' 已到重置时间' : ' 重置')
                : '未返回重置时间'}
            </small>
          </div>
        )
      })}
      {(bucket.unlimited || bucket.balance !== null) && (
        <small>可用点数 {bucket.unlimited ? '不限' : bucket.balance}</small>
      )}
    </div>
  )
}
