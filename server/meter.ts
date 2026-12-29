import { z } from 'zod'
import type { Config } from './config.ts'
import { isPlanTask, type Usage } from '../src/lib/workspace.ts'
import { id, type Store } from './store.ts'
import type { Identity, SavedAccount } from './repository.ts'

const count = z.number().int().nonnegative()
const info = z.object({
  id: z.string().max(512).optional(),
  status: z.string().optional(),
  usage: z
    .object({
      input_tokens: count.catch(0),
      output_tokens: count.catch(0),
      input_tokens_details: z.object({ cached_tokens: count.nullable().catch(null) }).nullish(),
    })
    .nullish(),
})
export const textContent = (data: unknown) => {
  const parsed = z
    .object({
      output: z.array(
        z.object({
          content: z
            .array(
              z.object({
                type: z.string(),
                text: z.string().optional(),
              }),
            )
            .optional(),
        }),
      ),
    })
    .safeParse(data)
  if (!parsed.success) return ''
  return parsed.data.output
    .flatMap((item) => item.content ?? [])
    .filter((c) => c.type === 'output_text')
    .map((c) => c.text ?? '')
    .join('')
    .trim()
}

export type LineAttempt = { id?: string; start?: number }
export type Trace = {
  line?: LineAttempt
  channelId?: string
  channelName?: string
  upstreamId?: string
  targetModel?: string
  key: Identity
  accountName: string
  model: string
  endpoint: string
  stream: boolean
  strength: string
  ip: string
  task: Usage['task']
  variant: boolean
  start: number
}
export function measure(
  db: Store,
  config: Config,
  trace: Trace,
  status: number,
  data: unknown,
  account?: SavedAccount,
) {
  const parsed = info.safeParse(data).data
  const input = parsed?.usage?.input_tokens ?? 0
  const output = parsed?.usage?.output_tokens ?? 0
  const reported = parsed?.usage?.input_tokens_details?.cached_tokens
  const cacheReported = reported != null && reported <= input
  const cached = Math.min(input, reported ?? 0)
  const billingModel = trace.targetModel ?? trace.model
  const price =
    !isPlanTask(trace.task) &&
    (trace.upstreamId ?? 'default') === 'default' &&
    Object.hasOwn(config.rates, billingModel)
      ? config.rates[billingModel]
      : undefined
  const cost =
    price && parsed?.usage
      ? ((input - cached) * price.input +
          cached * (price.cached ?? price.input) +
          output * price.output) /
        1e6
      : null
  const { key } = trace
  const end = Date.now()
  db.run(
    `INSERT INTO usage(id,owner,keyId,keyName,accountName,model,stream,task,strength,variant,
        time,duration,input,output,cached,cacheReported,status,endpoint,ip,cost,lineId,lineDuration,channelId,channelName)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id(),
    key.owner,
    key.id,
    key.name,
    trace.accountName,
    trace.model,
    +trace.stream,
    trace.task,
    trace.strength,
    +trace.variant,
    trace.start,
    Math.max(0, end - trace.start),
    input,
    output,
    cached,
    +cacheReported,
    status,
    trace.endpoint,
    trace.ip,
    cost,
    trace.line?.id ?? null,
    trace.line?.id ? Math.max(0, end - (trace.line.start ?? trace.start)) : null,
    trace.channelId ?? null,
    trace.channelName ?? null,
  )
  if (account && status === 200 && parsed?.id) {
    db.run(
      'INSERT OR REPLACE INTO bindings(owner,response,accountId,time,publicModel,targetModel) SELECT owner,?,id,?,?,? FROM accounts WHERE owner=? AND id=? AND sealed=? AND channelId=?',
      parsed.id,
      Date.now(),
      trace.model,
      billingModel,
      key.owner,
      account.id,
      account.sealed,
      account.channelId,
    )
  }
}
