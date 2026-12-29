// 调度表单与诊断快照共享同一套枚举，历史结果只按当时选择的策略显示。
export const planPoolOrders = ['round_robin', 'priority', 'smart', 'pace', 'least_used'] as const
export const channelOrders = ['inherit', 'least_concurrent', ...planPoolOrders] as const
export const channelProtocols = ['responses', 'chat_completions', 'chatgpt'] as const
export const channelOrderLabels: Record<(typeof channelOrders)[number], string> = {
  inherit: '按请求轮询',
  round_robin: '按会话轮询',
  least_concurrent: '最少并发',
  priority: '顺序优先',
  smart: '智能到期优先',
  pace: '节奏防浪费',
  least_used: '余量最充裕',
}
