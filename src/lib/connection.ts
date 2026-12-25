import * as z from 'zod/mini'
import { apiRequest, post } from './api.ts'
import { grantDiagnostic } from './grant.ts'
import type { Line } from './workspace.ts'

const path = 'chatgpt/connect/'
const progress = z.object({
  flow: z.string().check(z.regex(/^[a-f0-9]{32}$/)),
  phase: z.enum(['locked', 'creating', 'waiting', 'checking', 'verified', 'failed']),
  until: z.number(),
  opened: z.boolean(),
  manual: z.optional(z.boolean()),
  canResume: z.optional(z.boolean()),
  diagnostic: z.optional(grantDiagnostic),
  needsConsent: z.optional(z.boolean()),
  message: z.optional(z.string()),
  email: z.optional(z.string()),
})
const launch = z.extend(progress, {
  url: z
    .string()
    .check(
      z.regex(
        /^(?:http:\/\/127\.0\.0\.1:\d{1,5}\/auth\/start\?ticket=[a-f0-9]{32}|https:\/\/auth\.openai\.com\/api\/accounts\/authorize\?.+)$/,
      ),
    ),
})
export type Progress = z.infer<typeof progress>

export const lockExit = (line: Line, profileId?: string) =>
  post(path + 'lock', { lineId: line.id, exitIp: line.exitIp, profileId, confirm: true }, progress)
export const generateLink = (flow: string, newAccount = false) =>
  post(path + 'generate', { flow, confirm: true, newAccount: newAccount || undefined }, launch)
export const checkProgress = (flow: string) => post(path + 'progress', { flow }, progress)
export const submitConnectionCallback = (flow: string, callbackUrl: string) =>
  post(path + 'callback', { flow, callbackUrl }, progress)
export const saveConnection = (flow: string) =>
  post(path + 'complete', { flow, confirm: true }, z.object({ id: z.string() }))

export function discardConnection(flow: string) {
  // 关闭弹窗和页面离开时尽力撤销。断网、崩溃时由服务端到期清理。
  void apiRequest(path + 'cancel', { flow }, undefined, true).catch(() => {})
}

export function formatCheckTime(time: number) {
  const date = new Date(time)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}年${pad(date.getMonth() + 1)}月${pad(date.getDate())}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`
}
