import type { IncomingMessage, ServerResponse } from 'node:http'
import type { GrantDiagnostic } from '../../src/lib/grant.ts'
import { Problem, requireThat } from '../config.ts'
import { requireResourceSlot, ResourceQuotaExceeded } from '../resource-quotas.ts'
import { id, type Store } from '../store.ts'
import {
  listen,
  prepareManual,
  redirect,
  type CallbackResult,
  type Loopback,
  type ManualFlow,
} from './loopback.ts'
import { enabled, PlanOAuth, RejectedCode, type Attempt, type Credentials } from './oauth.ts'
import type { BrowserLine, Profile, Profiles } from './profiles.ts'

const lifetime = 10 * 60 * 1000
const expired = '连接已过期或被取消，请重新确认出口'
type Session = { owner: string; sid: string; origin: string }
type Binding = Session & { manual?: boolean }
type Registration = Session & { line: BrowserLine; clientId: string; until: number }
type Progress =
  | { phase: 'locked' | 'creating' | 'waiting' | 'checking' }
  | { phase: 'failed'; message: string; diagnostic?: GrantDiagnostic }
  | { phase: 'verified'; data: Credentials; oauth: PlanOAuth }
type Connection = {
  flow: string
  line: BrowserLine
  progress: Progress
  retry?: { clientId: string; subject?: string }
}
type Pending = {
  owner: string
  sid: string
  origin: string
  remote: boolean
  timer: NodeJS.Timeout
  until: number
  flow?: string
  prior?: Profile
  listener?: Loopback
  manual?: ManualFlow
  connection?: Connection
}

function view(item: Pending, connection: Connection) {
  const progress = connection.progress
  return {
    flow: connection.flow,
    until: item.until,
    phase: progress.phase,
    opened: !!item.listener?.started(),
    ...(item.remote ? { manual: true } : {}),
    ...(!item.prior && connection.retry && !connection.retry.subject ? { canResume: true } : {}),
    ...(progress.phase === 'failed'
      ? {
          message: progress.message,
          needsConsent: !!connection.retry?.subject,
          diagnostic: progress.diagnostic,
        }
      : {}),
    ...(progress.phase === 'verified' ? { email: progress.data.email } : {}),
  }
}

// 一个工作空间会话只保留一次待处理授权。浏览器不能提交回调地址或指定上游客户端。
export class Authorization {
  private pending = new Map<string, Pending>()
  private retries = new Map<string, { until: number; clientId: string }>()
  // 关窗时销毁整次授权，单独保留短期的注册编号。不能用它登录或调用模型。
  private registrations = new Map<string, Registration>()
  private profiles: Profiles
  private personal: PlanOAuth
  private db: Store
  private closed = false
  constructor(db: Store, profiles: Profiles, personal: PlanOAuth) {
    this.db = db
    this.profiles = profiles
    this.personal = personal
  }
  private alive(binding: Session) {
    return (
      !this.closed &&
      !!this.db.one(
        'SELECT 1 FROM sessions WHERE owner=? AND hash=? AND expires>?',
        binding.owner,
        binding.sid,
        Date.now(),
      )
    )
  }
  private active(item: Pending) {
    return this.pending.get(item.sid) === item && item.until > Date.now() && this.alive(item)
  }
  cancel(sid: string, flow?: string) {
    const item = this.pending.get(sid)
    if (flow && item?.connection?.flow !== flow && item?.flow !== flow) return
    if (item) {
      clearTimeout(item.timer)
      this.pending.delete(sid)
      item.listener?.close()
      item.manual = undefined
      const progress = item.connection?.progress
      if (progress?.phase === 'verified') void progress.oauth.revoke(progress.data)
    }
    this.retries.delete(sid)
  }
  logout(sid: string) {
    this.cancel(sid)
    this.registrations.delete(sid)
  }
  cancelProfile(profileId: string) {
    for (const item of this.pending.values())
      if (item.prior?.id === profileId) this.cancel(item.sid)
  }
  clean() {
    for (const item of this.pending.values()) if (!this.active(item)) this.cancel(item.sid)
    for (const [sid, retry] of this.retries) if (retry.until <= Date.now()) this.retries.delete(sid)
    for (const [sid, registration] of this.registrations)
      if (registration.until <= Date.now() || !this.alive(registration))
        this.registrations.delete(sid)
  }
  close() {
    this.closed = true
    for (const sid of this.pending.keys()) this.cancel(sid)
    this.registrations.clear()
    this.retries.clear()
  }

