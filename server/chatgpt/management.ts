import { setTimeout as pause } from 'node:timers/promises'
import { z } from 'zod'
import { quota, type Managed } from '../../src/lib/quota.ts'
import { Problem, requireThat } from '../config.ts'
import { id, type Store } from '../store.ts'
import { CodexError, type CodexClient, type CodexProvider } from './codex.ts'
import type { Profiles } from './profiles.ts'
import { matchAccount, readAccount, verifyAccount, readQuota } from './quota.ts'

const lifetime = 10 * 60000
const interval = 5 * 60000
const usageDelay = 2000
const minSyncInterval = 60000
const maxAutoReads = 3
const login = z.object({
  type: z.literal('chatgpt'),
  loginId: z.string().min(1),
  authUrl: z.string().max(16384),
})
const stale = '本次管理授权已结束，请重新发起'
const retry = '未能读取 Codex 额度，将自动重试'
const proxyUnavailable = '绑定的 ISP 不可用或出口 IP 已变化，已暂停本次额度操作（未回退直连）'
const proxyBypassed = '检测到当前 Codex 未经已绑定的 ISP 代理发起请求，已阻止操作以防暴露本机出口'

class ProxyRouteError extends Problem {
  constructor() {
    super(409, proxyUnavailable)
  }
}

const safeDiagnostic = /^[a-z0-9_:/.-]{1,80}$/i

// 仅返回白名单结构的脱敏失败码，绝不暴露上游错误原文、邮箱、令牌或槽位目录。
export function quotaFailureDiagnostic(
  error: unknown,
  client?: Pick<CodexClient, 'proxied' | 'proxyHits' | 'proxyFailures'>,
): string {
  let base = 'unexpected_error'
  if (error instanceof CodexError && safeDiagnostic.test(error.diagnostic)) {
    base = error.diagnostic
  } else if (error instanceof Problem) {
    base = 'problem_' + error.status
  }
  if (!client?.proxied) return base
  if ((client.proxyFailures ?? 0) > 0) return base + '+bridge_socks5_fail'
  if ((client.proxyHits ?? 0) === 0) return base + '+bridge_no_hit'
  return base + '+bridge_ok'
}

function retryMessage(
  error: unknown,
  client?: Pick<CodexClient, 'proxied' | 'proxyHits' | 'proxyFailures'>,
) {
  return `${retry}（${quotaFailureDiagnostic(error, client)}）`
}

function verifyProxyTraffic(proxied: boolean, hits: number, blocked: readonly string[]) {
  if (!proxied || hits > 0) return
  if (blocked.length)
    throw new Problem(502, `Codex 访问了白名单之外的目标地址（${blocked[0]}），已被代理桥接拦截`)
  throw new Problem(502, proxyBypassed)
}
type Session = { owner: string; sid: string; manual?: boolean }
type Pending = {
  owner: string
  sid: string
  manual: boolean
  profileId: string
  slot: string
  flow: string
  until: number
  stop: AbortController
  launch?: string
  callbackUri?: string
  submitting?: boolean
  watched?: Promise<void>
  data?: Managed
  error?: string
}
type Row = {
  owner: string
  profileId: string
  slot: string
  snapshot: string
  checkedAt: number
  nextAt: number
  error: string
  failures: number
}

const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]'])

function sameLoopbackOrigin(target: URL, expected: URL) {
  if (target.protocol !== expected.protocol || target.port !== expected.port) return false
  if (target.username || target.password) return false
  if (target.hostname === expected.hostname) return true
  return (
    (target.hostname === 'localhost' || target.hostname === '127.0.0.1') &&
    (expected.hostname === 'localhost' || expected.hostname === '127.0.0.1')
  )
}

