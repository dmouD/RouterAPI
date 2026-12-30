import type { ServerResponse } from 'node:http'
import { z } from 'zod'
import {
  diagnosticRetentionMs,
  type DiagnosticReason,
  type DiagnosticOutlet,
  type DiagnosticStage,
  type DiagnosticStep,
} from '../src/lib/diagnostic-events.ts'
import type { SessionDecision, SwitchReason } from '../src/lib/admin-cache.ts'
import type { Assignment, SessionTarget } from './chatgpt/plan-sessions.ts'
import { explainSwitch } from './session-switch.ts'
import { Problem } from './config.ts'
import { upstreamReason } from './upstream-outcome.ts'
import type { measure } from './meter.ts'
import type { ChannelRecord } from './channels.ts'
import type { APIKey } from './repository.ts'
import { id, type Store } from './store.ts'

type Metered = ReturnType<typeof measure>
type Outcome = { status: number; reason: DiagnosticReason }
type Attempt = Outcome &
  Metered & {
    accountPrefix: string
    outlet?: DiagnosticOutlet
    time: number
    duration: number
    ttft: number | null
    health: boolean
    switchReason?: SwitchReason
  }

const endpoints = new Set(['/v1/responses', '/v1/responses/compact', '/v1/models'])
const healthReasons = new Set<DiagnosticReason>([
  'ok',
  'upstream_limit',
  'upstream_error',
  'invalid_response',
  'incomplete',
  'stream_interrupted',
  'timeout',
])

function localOutcome(error: unknown): Outcome {
  if (error instanceof z.ZodError) return { status: 400, reason: 'invalid_request' }
  if (!(error instanceof Problem)) return { status: 500, reason: 'internal' }
  const { status, diagnosticReason } = error
  if (diagnosticReason) return { status, reason: diagnosticReason }
  if (status === 401) return { status, reason: 'invalid_key' }
  if (status === 403) return { status, reason: 'access_denied' }
  if (status === 409) return { status, reason: 'cancelled' }
  if (status === 499) return { status, reason: 'client_closed' }
  if (status === 504) return { status, reason: 'timeout' }
  return { status, reason: status >= 500 ? 'internal' : 'invalid_request' }
}

// 诊断列表和详情只接收标准范围内的状态码。异常上游状态不能让其他记录无法显示。
function diagnosticStatus(status: number) {
  return Number.isInteger(status) && status >= 100 && status <= 599 ? status : 502
}

// 实际收到非空输出才记录首字延迟。忽略 SSE 注释、响应头、角色、排队事件与空增量。
function contentHasOutput(value: unknown): boolean {
  if (!value || typeof value !== 'object' || !('type' in value)) return false
  if (value.type === 'output_text')
    return 'text' in value && typeof value.text === 'string' && value.text.length > 0
  if (value.type === 'refusal')
    return 'refusal' in value && typeof value.refusal === 'string' && value.refusal.length > 0
  return false
}

function itemHasOutput(value: unknown): boolean {
  if (!value || typeof value !== 'object' || !('type' in value)) return false
  if (value.type === 'function_call' || value.type === 'custom_tool_call')
    return 'name' in value && typeof value.name === 'string' && value.name.length > 0
  return (
    value.type === 'message' &&
    'content' in value &&
    Array.isArray(value.content) &&
    value.content.some(contentHasOutput)
  )
}

function hasOutput(value: unknown): boolean {
  if (!value || typeof value !== 'object' || !('type' in value)) return false
  switch (value.type) {
    case 'response.output_text.delta':
    case 'response.refusal.delta':
    case 'response.function_call_arguments.delta':
    case 'response.custom_tool_call_input.delta':
      return 'delta' in value && typeof value.delta === 'string' && value.delta.length > 0
    case 'response.output_item.done':
      return 'item' in value && itemHasOutput(value.item)
    case 'response.completed': {
      if (!('response' in value)) return false
      const result = value.response
      return (
        !!result &&
        typeof result === 'object' &&
        'output' in result &&
        Array.isArray(result.output) &&
        result.output.some(itemHasOutput)
      )
    }
    default:
      return false
  }
}

export class GatewayAttempt {
  private time = Date.now()
  private accountPrefix: string
  private sent = false
  private responseStatus?: number
  private ttft: number | null = null
  private reason?: DiagnosticReason
  private request: GatewayDiagnostic

  constructor(request: GatewayDiagnostic, accountId: string) {
    this.request = request
    this.accountPrefix = accountId.slice(0, 8)
  }

  sending() {
    this.sent = true
    this.request.mark('connected')
  }

  headers(status: number) {
    this.responseStatus = status
    this.request.mark('headers')
  }

