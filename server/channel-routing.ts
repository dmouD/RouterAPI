import { allowsModel, type KeyScope } from '../src/lib/workspace.ts'
import type { ChannelRecord } from './channels.ts'
import { requireThat } from './config.ts'
import type { APIKey } from './repository.ts'
import { PlanSessions } from './chatgpt/plan-sessions.ts'

type Candidate = ChannelRecord & { quotaTier?: number }

type Active = {
  owner: string
  scope: KeyScope
  keyId: string
  channelId: string
  upstreamId: string
  model: string
  accountId?: string
  inFlight: number
  upstreamInFlight: number
  controller: AbortController
}

// 每个独立 RouterAPI 实例共用一个计数器，包含网关流式请求和智商测试。
export class ChannelTraffic {
  readonly sessions = { api: new PlanSessions(), chatgpt: new PlanSessions() }
  private active = new Set<Active>()
  private upstreams = new Map<string, number>()
  private weights = new Map<string, number[]>()

  get inFlight() {
    return this.active.size
  }

  activeSessions(scope: 'all' | KeyScope) {
    return scope === 'all'
      ? this.sessions.api.active() + this.sessions.chatgpt.active()
      : this.sessions[scope].active()
  }

  // 调度器内部只传递匿名占用数。不同用户的同名默认渠道各自计算。
  channelLoads() {
    const counts = new Map<string, { owner: string; channelId: string; count: number }>()
    for (const { owner, channelId } of this.active) {
      const key = owner + ':' + channelId
      const entry = counts.get(key) ?? { owner, channelId, count: 0 }
      entry.count++
      counts.set(key, entry)
    }
    return [...counts.values()]
  }

  snapshot() {
    return { inFlight: this.inFlight, upstreams: new Map(this.upstreams) }
  }

  count(owner: string, channelId: string, accountId?: string) {
    let n = 0
    for (const slot of this.active)
      if (
        slot.owner === owner &&
        slot.channelId === channelId &&
        (!accountId || slot.accountId === accountId)
      )
        n++
    return n
  }

  private choose(owner: string, model: string, channels: Candidate[], preferred?: string) {
    const candidates = channels.filter(
      (c) =>
        (!preferred || preferred === c.id) &&
        (!c.maxConcurrency || this.count(owner, c.id) < c.maxConcurrency),
    )
    requireThat(candidates.length, 429, '渠道已达到并发上限，请稍后重试', 'channel_limit')
    const priority = Math.max(...candidates.map((c) => c.priority))
    const preferredPriority = candidates.filter((c) => c.priority === priority)
    const tier = Math.min(...preferredPriority.map((c) => c.quotaTier ?? 0))
    const top = preferredPriority.filter((c) => (c.quotaTier ?? 0) === tier)
    if (top.length === 1) return top[0]
    // 同优先级平滑加权轮询。缓存以候选集区分，权限、权重或可用性变化不沿用其他集合的位置。
    const key = JSON.stringify([owner, model, top.map((c) => [c.id, c.weight])])
    const scores = this.weights.get(key) ?? top.map(() => 0)
    let winner = 0
    let sum = 0
    for (const [i, c] of top.entries()) {
      sum += c.weight
      scores[i] += c.weight
      if (scores[i] > scores[winner]) winner = i
    }
    scores[winner] -= sum
    this.weights.delete(key)
    this.weights.set(key, scores)
    if (this.weights.size > 2048) this.weights.delete(this.weights.keys().next().value!)
    return top[winner]
  }

  async run<T>(
    key: APIKey,
    model: string,
    channels: Candidate[],
    preferred: string | undefined,
    dispatch: (channel: ChannelRecord, slot: Active) => Promise<T>,
  ): Promise<T> {
    requireThat(channels.length, 503, '没有可调度的渠道', 'no_channel')
    if (key.maxConcurrency) {
      let running = 0
      for (const slot of this.active) if (slot.keyId === key.id) running++
      requireThat(running < key.maxConcurrency, 429, '密钥已达到并发上限，请稍后重试', 'key_limit')
    }
    // 检查和占用之间不得异步等待，整个请求（含同渠道内的切换）仅占一个名额。
    const channel = this.choose(key.owner, model, channels, preferred)
    const slot: Active = {
      owner: key.owner,
      scope: key.scope,
      keyId: key.id,
      channelId: channel.id,
      upstreamId: channel.upstreamId,
      inFlight: this.active.size + 1,
      upstreamInFlight: (this.upstreams.get(channel.upstreamId) ?? 0) + 1,
      model,
      controller: new AbortController(),
    }
    this.active.add(slot)
    this.upstreams.set(slot.upstreamId, slot.upstreamInFlight)
    try {
      return await dispatch(channel, slot)
    } finally {
      this.active.delete(slot)
      const count = this.upstreams.get(slot.upstreamId) ?? 0
      if (count <= 1) this.upstreams.delete(slot.upstreamId)
      else this.upstreams.set(slot.upstreamId, count - 1)
    }
  }

  stopUpstream(upstreamId: string, names?: ReadonlySet<string>) {
    for (const slot of this.active) {
      if (
        slot.scope === 'api' &&
        slot.upstreamId === upstreamId &&
        (!names || names.has(slot.model))
      )
        slot.controller.abort('upstream')
    }
  }
  stopKey(keyId: string) {
    for (const slot of this.active) if (slot.keyId === keyId) slot.controller.abort()
  }
  stopAccount(owner: string, scope: KeyScope, id: string) {
    for (const slot of this.active)
      if (slot.owner === owner && slot.scope === scope && slot.accountId === id)
        slot.controller.abort()
  }
  stopChannel(owner: string, id: string) {
    for (const slot of this.active)
      if (slot.owner === owner && slot.channelId === id) slot.controller.abort()
  }
  restrict(owner: string, id: string, models: string[]) {
    for (const slot of this.active)
      if (slot.owner === owner && slot.channelId === id && !allowsModel(models, slot.model))
        slot.controller.abort()
  }
  close() {
    for (const slot of this.active) slot.controller.abort()
    this.weights.clear()
    this.sessions.api.clear()
    this.sessions.chatgpt.clear()
  }
}
