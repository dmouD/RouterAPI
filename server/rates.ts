import type { IncomingHttpHeaders } from 'node:http'
import type { RateSample } from '../src/lib/workspace.ts'
import type { Store } from './store.ts'
import type { SavedAccount } from './repository.ts'

export function limitsFrom(headers: IncomingHttpHeaders, model: string): RateSample | undefined {
  const read = (key: string) => {
    const value = headers['x-ratelimit-' + key]
    return typeof value === 'string' ? value.trim() : ''
  }
  const number = (key: string) => {
    const value = read(key)
    return /^\d{1,15}$/.test(value) ? Number(value) : null
  }
  const reset = (name: string) => {
    const value = read('reset-' + name)
    return /^\d[\d.dhms]{0,31}$/.test(value) ? value : ''
  }
  const requests = number('limit-requests')
  const requestsLeft = number('remaining-requests')
  const tokens = number('limit-tokens')
  const tokensLeft = number('remaining-tokens')
  if ([requests, requestsLeft, tokens, tokensLeft].every((v) => v === null)) return
  return {
    model,
    checkedAt: Date.now(),
    requests,
    requestsLeft,
    tokens,
    tokensLeft,
    requestsReset: reset('requests'),
    tokensReset: reset('tokens'),
  }
}

// 只有发出请求时的凭据仍有效，才更新对应的模型限额快照。
export function saveLimits(
  db: Store,
  account: Pick<SavedAccount, 'owner' | 'id' | 'sealed'>,
  limits?: RateSample,
) {
  if (!limits) return
  db.run(
    `INSERT INTO rate_samples SELECT id,?,?,?,?,?,?,?,? FROM accounts
    WHERE id=? AND owner=? AND sealed=?
    ON CONFLICT(accountId,model) DO UPDATE SET checkedAt=excluded.checkedAt,
      requests=excluded.requests,requestsLeft=excluded.requestsLeft,requestsReset=excluded.requestsReset,
      tokens=excluded.tokens,tokensLeft=excluded.tokensLeft,tokensReset=excluded.tokensReset
    WHERE excluded.checkedAt>=rate_samples.checkedAt`,
    limits.model,
    limits.checkedAt,
    limits.requests,
    limits.requestsLeft,
    limits.requestsReset,
    limits.tokens,
    limits.tokensLeft,
    limits.tokensReset,
    account.id,
    account.owner,
    account.sealed,
  )
}

export function retryDelay(value: string | undefined, status: number, now = Date.now()) {
  const fallback = status === 429 ? 60000 : 15000
  if (!value) return fallback
  const milliseconds = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now
  return Number.isFinite(milliseconds) && milliseconds > 0
    ? Math.max(milliseconds, fallback)
    : fallback
}