function authorizationUrl(raw: unknown) {
  const parsed = login.safeParse(raw)
  const url = parsed.success ? URL.parse(parsed.data.authUrl) : null
  requireThat(
    parsed.success &&
      url &&
      !url.username &&
      !url.password &&
      !url.hash &&
      ['https://auth.openai.com', 'https://chatgpt.com'].includes(url.origin),
    502,
    'Codex 未提供可用的 OpenAI 授权链接',
  )
  const callbacks = url.searchParams.getAll('redirect_uri')
  let callbackUri: string | undefined
  if (callbacks.length) {
    const callback = URL.parse(callbacks[0])
    requireThat(
      callbacks.length === 1 &&
        callback &&
        callback.protocol === 'http:' &&
        !callback.username &&
        !callback.password &&
        loopbackHosts.has(callback.hostname),
      502,
      'Codex 必须使用本机回环接收管理授权',
    )
    callbackUri = callback.origin + callback.pathname
  }
  return { loginId: parsed.data.loginId, launch: url.href, callbackUri }
}
const context = (row: Pick<Row, 'owner' | 'profileId' | 'slot'>) =>
  ['quota', row.owner, row.profileId, row.slot].join(':')

// 管理授权只用于查询。登录结果在原浏览器确认前属于暂存目录，旧连接继续可用。
export class Management {
  private db: Store
  private profiles: Profiles
  private provider: CodexProvider
  private closed = false
  private pending = new Map<string, Pending>()
  private tasks = new Set<Promise<unknown>>()
  private reads = new Map<string, Promise<void>>()
  private usage = new Map<string, Pick<Row, 'owner' | 'profileId'>>()
  private usageTimer?: NodeJS.Timeout
  private cleaning = new Set<string>()
  constructor(db: Store, profiles: Profiles, provider: CodexProvider) {
    this.db = db
    this.profiles = profiles
    this.provider = provider
  }
  private track<T>(promise: Promise<T>) {
    this.tasks.add(promise)
    const done = () => this.tasks.delete(promise)
    void promise.then(done, done)
    return promise
  }
  private row(owner: string, profileId: string) {
    return this.db.one<Row>(
      'SELECT * FROM chatgpt_management WHERE owner=? AND profileId=?',
      owner,
      profileId,
    )
  }
  status(owner: string, profileId: string): Managed | undefined {
    const row = this.row(owner, profileId)
    if (row) return this.snapshot(row)
  }
  snapshots(owner: string) {
    const rows = this.db.all<Row>('SELECT * FROM chatgpt_management WHERE owner=?', owner)
    return { profiles: rows.map((row) => ({ id: row.profileId, management: this.snapshot(row) })) }
  }
  private snapshot(row: Row): Managed {
    if (!row.nextAt)
      return {
        snapshot: { plan: 'unknown', buckets: [], resetCredits: null },
        checkedAt: 0,
        nextAt: 0,
        error: row.error,
      }
    const snapshot = quota.parse(JSON.parse(this.db.open(context(row), row.snapshot)))
    return { snapshot, checkedAt: row.checkedAt, nextAt: row.nextAt, error: row.error }
  }
  private email(owner: string, profileId: string, linking = false) {
    const profile = this.profiles.load(owner, profileId)
    if (linking)
      requireThat(profile.lockedUntil <= Date.now(), 409, '主授权正在更新，请稍后连接管理授权')
    requireThat(profile.data.tokens && profile.data.email, 409, '请先完成带邮箱的 ChatGPT 主授权')
    return profile.data.email
  }
  private alive(item: Pending) {
    return (
      !this.closed &&
      this.pending.get(item.sid) === item &&
      item.until > Date.now() &&
      !!this.db.one(
        'SELECT 1 FROM sessions WHERE owner=? AND hash=? AND expires>?',
        item.owner,
        item.sid,
        Date.now(),
      )
    )
  }
  private find(binding: Session, flow: string) {
    const item = this.pending.get(binding.sid)
    requireThat(
      item && item.flow === flow && item.owner === binding.owner && this.alive(item),
      409,
      stale,
    )
    return item
  }
  private async resolveProxy(owner: string, profileId: string) {
    try {
      return await this.profiles.managementProxy(owner, profileId)
    } catch (error) {
      if (error instanceof Problem && error.status === 409) throw new ProxyRouteError()
      throw error
    }
  }
  cancel(sid: string, flow?: string) {
    const item = this.pending.get(sid)
    if (!item || (flow && flow !== item.flow)) return
    this.pending.delete(sid)
    item.stop.abort()
    if (item.data) this.retire(item.slot, item.owner, item.profileId)
  }
  private enqueue(slot: string, removeAt = Date.now() + interval) {
    this.db.run('INSERT OR REPLACE INTO chatgpt_cleanup VALUES(?,?)', slot, removeAt)
  }
  private async clear(slot: string) {
    if (this.cleaning.has(slot)) return false
    this.cleaning.add(slot)
    try {
      if (this.db.one('SELECT 1 FROM chatgpt_management WHERE slot=?', slot)) return false
      await this.provider.clear(slot)
      this.db.run('DELETE FROM chatgpt_cleanup WHERE slot=?', slot)
      return true
    } catch {
      this.enqueue(slot)
      return false
    } finally {
      this.cleaning.delete(slot)
    }
  }
  private retire(slot: string, owner?: string, profileId?: string) {
    this.enqueue(slot)
    return this.track(this.signOut(slot, owner, profileId))
  }
  private async signOut(slot: string, owner?: string, profileId?: string) {
    this.usage.delete(slot)
    await this.reads.get(slot)?.catch(() => {})
    let client: CodexClient | undefined
    let proxy: Awaited<ReturnType<Profiles['managementProxy']>>
    let revoked = false
    try {
      let skipRemote = false
      if (owner && profileId) {
        try {
          proxy = await this.resolveProxy(owner, profileId)
        } catch {
          // 绑定 ISP 不可用或账号已移除时，绝不回退直连调用远端注销，仅清理本机隔离目录。
          skipRemote = true
        }
      }
      if (!skipRemote) {
        client = await this.provider.open(slot, false, proxy)
        await client.call('account/logout')
        revoked = true
      }
    } catch {
      /* 本机登录目录仍须清理 */
    } finally {
      await client?.close()
      proxy?.release()
    }
    const removed = await this.clear(slot)
    return { revoked, removed }
  }
  disconnect(owner: string, profileId: string) {
    for (const item of this.pending.values())
      if (item.profileId === profileId && item.owner === owner) this.cancel(item.sid)
    const current = this.row(owner, profileId)
    if (!current) return Promise.resolve({ revoked: true, removed: true })
    this.db.atomic(() => {
      this.enqueue(current.slot)
      this.db.run('DELETE FROM chatgpt_management WHERE slot=?', current.slot)
    })
    return this.track(this.signOut(current.slot, owner, profileId))
  }
  start(binding: Session, profileId: string) {
    return this.track(this.begin(binding, profileId))
  }
  private async begin(binding: Session, profileId: string) {
    this.clean()
    if (this.pending.get(binding.sid)?.error) this.cancel(binding.sid)
    this.email(binding.owner, profileId, true)
    requireThat(
      !this.closed &&
        !this.pending.has(binding.sid) &&
        ![...this.pending.values()].some((p) => p.profileId === profileId || (!p.data && !p.error)),
      409,
      '本机已有管理授权在进行，请先完成或关闭原窗口',
    )
    const item: Pending = {
      owner: binding.owner,
      sid: binding.sid,
      manual: !!binding.manual,
      profileId,
      slot: id(),
      flow: id(),
      until: Date.now() + lifetime,
      stop: new AbortController(),
    }
    this.pending.set(item.sid, item)
    this.enqueue(item.slot, item.until + 60000)
    let client: CodexClient | undefined
    let proxy: Awaited<ReturnType<Profiles['managementProxy']>>
    try {
      proxy = await this.resolveProxy(binding.owner, profileId)
      requireThat(this.alive(item), 409, stale)
      client = await this.provider.open(item.slot, true, proxy)
      requireThat(this.alive(item), 409, stale)
      const { loginId, launch, callbackUri } = authorizationUrl(
        await client.call('account/login/start', { type: 'chatgpt' }),
      )
      requireThat(this.alive(item), 409, stale)
      if (item.manual) requireThat(callbackUri, 502, 'Codex 未提供可用的本机回调地址')
      item.launch = launch
      item.callbackUri = callbackUri
      item.watched = this.track(this.watch(item, client, loginId))
      return item.manual
        ? { flow: item.flow, until: item.until, manual: true as const, url: launch }
        : { flow: item.flow, until: item.until }
    } catch (e) {
      this.cancel(binding.sid, item.flow)
      if (client) await client.close()
      else proxy?.release()
      await this.clear(item.slot)
      throw e instanceof Problem ? e : new Problem(503, '无法启动本机 Codex 管理授权')
    }
  }
  open(binding: Session, flow: string) {
    const item = this.find(binding, flow)
    requireThat(
      item.launch && !item.data && !item.error,
      409,
      '该授权链接已使用，请回原窗口查看进度',
    )
    const url = item.launch
    item.launch = undefined
    return url
  }
  private async watch(item: Pending, initial: CodexClient, loginId: string) {
    let client: CodexClient | undefined = initial
    let signedIn = false
    let verified: Managed | undefined
    const proxied = !!initial.proxied
    let hits = 0
    const blocked: string[] = []
    try {
      signedIn = await client.completed(loginId, item.stop.signal)
      requireThat(signedIn, 409, 'Codex 管理授权已取消或未完成')
      requireThat(this.alive(item), 409, stale)
      item.launch = undefined
      const expected = this.email(item.owner, item.profileId)
      let current = await readAccount(client)
      // Codex app-server 可能先发出 account/login/completed 再重载内存登录态；短暂重试后若仍为空，重开同一隔离槽位读取。
      for (const delay of [80, 160, 320]) {
        if (current || !this.alive(item)) break
        await pause(delay, undefined, { signal: item.stop.signal }).catch(() => {})
        if (!this.alive(item)) break
        current = await readAccount(client)
      }
      if (!current && this.alive(item)) {
        hits += client.proxyHits ?? 0
        blocked.push(...(client.blockedHosts ?? []))
        await client.close()
        client = undefined
        const proxy = await this.resolveProxy(item.owner, item.profileId)
        try {
          client = await this.provider.open(item.slot, false, proxy)
        } catch (err) {
          proxy?.release()
          throw err
        }
        requireThat(this.alive(item), 409, stale)
        current = await readAccount(client)
      }
      requireThat(this.alive(item), 409, stale)
      const plan = matchAccount(current, expected)
      requireThat(this.alive(item), 409, stale)
      let quotaResult: Managed
      try {
        const snapshot = await readQuota(client, plan)
        quotaResult = { snapshot, checkedAt: Date.now(), nextAt: Date.now() + interval, error: '' }
      } catch (e) {
        quotaResult = {
          snapshot: { plan, buckets: [], resetCredits: null },
          checkedAt: 0,
          nextAt: Date.now() + interval,
          error: retryMessage(e, client),
        }
      }
      hits += client.proxyHits ?? 0
      blocked.push(...(client.blockedHosts ?? []))
      verifyProxyTraffic(proxied || !!client.proxied, hits, blocked)
      verified = quotaResult
    } catch (e) {
      if (this.alive(item)) item.error = e instanceof Problem ? e.message : 'Codex 管理授权未完成'
    } finally {
      if (client && (!verified || !this.alive(item))) {
        if (signedIn) await client.call('account/logout').catch(() => {})
        else await client.call('account/login/cancel', { loginId }).catch(() => {})
      }
      await client?.close()
      if (verified && this.alive(item)) item.data = verified
      else await this.clear(item.slot)
    }
  }
  async submitCallback(binding: Session, flow: string, callbackUrl: string) {
    const item = this.find(binding, flow)
    requireThat(item.manual && item.callbackUri, 409, '当前管理授权不需要手动提交回调')
    requireThat(!item.data && !item.error, 409, '管理授权已有结果，请刷新进度')
    requireThat(!item.submitting, 409, '正在提交回调，请稍候')
    requireThat(item.launch, 409, '已提交回调，请等待核对结果或刷新进度')
    const parsed = URL.parse(callbackUrl.trim())
    const expected = new URL(item.callbackUri)
    requireThat(
      parsed &&
        !parsed.username &&
        !parsed.password &&
        !parsed.hash &&
        parsed.protocol === expected.protocol &&
        parsed.hostname === expected.hostname &&
        parsed.port === expected.port &&
        parsed.pathname === expected.pathname &&
        parsed.search.length > 1,
      400,
      '回调地址与本次 Codex 授权不匹配，请完整复制浏览器地址栏中的回调链接',
    )
    item.submitting = true
    try {
      const response = await fetch(parsed.href, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.any([item.stop.signal, AbortSignal.timeout(25000)]),
      }).catch(() => {
        if (!this.alive(item)) throw new Problem(409, stale)
        throw new Problem(502, '无法连接服务器上的 Codex 回调端口，请重新发起管理授权')
      })
      const location = response.headers.get('location')
      await response.body?.cancel().catch(() => {})
      if (response.status >= 400) {
        if (item.watched) await Promise.race([item.watched, pause(150)])
        if (item.error) return this.progress(binding, flow)
        throw new Problem(
          response.status >= 500 ? 502 : 400,
          response.status >= 500
            ? 'Codex 回环服务未接受该回调，请核对链接或重新发起管理授权'
            : 'Codex 回环服务拒绝了该回调，请确认复制的是本次授权的完整回调链接',
        )
      }
      // Codex 兑换成功后返回 302 -> /success，直到收到该同源回环请求后才退出回调服务并发送 account/login/completed。
      if (response.status >= 300 && response.status < 400 && location) {
        const next = URL.parse(location, parsed.href)
        if (next && sameLoopbackOrigin(next, expected) && next.pathname !== expected.pathname) {
          const follow = await fetch(next.href, {
            method: 'GET',
            redirect: 'manual',
            signal: AbortSignal.any([item.stop.signal, AbortSignal.timeout(10000)]),
          }).catch(() => undefined)
          if (follow) {
            await follow.body?.cancel().catch(() => {})
            requireThat(
              follow.status < 500,
              502,
              'Codex 回环服务未能完成授权收尾，请重新发起管理授权',
            )
          }
        }
      }
      item.launch = undefined
      if (item.watched) await Promise.race([item.watched, pause(2000)])
    } finally {
      item.submitting = false
    }
    return this.progress(binding, flow)
  }
  progress(binding: Session, flow: string) {
    const item = this.find(binding, flow)
    return {
      phase: item.data ? 'verified' : item.error ? 'failed' : 'waiting',
      unopened: !!item.launch && !item.error,
      ...(item.manual ? { manual: true } : {}),
      until: item.until,
      error: item.error,
      management: item.data,
    }
  }
  confirm(binding: Session, flow: string) {
    const item = this.find(binding, flow)
    const { owner, profileId, slot, data } = item
    requireThat(data, 409, '请先完成 Codex 管理授权并核对工作区')
    this.email(owner, profileId, true)
    const prior = this.row(owner, profileId)
    this.db.atomic(() => {
      if (prior) this.enqueue(prior.slot)
      this.db.run(
        `INSERT OR REPLACE INTO chatgpt_management(profileId,owner,slot,snapshot,checkedAt,nextAt,error)
        VALUES(?,?,?,?,?,?,?)`,
        profileId,
        owner,
        slot,
        this.db.seal(context(item), JSON.stringify(data.snapshot)),
        data.checkedAt,
        data.nextAt,
        data.error,
      )
      this.db.run('DELETE FROM chatgpt_cleanup WHERE slot=?', slot)
    })
    this.pending.delete(item.sid)
    if (prior) this.track(this.signOut(prior.slot, owner, profileId))
    return data
  }

  private async query(row: Row) {
    const { slot, owner, profileId } = row
    let client: CodexClient | undefined
    let proxy: Awaited<ReturnType<Profiles['managementProxy']>>
    try {
      const email = this.email(owner, profileId)
      proxy = await this.resolveProxy(owner, profileId)
      client = await this.provider.open(slot, false, proxy)
      const plan = await verifyAccount(client, email)
      if (this.closed || this.row(owner, profileId)?.slot !== slot) return
      const snapshot = await readQuota(client, plan)
      if (this.closed) return
      verifyProxyTraffic(!!client.proxied, client.proxyHits ?? 0, client.blockedHosts ?? [])
      const now = Date.now()
      this.db.run(
        `UPDATE chatgpt_management SET snapshot=?,checkedAt=?,nextAt=?,failures=0,error='' WHERE slot=?`,
        this.db.seal(context(row), JSON.stringify(snapshot)),
        now,
        now + interval,
        slot,
      )
    } catch (e) {
      if (this.closed) return
      const proxyRoute = e instanceof ProxyRouteError
      const identity = !proxyRoute && e instanceof Problem && e.status === 409
      const blockedHost = client?.blockedHosts?.[0]
      const explicit =
        identity ||
        proxyRoute ||
        (e instanceof Problem &&
          (e.message === proxyBypassed || e.message.includes('白名单之外的目标地址')))
      const next = identity ? 0 : Date.now() + interval * Math.min(12, 2 ** row.failures)
      const message = explicit
        ? e.message
        : blockedHost
          ? `Codex 访问了白名单之外的目标地址（${blockedHost}），已被代理桥接拦截`
          : retryMessage(e, client)
      if (!explicit && !blockedHost && process.env.VITEST !== 'true') {
        console.error('Codex 额度同步失败:', quotaFailureDiagnostic(e, client))
      }
      this.db.run(
        'UPDATE chatgpt_management SET nextAt=?,failures=failures+1,error=? WHERE slot=?',
        next,
        message,
        slot,
      )
    } finally {
      await client?.close()
      proxy?.release()
    }
  }
  private eligibleUsage(owner: string, profileId: string) {
    return this.db.one<Pick<Row, 'slot' | 'checkedAt'>>(
      "SELECT slot,checkedAt FROM chatgpt_management WHERE owner=? AND profileId=? AND nextAt>0 AND error=''",
      owner,
      profileId,
    )
  }
  // 只排队实际使用过的管理授权。模型请求不等待 Codex，也不根据用量或 429 猜测余额。
  afterUsage(owner: string, profileId: string, status: number) {
    if (this.closed || (status !== 200 && status !== 429)) return
    const row = this.eligibleUsage(owner, profileId)
    if (!row) return
    this.usage.set(row.slot, { owner, profileId })
    this.scheduleUsage()
  }
  private scheduleUsage() {
    if (this.closed || this.usageTimer || !this.usage.size) return
    this.usageTimer = setTimeout(() => {
      this.usageTimer = undefined
      try {
        for (const [slot, { owner, profileId }] of this.usage) {
          if (this.reads.size >= maxAutoReads) break
          if (this.reads.has(slot)) continue
          const row = this.eligibleUsage(owner, profileId)
          if (row?.slot !== slot) {
            this.usage.delete(slot)
            continue
          }
          if (Date.now() - row.checkedAt < minSyncInterval) continue
          void this.refresh(owner, profileId).catch(() => {})
        }
      } catch {
        console.error('套餐调用后未能同步额度，请检查数据库状态')
      } finally {
        this.scheduleUsage()
      }
    }, usageDelay)
    this.usageTimer.unref()
  }
  async refresh(owner: string, profileId: string) {
    const row = this.row(owner, profileId)
    requireThat(row, 409, '请先连接 OS OAuth 管理授权')
    requireThat(row.nextAt > 0, 409, '管理授权已失效，请重新授权')
    let task = this.reads.get(row.slot)
    if (!task) {
      // 手动或定时同步也能消费待更新项。查询期间又发生的用量留给下一轮。
      this.usage.delete(row.slot)
      task = this.track(this.query(row).finally(() => this.reads.delete(row.slot)))
      this.reads.set(row.slot, task)
    }
    await task
    if (this.closed) return
    requireThat(this.row(owner, profileId)?.slot === row.slot, 409, '管理授权已更换或断开')
    return this.status(owner, profileId)
  }
  private clean() {
    for (const item of this.pending.values()) if (!this.alive(item)) this.cancel(item.sid)
  }
  async tick() {
    if (this.closed) return
    this.clean()
    const now = Date.now()
    const stale = this.db.all<{ slot: string }>(
      'SELECT slot FROM chatgpt_cleanup WHERE removeAt<=? LIMIT 5',
      now,
    )
    const due = this.db.all<Pick<Row, 'owner' | 'profileId'>>(
      'SELECT owner,profileId FROM chatgpt_management WHERE nextAt>0 AND nextAt<=? ORDER BY nextAt LIMIT ?',
      now,
      Math.max(0, maxAutoReads - this.reads.size),
    )
    await Promise.allSettled([
      ...stale.map((row) => this.track(this.clear(row.slot))),
      ...due.map((row) => this.refresh(row.owner, row.profileId)),
    ])
  }
  async close() {
    this.closed = true
    clearTimeout(this.usageTimer)
    this.usage.clear()
    for (const sid of this.pending.keys()) this.cancel(sid)
    await Promise.allSettled(this.tasks)
  }
}