  private reserve(binding: Binding, profileId?: string, connection?: Connection) {
    const { sid, owner } = binding
    requireThat(this.alive(binding), 401, '工作空间登录已过期')
    const prior = profileId ? this.profiles.load(owner, profileId) : undefined
    if (!prior) requireResourceSlot(this.db, owner, 'profiles')
    requireThat(!prior?.lineId || connection, 409, '此账号已绑定 ISP，请在我的号池重新确认出口')
    this.cancel(sid)
    requireThat(this.pending.size < 32, 429, '同时等待授权的连接过多，请稍后再试')
    const timer = setTimeout(() => this.cancel(sid), lifetime)
    timer.unref()
    const item: Pending = {
      owner: binding.owner,
      sid: binding.sid,
      origin: binding.origin,
      remote: !!binding.manual,
      timer,
      until: Date.now() + lifetime,
      prior,
      connection,
    }
    this.pending.set(sid, item)
    return item
  }
  private async open(item: Pending, retryId?: string) {
    const listener: Loopback = await listen({
      origin: item.origin,
      hostId: this.profiles.host(),
      saved: item.prior?.data,
      retryId,
      onResult: item.connection
        ? (result) => void this.verifyConnection(item, listener, result)
        : undefined,
      consent:
        !!item.connection?.retry?.subject ||
        !!(item.prior?.data.tokens && !enabled(item.prior.data)),
      active: () => this.active(item),
      onError: () => {
        if (this.pending.get(item.sid) === item && item.listener === listener) this.cancel(item.sid)
      },
    })
    item.listener = listener
    return listener
  }

  async start(binding: Binding, profileId?: string, retry = false) {
    const { sid } = binding
    const last = this.retries.get(sid)
    const retryId =
      retry && last && last.until > Date.now() && !profileId ? last.clientId : undefined
    if (retry) requireThat(retryId, 409, '请重新发起登录')
    const item = this.reserve(binding, profileId)
    try {
      if (item.remote) {
        const flow = id()
        const manual = prepareManual({
          hostId: this.profiles.host(),
          saved: item.prior?.data,
          retryId,
          consent: !!(item.prior?.data.tokens && !enabled(item.prior.data)),
        })
        item.flow = flow
        item.manual = manual
        return { flow, url: manual.url, until: item.until, manual: true as const }
      }
      return { launch: (await this.open(item, retryId)).ticket }
    } catch (error) {
      if (this.pending.get(sid) === item) this.cancel(sid)
      throw error
    }
  }

  async submitDirect(binding: Binding, flow: string, callbackUrl: string) {
    const { sid, owner, origin } = binding
    const item = this.pending.get(sid)
    requireThat(
      item &&
        !item.connection &&
        item.remote &&
        item.flow === flow &&
        item.manual &&
        item.owner === owner &&
        item.origin === origin &&
        this.active(item),
      410,
      '本次连接已过期或会话已变更，请重新发起连接',
    )
    const result = item.manual.parse(callbackUrl)
    let notice = 'failed'
    try {
      if (!result) {
        notice = 'cancelled'
        return { notice }
      }
      if (result === 'invalid') {
        notice = 'invalid'
        return { notice }
      }
      const data = await this.personal.exchange(item.manual.attempt, result)
      if (!this.active(item)) {
        await this.personal.revoke(data)
        throw new Problem(410, '本次连接已过期或会话已变更，请重新发起连接')
      }
      try {
        this.profiles.save(owner, data, item.prior)
      } catch (error) {
        await this.personal.revoke(data)
        notice = error instanceof ResourceQuotaExceeded ? 'quota' : 'mismatch'
        return { notice }
      }
      notice = 'connected'
      return { notice }
    } catch (error) {
      if (error instanceof RejectedCode && !item.prior && this.active(item)) {
        notice = 'retry'
        return { notice }
      }
      if (error instanceof Problem && error.status === 410) throw error
      notice = 'failed'
      return { notice }
    } finally {
      if (this.pending.get(sid) === item) {
        this.cancel(sid)
        if (notice === 'retry' && result && result !== 'invalid')
          this.retries.set(sid, { until: Date.now() + lifetime, clientId: result.clientId })
      }
    }
  }

