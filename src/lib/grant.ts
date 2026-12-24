import * as z from 'zod/mini'

// 仅共享适合显示和复制的字段。上游描述、回调、注册编号与账号信息不进入诊断。
export const grantCode = z.enum([
  'invalid_grant',
  'invalid_refresh_token',
  'token_expired',
  'refresh_token_expired',
  'refresh_token_invalidated',
  'refresh_token_reused',
])
export const requestId = z
  .string()
  .check(z.regex(/^(?:req_)?(?:[a-f0-9]{16,64}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i))
export const grantDiagnostic = z.object({
  code: grantCode,
  status: z.int().check(z.gte(400), z.lt(500)),
  at: z.int().check(z.gte(0), z.lte(8640000000000000)),
  registration: z.enum(['initial', 'resume', 'existing']),
  requestId: z.optional(requestId),
})
export type GrantDiagnostic = z.infer<typeof grantDiagnostic>

export function describeGrant(value: GrantDiagnostic) {
  const mode = { initial: '首次注册', resume: '继续上次注册', existing: '已保存账号重新授权' }
  return [
    'RouterAPI · ChatGPT 授权码兑换 · ' + mode[value.registration],
    'HTTP ' + value.status + ' · ' + value.code,
    new Date(value.at).toISOString(),
    ...(value.requestId ? ['请求编号 ' + value.requestId] : []),
  ].join('\n')
}
