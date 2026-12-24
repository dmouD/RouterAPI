import { z } from 'zod'
import type { Config } from './config.ts'
import { isPlanTask, type Usage } from '../src/lib/workspace.ts'
import { id, type Store } from './store.ts'
import type { Identity, SavedAccount } from './repository.ts'

const count = z.number().int().nonnegative().catch(0)
const info = z.object({
  id: z.string().max(512).optional(),
  status: z.string().optional(),
  usage: z
    .object({
      input_tokens: count,
      output_tokens: count,
      input_tokens_details: z.object({ cached_tokens: count }).nullish(),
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

export type Trace = {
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
  const cached = Math.min(input, parsed?.usage?.input_tokens_details?.cached_tokens ?? 0)
  const price =
    !isPlanTask(trace.task) && Object.hasOwn(config.rates, trace.model)
      ? config.rates[trace.model]
      : undefined
  const cost =
    price && parsed?.usage
      ? ((input - cached) * price.input +
          cached * (price.cached ?? price.input) +
          output * price.output) /
        1e6
      : null
  const { key } = trace
  db.run(
    'INSERT INTO usage VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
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
    Date.now() - trace.start,
    input,
    output,
    cached,
    status,
    trace.endpoint,
    trace.ip,
    cost,
  )
  if (account && status === 200 && parsed?.id) {
    db.run(
      'INSERT OR REPLACE INTO bindings SELECT owner,?,id,? FROM accounts WHERE owner=? AND id=? AND sealed=?',
      parsed.id,
      Date.now(),
      key.owner,
      account.id,
      account.sealed,
    )
  }
}