  async navigate(binding: Binding, req: IncomingMessage, res: ServerResponse, path: string) {
    const { sid, owner, origin } = binding
    const item = this.pending.get(sid)
    const ticket = new URL(req.url ?? '/', origin).searchParams.get('ticket')
    const back = (notice: string) => redirect(res, '/chatgpt?notice=' + notice)
    if (
      !item?.listener ||
      item.connection ||
      item.owner !== owner ||
      item.origin !== origin ||
      !this.active(item) ||
      !ticket
    )
      return back('expired')
    if (path === '/api/chatgpt/authorize') {
      if (!item.listener.open(ticket, res)) back('expired')
      return
    }
    const result = item.listener.take(ticket)
    if (result === undefined) return back('expired')
    let notice = 'failed'
    try {
      if (!result) return back('cancelled')
      if (result === 'invalid') return back('invalid')
      const data = await this.personal.exchange(item.listener.attempt, result)
      if (!this.active(item)) {
        await this.personal.revoke(data)
        return back('expired')
      }
      try {
        this.profiles.save(owner, data, item.prior)
      } catch (error) {
        await this.personal.revoke(data)
        return back(error instanceof ResourceQuotaExceeded ? 'quota' : 'mismatch')
      }
      notice = 'connected'
    } catch (error) {
      if (error instanceof RejectedCode && !item.prior && this.active(item)) notice = 'retry'
    } finally {
      if (this.pending.get(sid) === item) {
        this.cancel(sid)
        if (notice === 'retry' && result && result !== 'invalid')
          this.retries.set(sid, { until: Date.now() + lifetime, clientId: result.clientId })
      }
    }
    back(notice)
  }

