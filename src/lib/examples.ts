export const terminals = ['PowerShell', 'Bash / macOS'] as const
export type Terminal = (typeof terminals)[number]
export const clients = ['Codex CLI', 'Cockpit Tools', 'HTTP Responses API'] as const
export type Client = (typeof clients)[number]
export type Tool = 'Cockpit Tools' | 'CC Switch'

export function baseUrl(origin: string) {
  return new URL('/v1', origin).href
}

export function codexConfig(base: string, model: string) {
  return `model_provider = "private_pool"
model = "${model || 'MODEL_ID'}"

[model_providers.private_pool]
name = "RouterAPI"
base_url = "${base}"
env_key = "OPENAI_API_KEY"
wire_api = "responses"`
}

export function launchCommand(shell: Terminal) {
  return (
    (shell === 'PowerShell' ? '$env:OPENAI_API_KEY' : 'export OPENAI_API_KEY') +
    '="YOUR_API_KEY"\ncodex'
  )
}

export function requestCommand(shell: Terminal, base: string, model: string) {
  const json = JSON.stringify({
    model: model || 'MODEL_ID',
    input: 'Explain what an API gateway does.',
    stream: true,
  })
  const windows = shell === 'PowerShell'
  const lines = [
    `${windows ? 'curl.exe' : 'curl'} "${base}/responses"`,
    `  -H "Authorization: Bearer ${windows ? '$env:' : '$'}OPENAI_API_KEY"`,
    '  --no-buffer -H "Content-Type: application/json"',
    windows ? '  --data-binary "@-"' : `  -d '${json}'`,
  ]
  return (
    (windows ? `$body = '${json}'\n$body | ` : '') + lines.join((windows ? ' `' : ' \\') + '\n')
  )
}

export function importConfig(
  tool: Tool,
  base: string,
  model: string,
  models: string[],
  key = 'YOUR_API_KEY',
) {
  const config =
    tool === 'Cockpit Tools'
      ? {
          auth_mode: 'apikey',
          OPENAI_API_KEY: key,
          openai_api_key: key,
          base_url: base,
          api_base_url: base,
          api_provider_mode: 'custom',
          api_provider_name: 'RouterAPI',
          account_name: 'RouterAPI',
          api_wire_api: 'responses',
          api_supports_websockets: false,
          ...(models.length ? { models } : {}),
        }
      : {
          name: 'RouterAPI',
          app: 'codex',
          auth: { OPENAI_API_KEY: key },
          config: codexConfig(base, model),
        }
  return JSON.stringify(config, null, 2)
}

// 仅在用户确认后构造，避免在页面链接、服务请求地址或浏览器持久存储中暴露密钥。
export function importLink(tool: Tool, base: string, model: string, models: string[], key: string) {
  if (tool === 'Cockpit Tools') {
    const payload = importConfig(tool, base, model, models, key)
    const params = new URLSearchParams({
      provider: 'codex',
      payload,
      api_base_url: base,
      auto_import: 'true',
    })
    return 'cockpit-tools://import?' + params.toString()
  }
  const params = new URLSearchParams({
    resource: 'provider',
    app: 'codex',
    name: 'RouterAPI',
    endpoint: base,
    apiKey: key,
    apiFormat: 'openai_responses',
    ...(model ? { model } : {}),
  })
  return 'ccswitch://v1/import?' + params.toString()
}

export const planClients = ['cURL', 'Python', 'Node.js', 'CC Switch'] as const
export type PlanClient = (typeof planClients)[number]
export const planClientInfo: Record<PlanClient, { id: string; desc: string }> = {
  cURL: { id: '0', desc: '流式调用示例' },
  Python: { id: '1', desc: 'OpenAI Python SDK' },
  'Node.js': { id: '2', desc: 'OpenAI Node.js SDK' },
  'CC Switch': { id: 'cc-switch', desc: '为 Codex 手动配置套餐号池' },
}

export function planClientFor(id: string | null): PlanClient {
  return planClients.find((client) => planClientInfo[client].id === id) ?? 'cURL'
}

export function planClientPath(client: PlanClient) {
  return '/guide?scope=chatgpt&client=' + planClientInfo[client].id
}

// 仅生成供应商配置。套餐密钥由用户在 CC Switch 的 API Key 栏填写，不经导入链接传递。
export function planSwitchConfig(base: string, model: string, pin: string) {
  return [
    'model_provider = "custom"',
    'model = ' + JSON.stringify(model || 'MODEL_ID'),
    '',
    '[model_providers.custom]',
    'name = "RouterAPI Plan"',
    'base_url = ' + JSON.stringify(base),
    'wire_api = "responses"',
    'supports_websockets = false',
    'request_max_retries = 0',
    'stream_max_retries = 0',
    ...(pin ? ['http_headers = { "X-RouterAPI-Profile" = ' + JSON.stringify(pin) + ' }'] : []),
  ].join('\n')
}

export function planExample(
  client: Exclude<PlanClient, 'CC Switch'>,
  base: string,
  model: string,
  pin: string,
) {
  const ref = JSON.stringify(model || 'MODEL_ID')
  const url = JSON.stringify(base)
  const header = pin ? JSON.stringify({ 'X-RouterAPI-Profile': pin }) : ''
  if (client === 'Python')
    return `import os
from openai import OpenAI

client = OpenAI(
    base_url=${url},
    api_key=os.environ["ROUTERAPI_PLAN_KEY"],
    max_retries=0,${header ? '\n    default_headers=' + header + ',' : ''}
)
reply = client.responses.create(
    model=${ref}, input="Hello!", store=False
)
print(reply.output_text)`
  if (client === 'Node.js')
    return `import OpenAI from "openai"

const client = new OpenAI({
  baseURL: ${url},
  apiKey: process.env.ROUTERAPI_PLAN_KEY,
  maxRetries: 0,${header ? '\n  defaultHeaders: ' + header + ',' : ''}
})
const reply = await client.responses.create({
  model: ${ref}, input: "Hello!", store: false
})
console.log(reply.output_text)`
  return [
    'curl --no-buffer "' + base + '/responses"',
    '  -H "Authorization: Bearer $ROUTERAPI_PLAN_KEY"',
    '  -H "Content-Type: application/json"',
    ...(pin ? ['  -H "X-RouterAPI-Profile: ' + pin + '"'] : []),
    "  -d '" +
      JSON.stringify({ model: model || 'MODEL_ID', input: 'Hello!', store: false, stream: true }) +
      "'",
  ].join(' \\\n')
}
