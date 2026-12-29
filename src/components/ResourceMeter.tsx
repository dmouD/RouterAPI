import { quotaState } from '../lib/quota-form'
import '../styles/resource-meter.css'

const states = { unlimited: '', available: '', near: '即将用满', full: '已满', over: '超出' }

export function ResourceMeter({ used, limit }: { used: number; limit: number | null }) {
  const state = quotaState(used, limit)
  return (
    <span className="resource-meter" data-state={state}>
      <span>
        <b>{used.toLocaleString('zh-CN')}</b> / {limit?.toLocaleString('zh-CN') ?? '不限'}
      </span>
      {limit !== null && (
        <span className="resource-track" aria-hidden="true">
          <span
            style={{ width: (limit === 0 ? 100 : Math.min(100, (used / limit) * 100)) + '%' }}
          />
        </span>
      )}
      {states[state] && (
        <small>
          {state === 'over' && limit !== null ? '超出 ' + (used - limit) : states[state]}
        </small>
      )}
    </span>
  )
}