  async lock(
    binding: Binding,
    line: BrowserLine,
    profileId: string | undefined,
    recheck: () => Promise<unknown>,
  ) {
    this.profiles.checkLine(binding.owner, line)
    const connection: Connection = { flow: id(), line, progress: { phase: 'locked' } }
    // 在异步复检前确定顺序，较慢的旧检查不能覆盖其他标签后来发起的授权。
    const item = this.reserve(binding, profileId, connection)
    try {
      await recheck()
      requireThat(this.active(item), 410, expired)
      this.profiles.checkLine(binding.owner, line)
      const last = this.registrations.get(binding.sid)
      if (
        !item.prior &&
        last &&
        last.until > Date.now() &&
        last.owner === binding.owner &&
        last.origin === binding.origin &&
        last.line.lineId === line.lineId &&
        last.line.exitIp === line.exitIp
      )
        connection.retry = { clientId: last.clientId }
      return view(item, connection)
    } catch (error) {
      this.cancel(binding.sid, connection.flow)
      throw error
    }
  }
  private find(binding: Session, flow: string) {
    const item = this.pending.get(binding.sid)
    const connection = item?.connection
    requireThat(
      item &&
        connection?.flow === flow &&
        item.owner === binding.owner &&
        item.origin === binding.origin &&
        this.active(item),
      410,
      expired,
    )
    try {
      this.profiles.checkLine(item.owner, connection.line)
    } catch {
      this.cancel(item.sid)
      throw new Problem(410, '锁定的 ISP 出口已变化或不可用，请重新确认出口')
    }
    return { item, connection }
  }
  async generate(binding: Binding, flow: string, newAccount = false) {
    const { item, connection } = this.find(binding, flow)
    const before = connection.progress
    requireThat(
      before.phase === 'locked' || before.phase === 'failed' || before.phase === 'waiting',
      409,
      '正在核验授权，请先刷新进度',
    )
    if (newAccount) {
      requireThat(
        !item.prior && connection.retry && !connection.retry.subject,
        409,
        '该连接不能更换注册，请返回原账号',
      )
      this.registrations.delete(item.sid)
      connection.retry = undefined
    }
    connection.progress = { phase: 'creating' }
    item.listener?.close()
    item.listener = undefined
    item.manual = undefined
    try {
      if (item.remote) {
        const manual = prepareManual({
          hostId: this.profiles.host(),
          saved: item.prior?.data,
          retryId: connection.retry?.clientId,
          consent:
            !!connection.retry?.subject || !!(item.prior?.data.tokens && !enabled(item.prior.data)),
          stripSavedTokens: true,
        })
        item.manual = manual
        connection.progress = { phase: 'waiting' }
        return { ...view(item, connection), url: manual.url }
      }
      const listener = await this.open(item, connection.retry?.clientId)
      connection.progress = { phase: 'waiting' }
      return { ...view(item, connection), url: listener.url }
    } catch (error) {
      connection.progress = { phase: 'failed', message: '无法生成授权链接，请重试' }
      throw error
    }
  }
  async submitConnection(binding: Binding, flow: string, callbackUrl: string) {
    const { item, connection } = this.find(binding, flow)
    requireThat(item.remote && item.manual, 409, '请先生成授权链接')
    requireThat(
      connection.progress.phase === 'waiting',
      409,
      '当前状态不可提交回调，请先刷新进度或重新生成链接',
    )
    const source = item.manual
    const result = source.parse(callbackUrl)
    await this.verifyConnection(item, source, result)
    requireThat(this.active(item), 410, expired)
    return view(item, connection)
  }
  progress(binding: Binding, flow: string) {
    const { item, connection } = this.find(binding, flow)
    return view(item, connection)
  }
  // 原窗口可能在后台。收到回调立即兑换一次，进度查询只读取结果。
  private async verifyConnection(
    item: Pending,
    source: { attempt: Attempt },
    result: CallbackResult,
  ) {
    const connection = item.connection
    if (
      (item.listener !== source && item.manual !== source) ||
      connection?.progress.phase !== 'waiting'
    )
      return
    let data: Credentials | undefined
    let oauth: PlanOAuth | undefined
    try {
      this.find(item, connection.flow)
      if (!result || result === 'invalid') {
        connection.progress = {
          phase: 'failed',
          message:
            result === null
              ? '已取消主授权，原有连接保持不变。'
              : '回调信息无效，请重新生成授权链接。',
        }
        return
      }
      connection.progress = { phase: 'checking' }
      // 回调已校验，兑换过程中原标签页也可能刷新。只摘取客户端编号和会话约束。
      if (!item.prior && !connection.retry?.subject) {
        connection.retry = { clientId: result.clientId }
        this.registrations.set(item.sid, {
          owner: item.owner,
          sid: item.sid,
          origin: item.origin,
          line: connection.line,
          clientId: result.clientId,
          until: Date.now() + lifetime,
        })
      }
      // 以本次确认的线路兑换、验证和清理临时授权。重新授权时旧账号仍使用原线路。
      oauth = new PlanOAuth(this.profiles.boundNetwork(item.owner, connection.line))
      data = await oauth.exchange(source.attempt, result)
      this.find(item, connection.flow)
      // 只有当前流程可以清除自己的待完成注册。迟到的结果不能影响新窗口。
      if (!item.prior && !connection.retry?.subject) {
        this.registrations.delete(item.sid)
        connection.retry = undefined
      }
      this.profiles.checkIdentity(item.owner, data, item.prior)
      if (connection.retry?.subject)
        requireThat(
          data.subject === connection.retry.subject,
          409,
          '本次身份与上次核验结果不一致，请选择同一个 ChatGPT 账号。',
        )
      if (!enabled(data)) {
        connection.retry = { clientId: data.clientId, subject: data.subject }
        throw new Problem(403, '仅确认了身份。请在 OpenAI 允许 RouterAPI 使用 ChatGPT 套餐。')
      }
      connection.progress = { phase: 'verified', data, oauth }
    } catch (error) {
      if (data && oauth) void oauth.revoke(data)
      if (!this.active(item)) return
      if (error instanceof RejectedCode) {
        const registration = item.prior
          ? 'existing'
          : source.attempt.clientId
            ? 'resume'
            : 'initial'
        connection.progress = {
          phase: 'failed',
          message:
            registration === 'resume'
              ? '已沿用上次注册，OpenAI 仍未接受新授权码（' +
                error.detail.code +
                '）。请核对 ChatGPT 账号和工作区。若已一致，请查看诊断信息并联系 OpenAI 支持。'
              : error.message,
          diagnostic: { ...error.detail, registration },
        }
      } else {
        connection.progress = {
          phase: 'failed',
          message: error instanceof Problem ? error.message : '主授权核验失败，请重新生成链接。',
        }
      }
    }
  }
  complete(binding: Binding, flow: string) {
    const { item, connection } = this.find(binding, flow)
    const progress = connection.progress
    requireThat(progress.phase === 'verified', 409, '请先完成主授权并核对身份')
    let profileId: string
    try {
      profileId = this.profiles.save(item.owner, progress.data, item.prior, connection.line)
    } catch (error) {
      // 授权核验后若被收紧配额，撤销未保存的临时授权。
      if (error instanceof ResourceQuotaExceeded) this.cancel(item.sid)
      throw error
    }
    // 已确认保存的连接归用户管理，销毁临时会话时不撤销这份授权。
    item.connection = undefined
    this.cancel(item.sid)
    return { id: profileId }
  }
}
