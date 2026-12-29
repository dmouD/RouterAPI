import * as z from 'zod/mini'
import { channelOrders, channelProtocols } from './channel-options.ts'

// 只保存由网关选择的有限状态，禁止将上游报错、请求字段或任意日志拼入事件。
export const diagnosticReasonLabels = {
  ok: '成功',
  invalid_key: '密钥无效或已停用',
  access_denied: '当前访问方式或权限受限',
  invalid_request: '请求参数或接口不支持',
  model_denied: '密钥或渠道不允许该模型',
  model_missing: '模型不在可用目录中',
  binding: '原会话绑定不可用或映射已变更',
  key_limit: '密钥并发已满',
  channel_limit: '渠道并发已满',
  no_channel: '没有可调度的渠道',
  no_account: '没有可用账号',
  account_paused: '账号已暂停或冷却中',
  pool_paused: '套餐号池已暂停',
  unchecked: '套餐模型尚未通过质检',
  outlet: '没有可用的 ISP 出口',
  grant: '账号授权不可用',
  network: '代理或上游连接异常',
  upstream_auth: '上游拒绝账号授权',
  upstream_limit: '上游限流或额度受限',
  plan_limit: '套餐或应用达到用量限制',
  account_quota: '上游账号额度不足',
  output_limit: '已达到输出长度上限',
  content_filter: '上游内容过滤',
  upstream_rejected: '上游拒绝请求',
  upstream_error: '上游服务异常',
  invalid_response: '上游响应格式异常',
  incomplete: '上游未完成生成',
  stream_interrupted: '流中断或缺少完成事件',
  timeout: '请求超时',
  client_closed: '客户端断开',
  cancelled: '授权或配置变更中断调用',
  internal: '网关内部错误',
} as const
export type DiagnosticReason = keyof typeof diagnosticReasonLabels
export const diagnosticReasons = Object.keys(diagnosticReasonLabels) as DiagnosticReason[]

export const diagnosticStageLabels = {
  accepted: '网关收到请求',
  authenticated: '密钥鉴权通过',
  validated: '请求参数校验通过',
  permitted: '模型权限检查通过',
  candidates: '找到符合条件的账号',
  skipped: '候选账号不可用',
  channel: '已分配渠道与并发名额',
  mapped: '已解析模型别名',
  bound: '命中会话绑定',
  pinned: '已按指定账号或前序响应分配',
  selected: '按调度策略选择账号',
  failover: '切换到下一可用账号',
  connected: '已准备调用上游',
  headers: '收到上游响应头',
  output: '收到首次有效输出',
  metered: '已保存用量记录',
  completed: '请求完成',
  failed: '请求未成功',
} as const
export type DiagnosticStage = keyof typeof diagnosticStageLabels
export const diagnosticStages = Object.keys(diagnosticStageLabels) as DiagnosticStage[]
export const diagnosticOutlets = ['primary', 'backup', 'direct'] as const
export type DiagnosticOutlet = (typeof diagnosticOutlets)[number]
const routing = z.object({
  channels: z.int().check(z.positive()),
  accounts: z.int().check(z.positive()),
  priority: z.int().check(z.nonnegative()),
  weight: z.int().check(z.positive()),
  order: z.enum(channelOrders),
  protocol: z.enum(channelProtocols),
})

export const diagnosticStepsSchema = z.array(
  z.object({
    stage: z.enum(diagnosticStages),
    ms: z.int().check(z.nonnegative()),
    accountPrefix: z.optional(z.string().check(z.regex(/^[a-f0-9]{8}$/))),
    reason: z.optional(z.enum(diagnosticReasons)),
    routing: z.optional(routing),
  }),
)
export type DiagnosticStep = z.infer<typeof diagnosticStepsSchema>[number]
export const diagnosticRetentionMs = 7 * 24 * 60 * 60 * 1000