  event(frame: unknown) {
    if (!this.request.stream || this.ttft !== null || !hasOutput(frame)) return
    const now = Date.now()
    this.ttft = Math.max(0, now - this.time)
    this.request.output(now)
  }

  failure(reason: DiagnosticReason) {
    this.reason = reason
  }

  private classify(status: number): DiagnosticReason {
    if (this.reason) return this.reason
    if (status === 200) return 'ok'
    if (status === 499) return 'client_closed'
    if (status === 504) return 'timeout'
    if (!this.sent) {
      if (status === 401 || status === 403) return 'grant'
      if (status === 409) return 'cancelled'
      return 'outlet'
    }
    if (this.responseStatus === undefined) return 'network'
    if (this.responseStatus >= 300) return upstreamReason(this.responseStatus)
    // 套餐有时通过 HTTP 200 的 JSON 或 SSE 事件报告明确的拒绝，按已识别的错误分类。
    if (status >= 400 && status < 500) return upstreamReason(status)
    return 'invalid_response'
  }

  finish(status: number, usage: Metered, outlet?: DiagnosticOutlet) {
    const reason = this.classify(status)
    this.request.record({
      time: this.time,
      duration: Math.max(0, Date.now() - this.time),
      ttft: this.ttft,
      status,
      reason,
      accountPrefix: this.accountPrefix,
      outlet: this.sent ? outlet : undefined,
      health: this.responseStatus !== undefined && healthReasons.has(reason),
      ...usage,
    })
  }
}

// 一次外部调用只产生一个编号。对象中从不保留令牌、用户名、原始路径、会话标识、正文或异常对象。
export class GatewayDiagnostic {
  readonly id = id()
  private time = Date.now()
  private owner?: string
  private keyPrefix?: string
  private scope?: APIKey['scope']
  private inFlight?: number
  private upstreamInFlight?: number
  private channelId?: string
  private upstreamId?: string
  private model?: string
  private targetModel?: string
  private ttft: number | null = null
  stream = false
  private steps: DiagnosticStep[] = [{ stage: 'accepted', ms: 0 }]
  private attempts: Attempt[] = []
  private sessionEvent?: SessionDecision
  private accountChanges = 0
  private channelChanges = 0
  private selectedSession?: SessionTarget
  private switchReason?: SwitchReason

  assignment(db: Store, key: APIKey, change: Assignment) {
    this.sessionEvent ??= change.decision
    const { previous, target } = change
    this.selectedSession = target
    if (!previous) return
    if (previous.channelId !== target.channelId) this.channelChanges++
    if (previous.accountId === target.accountId) return
    this.accountChanges++
    try {
      this.switchReason = explainSwitch(
        db,
        key,
        this.model ?? '',
        change,
        this.attempts.at(-1)?.reason,
      )
    } catch {
      // 账号可能已删除。诊断不能改变调度或阻止已获授权的转发。
      this.switchReason = 'unavailable'
    }
  }

  mark(stage: DiagnosticStage, now = Date.now()) {
    if (this.steps.length < 63 || stage === 'failed' || stage === 'completed')
      this.steps.push({ stage, ms: Math.max(0, now - this.time) })
  }

  authenticated(key: APIKey) {
    this.owner = key.owner
    this.keyPrefix = key.id.slice(0, 8)
    this.scope = key.scope
    this.mark('authenticated')
  }

  skipped(accountId: string, reason: DiagnosticReason) {
    if (this.steps.length >= 16) return
    this.steps.push({
      stage: 'skipped',
      ms: Math.max(0, Date.now() - this.time),
      accountPrefix: accountId.slice(0, 8),
      reason,
    })
  }

  candidates(model: string) {
    // 只有与服务端目录相符的名称才能写入。未匹配的任意请求字段可能不是模型名。
    this.model = model
    this.mark('candidates')
  }

  selected(
    channel: ChannelRecord,
    target: string,
    slot: { inFlight: number; upstreamInFlight: number },
    channels: number,
    accounts: number,
    order = channel.order,
  ) {
    this.channelId = channel.id
    this.upstreamId = channel.upstreamId
    this.targetModel = target
    this.inFlight = slot.inFlight
    this.upstreamInFlight = slot.upstreamInFlight
    this.steps.push({
      stage: 'channel',
      ms: Math.max(0, Date.now() - this.time),
      routing: {
        channels,
        accounts,
        priority: channel.priority,
        weight: channel.weight,
        order,
        protocol: channel.protocol,
      },
    })
    if (target !== this.model) this.mark('mapped')
  }

