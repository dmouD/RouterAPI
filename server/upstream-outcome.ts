import type { DiagnosticReason } from '../src/lib/diagnostic-events.ts'

export function upstreamReason(status: number): DiagnosticReason {
  if (status === 401 || status === 403) return 'upstream_auth'
  if (status === 429) return 'upstream_limit'
  if (status === 504) return 'timeout'
  return status >= 500 ? 'upstream_error' : 'upstream_rejected'
}

function fields(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// 仅在协议解析失败或未完成时读取固定字段，不检查错误描述、正文或任意嵌套字段。
// 此结果只用于诊断和健康统计，不决定账号暂停、重放、HTTP 状态或计费。
export function reportedFailure(frame: unknown): DiagnosticReason | undefined {
  if (!fields(frame)) return
  const response = fields(frame.response) ? frame.response : frame
  if (fields(response.incomplete_details)) {
    const reason = response.incomplete_details.reason
    if (reason === 'max_output_tokens') return 'output_limit'
    if (reason === 'content_filter') return 'content_filter'
  }
  const error = fields(response.error) ? response.error : frame.type === 'error' ? frame : undefined
  if (!error) return
  const status = error.status ?? error.status_code ?? frame.status
  if (status === 401 || status === 403) return 'upstream_auth'
  if (error.code === 'insufficient_quota' || error.type === 'insufficient_quota')
    return 'account_quota'
  if (status === 429) return 'upstream_limit'
  for (const code of [error.code, error.type]) {
    switch (code) {
      case 'invalid_api_key':
      case 'invalid_token':
      case 'authentication_error':
      case 'permission_denied':
      case 'permission_error':
      case 'insufficient_permissions':
        return 'upstream_auth'
      case 'rate_limit_exceeded':
      case 'rate_limit_error':
        return 'upstream_limit'
      case 'content_filter':
        return 'content_filter'
      case 'invalid_request_error':
        return 'upstream_rejected'
      case 'server_error':
        return 'upstream_error'
    }
  }
  if (typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599)
    return upstreamReason(status)
}
