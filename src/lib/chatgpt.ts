import * as z from 'zod/mini'
import { management } from './quota.ts'
import { apiRequest, ApiError, post } from './api.ts'
import { routeFields, type Line } from './workspace.ts'
import { describeOutlet } from './outlet.ts'

const str = z.string()
const check = z.object({
  model: str,
  checkedAt: z.number(),
  status: z.number(),
  duration: z.number(),
})
export type PlanCheck = z.infer<typeof check>
const profile = z.object({
  id: str,
  email: str,
  lineId: z.optional(str),
  exitIp: z.optional(str),
  ...routeFields,
  checks: z.optional(z.array(check)),
  pool: z.optional(z.object({ paused: z.number() })),
  management: z.optional(management),
  label: str,
  active: z.boolean(),
  status: z.enum(['ready', 'identity', 'signed_out']),
})
const state = z.object({
  local: z.boolean(),
  terminalUntil: z.optional(z.nullable(z.number())),
  profiles: z.array(profile),
  welcome: z.boolean(),
})
export const catalog = z.object({ models: z.array(z.object({ slug: str, name: str })) })
const record = z.union([
  z.object({ text: str }),
  z.object({ done: z.literal(true) }),
  z.object({ error: z.object({ status: z.number(), message: str }) }),
])
export type PlanState = z.infer<typeof state>
export type PlanProfile = z.infer<typeof profile>
export type Model = z.infer<typeof catalog>['models'][number]
export type Turn = { role: 'user' | 'assistant'; content: string }
export const usageUrl = 'https://chatgpt.com/settings/usage'
export const planStatus = () => post('chatgpt/status', {}, state)
export const planModels = (id: string) => post('chatgpt/models', { id }, catalog)
export const checkModel = (id: string, model: string) =>
  post('chatgpt/check', { id, model, confirm: true }, check)
export const disconnect = (id: string, forget: boolean) =>
  post('chatgpt/' + (forget ? 'forget' : 'signout'), { id }, z.object({ revoked: z.boolean() }))

export async function authorize(id?: string, retry = false) {
  const { launch } = await post('chatgpt/start', { id, retry }, z.object({ launch: str }))
  window.location.assign('/api/chatgpt/authorize?ticket=' + encodeURIComponent(launch))
}

export async function sendChat(
  id: string,
  model: string,
  input: Turn[],
  signal: AbortSignal,
  append: (text: string) => void,
) {
  const res = await apiRequest('chatgpt/chat', { id, model, input, confirm: true }, signal)
  await readPlanStream(res, signal, append)
}
export async function readPlanStream(
  res: Response,
  signal: AbortSignal,
  append: (text: string) => void,
) {
  const interrupted = new ApiError(502, '回答未完整送达。请检查网络或重新发送。')
  if (!res.body || !res.headers.get('content-type')?.startsWith('application/x-ndjson'))
    throw interrupted
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  const stop = () => void reader.cancel().catch(() => {})
  signal.addEventListener('abort', stop, { once: true })
  let buffer = ''
  try {
    while (true) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) throw interrupted
      buffer += value
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        const part = record.parse(JSON.parse(line))
        if ('text' in part) append(part.text)
        else if ('error' in part) throw new ApiError(part.error.status, part.error.message)
        else return
      }
    }
  } catch (e) {
    if (e instanceof ApiError) throw e
    throw interrupted
  } finally {
    signal.removeEventListener('abort', stop)
    stop()
  }
}

const mgmt = 'chatgpt/management/'
const flowTicket = z.object({ flow: str, until: z.number() })
const managementProgress = z.object({
  phase: z.enum(['waiting', 'verified', 'failed']),
  unopened: z.boolean(),
  until: z.number(),
  error: z.optional(str),
  management: z.optional(management),
})
export type ManagementFlow = z.infer<typeof managementProgress> & { flow: string }
export const beginManagement = (id: string) =>
  post(mgmt + 'start', { id, confirm: true }, flowTicket)
export const pollManagement = (flow: string) =>
  post(mgmt + 'progress', { flow }, managementProgress)
export const saveManagement = (flow: string) =>
  post(mgmt + 'confirm', { flow, confirm: true }, management)
export const refreshQuota = (id: string) => post(mgmt + 'refresh', { id }, management)
export const unlinkManagement = (id: string) =>
  post(
    mgmt + 'disconnect',
    { id, confirm: true },
    z.object({ revoked: z.boolean(), removed: z.boolean() }),
  )
export function cancelManagement(flow: string) {
  void apiRequest(mgmt + 'cancel', { flow }, undefined, true).catch(() => {})
}
export function planOutlet(profile: PlanProfile, lines: Line[]) {
  if (!profile.lineId) return { label: '本机直连 OpenAI', issue: '', notice: '', summary: '' }
  const { current, active, issue, notice, summary } = describeOutlet(profile, lines)
  const label =
    !profile.backupLineId && current
      ? '绑定 ISP · ' + current.name + ' · ' + current.exitIp
      : active
  return { label, issue, notice, summary: profile.backupLineId || issue ? summary : '' }
}

export const poolModels = (profiles: PlanProfile[], lines: Line[]) =>
  profiles.some((p) => p.pool?.paused)
    ? []
    : [
        ...new Set(
          profiles.flatMap((p) =>
            p.pool && p.status === 'ready' && !planOutlet(p, lines).issue
              ? (p.checks?.filter((c) => c.status === 200).map((c) => c.model) ?? [])
              : [],
          ),
        ),
      ]
