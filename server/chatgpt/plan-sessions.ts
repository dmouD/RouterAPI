import { AFFINITY_TTL_MS } from '../../src/lib/plan-scheduler.ts'
import { digest } from '../store.ts'
import type { DiagnosticReason } from '../../src/lib/diagnostic-events.ts'
import type { SessionDecision } from '../../src/lib/admin-cache.ts'

export type SessionTarget = { channelId: string; accountId: string; outcome?: DiagnosticReason }
export type Assignment = {
  decision: SessionDecision
  previous?: SessionTarget
  manual: boolean
  target: SessionTarget
}

const maxSessions = 2048
const maxTurnStates = 8

// 入池编号在重新入池或恢复调度时会更新。显式指定账号只影响本次转发，不改自动分配。
class PlanSession {
  at: number
  private binding?: { membership: string; pending: number; confirmed: boolean }
  private route?: { membership: string; states: Set<string> }

  private last?: SessionTarget
  private manual = false
  private expired: boolean
  constructor(now: number, expired = false) {
    this.at = now
    this.expired = expired
  }

  // 仅同步本地统计的起点。API 前序响应也会建立绑定，指向的账号不计为一次自动换号。
  rememberTarget(target: SessionTarget) {
    this.last = target
    this.manual = false
  }

  // 仅供分析，不参与账号选择。只在自动调度实际落到账号时调用，绝不接收客户端标识或续轮数据。
  track(target: SessionTarget, policy: 'bound' | 'selected' | 'rotated'): Assignment {
    const previous = this.last
    const decision: SessionDecision = !previous
      ? this.expired
        ? 'expired'
        : 'new'
      : !this.binding
        ? 'unbound'
        : policy === 'bound'
          ? 'reused'
          : policy === 'rotated' && previous.channelId === target.channelId
            ? 'rotated'
            : 'reassigned'
    const manual = this.manual
    this.rememberTarget(target)
    return { previous, target, decision, manual }
  }

  get membership() {
    return this.binding?.membership
  }

  forget(members: ReadonlySet<string>) {
    // 显式指定账号可能只改变轮内状态，不能连带清理其他渠道的自动分配。
    if (this.binding && members.has(this.binding.membership)) {
      this.binding = undefined
      this.manual = true
    }
    if (this.route && members.has(this.route.membership)) this.route = undefined
  }

  begin(membership: string, pinned: boolean, incoming?: string) {
    this.at = Date.now()
    // 首次选择后立即预留，确保并发到达的同会话请求共用账号。全部失败才释放预留。
    if (!pinned && this.binding?.membership !== membership)
      this.binding = { membership, pending: 0, confirmed: false }
    const binding = pinned ? undefined : this.binding
    if (binding) binding.pending++

    // 只回传本会话、本次入池期间实际收到的轮内状态。换号时连同旧摘要一起丢弃。
    if (this.route?.membership !== membership) this.route = { membership, states: new Set() }
    const route = this.route
    const hash = incoming && digest(incoming)
    const known = hash && route.states.has(hash) ? hash : undefined
    return {
      turnState: known ? incoming : undefined,
      finish: (success: boolean, next?: string) => {
        if (binding && this.binding === binding) {
          binding.pending--
          if (success) binding.confirmed = true
          else if (!binding.pending && !binding.confirmed) this.binding = undefined
        }
        if (!success || this.route !== route) return
        this.at = Date.now()
        // Codex 在一次任务的多次工具往返中可能始终回传首个状态，保留最近使用过的摘要。
        for (const state of [known, next && digest(next)]) {
          if (!state) continue
          route.states.delete(state)
          route.states.add(state)
          if (route.states.size > maxTurnStates) {
            const oldest = route.states.values().next().value
            if (oldest) route.states.delete(oldest)
          }
        }
      },
    }
  }
}

export class PlanSessions {
  private entries = new Map<string, PlanSession>()

  get(owner: string, model: string, identity?: string | null) {
    const value = identity?.trim()
    if (!value) return
    const key = `${owner}:${model}:${digest(value)}`
    const now = Date.now()
    const entry = this.entries.get(key)
    const session =
      entry && now - entry.at < AFFINITY_TTL_MS ? entry : new PlanSession(now, !!entry?.membership)
    this.entries.delete(key)
    this.entries.set(key, session)
    if (this.entries.size > maxSessions) {
      const oldest = this.entries.keys().next().value
      if (oldest) this.entries.delete(oldest)
    }
    return session
  }

  active(now = Date.now()) {
    let count = 0
    for (const session of this.entries.values())
      if (session.membership && now - session.at < AFFINITY_TTL_MS) count++
    return count
  }

  clear(owner?: string) {
    // 在途请求只更新旧对象，无法在手动调序后重新写回旧绑定。
    if (!owner) return this.entries.clear()
    for (const key of this.entries.keys()) if (key.startsWith(owner + ':')) this.entries.delete(key)
  }

  clearMembers(owner: string, members: ReadonlySet<string>) {
    for (const [key, session] of this.entries)
      if (key.startsWith(owner + ':')) session.forget(members)
  }
}
