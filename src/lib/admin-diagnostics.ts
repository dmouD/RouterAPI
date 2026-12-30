import * as z from 'zod/mini'
import { diagnosticOutlets, diagnosticReasons, diagnosticStepsSchema } from './diagnostic-events.ts'
import { switchReasons } from './admin-cache.ts'
import { upstreamIdPattern } from './admin-monitor.ts'

const count = z.int().check(z.nonnegative())
const id = z.string().check(z.regex(/^[a-f0-9]{32}$/))
const prefix = z.string().check(z.regex(/^[a-f0-9]{8}$/))
const upstreamId = z.string().check(z.regex(upstreamIdPattern))
const model = z.string().check(z.regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,199}$/))
const outcome = {
  time: count,
  duration: count,
  ttft: z.nullable(count),
  status: z.int().check(z.gte(100), z.lte(599)),
  reason: z.enum(diagnosticReasons),
}
const usage = {
  input: z.nullable(count),
  output: z.nullable(count),
  cached: z.nullable(count),
  cacheInput: z.nullable(count),
}
const summary = z.object({
  id,
  userId: z.nullable(id),
  email: z.nullable(z.string()),
  scope: z.nullable(z.enum(['api', 'chatgpt'])),
  source: z.enum(['gateway', 'benchmark']),
  stream: z.boolean(),
  upstreamId: z.nullable(upstreamId),
  model: z.nullable(model),
  targetModel: z.nullable(model),
  attemptCount: count,
  ...outcome,
})

export const adminDiagnosticsSchema = z.object({
  userId: z.nullable(id),
  items: z.array(summary),
  total: count,
  page: count,
  pageSize: count,
})
export type AdminDiagnosticsData = z.infer<typeof adminDiagnosticsSchema>

export const adminDiagnosticSchema = z.extend(summary, {
  endpoint: z.enum(['/v1/models', '/v1/responses', '/v1/responses/compact', 'other']),
  keyPrefix: z.nullable(prefix),
  channelId: z.nullable(
    z.string().check(z.regex(/^(?:default-api|default-chatgpt|[a-f0-9]{32})$/)),
  ),
  steps: diagnosticStepsSchema,
  ...usage,
  attempts: z.array(
    z.object({
      seq: count,
      accountPrefix: prefix,
      upstreamId,
      model,
      health: z.boolean(),
      outlet: z.nullable(z.enum(diagnosticOutlets)),
      switchReason: z.nullable(z.enum(switchReasons)),
      ...outcome,
      ...usage,
    }),
  ),
})
export type AdminDiagnosticData = z.infer<typeof adminDiagnosticSchema>
