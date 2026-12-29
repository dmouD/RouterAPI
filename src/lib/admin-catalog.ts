import * as z from 'zod/mini'

export function upstreamNameKey(name: string) {
  return name.trim().toLowerCase().replace(/\s+/g, ' ')
}

export function hasUpstreamRoute(path: string) {
  return /\/(responses|chat\/completions|models)\/*$/i.test(path)
}

export function validUpstreamSyntax(raw: string) {
  return /^https:\/\/[^/@\s\\?#\p{Cc}]+(?:\/[^\s\\?#\p{Cc}]*)?$/iu.test(raw)
}

export const upstreamProtocols = ['responses', 'chat_completions'] as const
export type UpstreamProtocol = (typeof upstreamProtocols)[number]

// 预设只填表，不注册服务、不携带凭据，也不推断此账号的模型权限。
export const providerPresets = [
  { name: '自定义', url: '', protocol: 'responses' },
  { name: 'OpenAI', url: 'https://api.openai.com/v1', protocol: 'responses' },
  { name: 'DeepSeek', url: 'https://api.deepseek.com', protocol: 'chat_completions' },
  { name: 'Kimi（国内）', url: 'https://api.moonshot.cn/v1', protocol: 'chat_completions' },
  { name: 'Kimi（国际）', url: 'https://api.moonshot.ai/v1', protocol: 'chat_completions' },
  { name: '智谱 GLM', url: 'https://open.bigmodel.cn/api/paas/v4', protocol: 'chat_completions' },
  { name: 'New API', url: '', protocol: 'chat_completions' },
] as const satisfies readonly { name: string; url: string; protocol: UpstreamProtocol }[]

const source = z.object({
  id: z.string(),
  name: z.string(),
  host: z.string(),
  enabled: z.boolean(),
})
const upstream = z.extend(source, {
  origin: z.enum(['server', 'managed', 'plan']),
  url: z.nullable(z.string()),
  protocol: z.nullable(z.enum(upstreamProtocols)),
  version: z.int(),
  channels: z.int(),
  models: z.int(),
})
export const adminUpstreamsSchema = z.object({ items: z.array(upstream) })
export type AdminUpstream = z.infer<typeof upstream>
export const upstreamCheckSchema = z.object({
  status: z.int(),
  duration: z.int(),
  count: z.nullable(z.int()),
})
export type UpstreamCheck = z.infer<typeof upstreamCheckSchema>
const rule = z.object({
  id: z.string(),
  upstreamId: z.string(),
  name: z.string(),
  target: z.string(),
  enabled: z.boolean(),
  version: z.int(),
})
export const adminModelsSchema = z.object({
  sources: z.array(z.extend(source, { ownModels: z.array(z.string()) })),
  rules: z.array(rule),
})
export type ModelRule = z.infer<typeof rule>
export type AdminModelsData = z.infer<typeof adminModelsSchema>
export const catalogSaved = z.object({ id: z.string() })
