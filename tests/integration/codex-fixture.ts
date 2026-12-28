import { randomUUID } from 'node:crypto'
import { CodexError, type CodexProvider } from '../../server/chatgpt/codex.ts'
import type { Connection } from '../../server/transport.ts'

export function codexFixture() {
  const sessions = new Set<string>()
  let reply: ((ok: boolean) => void) | undefined
  const stats = {
    sessions,
    proxies: [] as (Connection | undefined)[],
    bypassProxy: false,
    blockedHost: '',
    email: 'person@example.org',
    plan: 'plus',
    url: 'https://auth.openai.com/authorize?test=private-authorization',
    reads: 0,
    closed: 0,
    logout: 0,
    cancelled: 0,
    unavailable: false,
    expired: false,
    nullReads: 0,
    staleLoginCache: false,
    wait: undefined as Promise<void> | undefined,
    failure: false as boolean | string,
    used: 27,
    secondaryUsed: 89,
    secondaryResetsAt: null as number | null,
    balance: '12.50',
    finish: (ok = true) => reply?.(ok),
  }
  const provider: CodexProvider = {
    async open(slot, create, proxy) {
      stats.proxies.push(
        proxy && 'connection' in proxy && 'release' in proxy ? proxy.connection : proxy,
      )
      if (stats.unavailable) throw new Error('private-codex-error')
      const loginId = randomUUID()
      if (create) sessions.add(slot)
      else if (!sessions.has(slot)) throw new Error('没有测试会话')
      return {
        get proxied() {
          return !!proxy
        },
        get proxyHits() {
          return proxy && !stats.bypassProxy ? 1 : 0
        },
        get blockedHosts() {
          return stats.blockedHost ? [stats.blockedHost] : []
        },
        async call(method, params) {
          if (method === 'account/login/start') {
            if (!create || JSON.stringify(params) !== '{"type":"chatgpt"}') throw Error()
            return { type: 'chatgpt', loginId, authUrl: stats.url }
          }
          if (method === 'account/read') {
            if (stats.expired) return { account: null }
            if (stats.nullReads > 0) {
              stats.nullReads--
              return { account: null }
            }
            if (stats.staleLoginCache && create) return { account: null }
            return {
              account: {
                type: 'chatgpt',
                email: stats.email,
                planType: stats.plan,
                private: 'private-identity',
              },
            }
          }
          if (method === 'account/rateLimits/read') {
            stats.reads++
            await stats.wait
            if (stats.failure) {
              if (typeof stats.failure === 'string') {
                throw new CodexError(502, 'private-codex-error', stats.failure)
              }
              throw new Error('private-codex-error')
            }
            const bucket = {
              limitId: 'codex',
              primary: {
                usedPercent: stats.used,
                windowDurationMins: 300,
                resetsAt: Math.ceil(Date.now() / 1000) + 10000,
              },
              secondary: {
                usedPercent: stats.secondaryUsed,
                windowDurationMins: 10080,
                resetsAt: stats.secondaryResetsAt,
              },
              credits: { balance: stats.balance, unlimited: false },
              private: 'private-bucket',
            }
            return {
              rateLimits: bucket,
              rateLimitsByLimitId: {
                codex: bucket,
                other: { limitId: 'other', primary: { usedPercent: 100 } },
              },
              rateLimitResetCredits: { availableCount: 2, credits: [{ id: 'private-reset-id' }] },
            }
          }
          if (method === 'account/login/cancel') stats.cancelled++
          if (method === 'account/logout') stats.logout++
          return {}
        },
        async completed(id, signal) {
          if (id !== loginId || signal.aborted) return false
          return new Promise<boolean>((resolve) => {
            const finish = (ok: boolean) => {
              signal.removeEventListener('abort', stop)
              if (reply === finish) reply = undefined
              resolve(ok)
            }
            const stop = () => finish(false)
            reply = finish
            signal.addEventListener('abort', stop, { once: true })
          })
        },
        async close() {
          stats.closed++
        },
      }
    },
    async clear(slot) {
      sessions.delete(slot)
    },
  }
  return { stats, provider }
}