  attempt(accountId: string, selection: 'bound' | 'pinned' | 'selected') {
    this.mark(this.attempts.length ? 'failover' : selection)
    return new GatewayAttempt(this, accountId)
  }

  output(now: number) {
    if (this.ttft === null) {
      this.ttft = Math.max(0, now - this.time)
      this.mark('output', now)
    }
  }

  record(attempt: Attempt) {
    if (this.selectedSession) this.selectedSession.outcome = attempt.reason
    this.attempts.push({ ...attempt, switchReason: this.switchReason })
    this.selectedSession = undefined
    this.switchReason = undefined
    this.mark('metered')
  }

  save(db: Store, path: string, source: 'gateway' | 'benchmark', failure?: Outcome) {
    const last = this.attempts.at(-1)
    const { status, reason } = failure ?? last ?? { status: 200, reason: 'ok' }
    const now = Date.now()
    this.mark(reason === 'ok' ? 'completed' : 'failed', now)
    const totals = { input: 0, output: 0, cached: 0, cacheInput: 0 }
    for (const a of this.attempts) {
      if (!a.metered) continue
      totals.input += a.input
      totals.output += a.output
      totals.cached += a.cached
      totals.cacheInput += a.cacheInput
    }
    db.atomic(() => {
      db.run(
        `INSERT INTO gateway_requests(
          id,owner,keyPrefix,scope,endpoint,source,channelId,upstreamId,model,targetModel,inFlight,upstreamInFlight,
          time,duration,ttft,status,reason,stream,metered,input,output,cached,cacheInput,steps,sessionEvent,accountChanges,channelChanges)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        this.id,
        this.owner ?? null,
        this.keyPrefix ?? null,
        this.scope ?? null,
        endpoints.has(path) ? path : 'other',
        source,
        this.channelId ?? null,
        this.upstreamId ?? null,
        this.model ?? null,
        this.targetModel ?? null,
        this.inFlight ?? null,
        this.upstreamInFlight ?? null,
        this.time,
        Math.max(0, now - this.time),
        this.ttft,
        diagnosticStatus(status),
        reason,
        +this.stream,
        +this.attempts.some((a) => a.metered),
        totals.input,
        totals.output,
        totals.cached,
        totals.cacheInput,
        JSON.stringify(this.steps),
        this.sessionEvent ?? null,
        this.accountChanges,
        this.channelChanges,
      )
      if (!this.upstreamId || !this.targetModel) return
      for (const [i, a] of this.attempts.entries()) {
        db.run(
          `INSERT INTO gateway_attempts(
            requestId,seq,usageId,accountPrefix,upstreamId,model,time,duration,ttft,status,
            reason,stream,metered,input,output,cached,cacheInput,health,outlet,switchReason)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          this.id,
          i + 1,
          a.usageId,
          a.accountPrefix,
          this.upstreamId,
          this.targetModel,
          a.time,
          a.duration,
          a.ttft,
          diagnosticStatus(a.status),
          a.reason,
          +this.stream,
          +a.metered,
          a.input,
          a.output,
          a.cached,
          a.cacheInput,
          +a.health,
          a.outlet ?? null,
          a.switchReason ?? null,
        )
      }
    })
  }

  outcome(error: unknown): Outcome {
    const local = localOutcome(error)
    const last = this.attempts.at(-1)
    // 取消在途请求时外部 HTTP 可能为 409，而计量使用 499。匹配内部结果和实际拒绝原因。
    if (
      last &&
      (last.status === local.status || (last.status === 499 && local.status === 409)) &&
      !(error instanceof Problem && error.diagnosticReason)
    )
      return { status: local.status, reason: last.reason }
    return local
  }
}

export async function observeGateway<T>(
  db: Store,
  path: string,
  res: ServerResponse | undefined,
  work: (diagnostic: GatewayDiagnostic) => Promise<T>,
) {
  const diagnostic = new GatewayDiagnostic()
  res?.setHeader('x-routerapi-request-id', diagnostic.id)
  let failure: Outcome | undefined
  try {
    return await work(diagnostic)
  } catch (error) {
    failure = diagnostic.outcome(error)
    throw error
  } finally {
    try {
      diagnostic.save(db, path, res ? 'gateway' : 'benchmark', failure)
    } catch {
      // 诊断写入失败不能覆盖原有响应、计量、会话绑定或触发重试。
      db.lastWriteFailure = Date.now()
      console.error('未能写入网关诊断，请检查数据库状态')
    }
  }
}

export function pruneDiagnostics(db: Store, now: number) {
  try {
    db.run('DELETE FROM gateway_requests WHERE time<?', now - diagnosticRetentionMs)
  } catch {
    console.error('未能清理过期网关诊断，请检查数据库状态')
  }
}
