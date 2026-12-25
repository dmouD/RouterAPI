import { isIP } from 'node:net'
import { resolve, sep } from 'node:path'
import { z } from 'zod'

export class Problem extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export function requireThat(
  condition: unknown,
  status: number,
  message: string,
): asserts condition {
  if (!condition) throw new Problem(status, message)
}

export function endpoint(raw: string) {
  const url = new URL(raw)
  requireThat(
    url.protocol === 'https:' && !url.username && !url.password && !url.hash,
    500,
    '上游和出口检测地址需要使用 HTTPS',
  )
  return url.href.replace(/\/$/, '')
}

const rates = z.record(
  z.string(),
  z.object({
    input: z.number().nonnegative(),
    cached: z.number().nonnegative().optional(),
    output: z.number().nonnegative(),
  }),
)
export interface Config {
  directory: string
  host: string
  origin?: string
  allowInsecureHttp: boolean
  allowRemotePlan: boolean
  trustRealIp: boolean
  upstream: string
  checkUrl: string
  trustedProxies: string[]
  ca?: string
  timeout: number
  masterKey?: string
  rates: z.infer<typeof rates>
}
export function settings(env: NodeJS.ProcessEnv = process.env): Config {
  const host = (env.HOST || '127.0.0.1').trim()
  requireThat(isIP(host) !== 0, 500, 'HOST 需要为合法的 IPv4 或 IPv6 监听地址')
  const allowInsecureHttp = env.ROUTER_ALLOW_INSECURE_HTTP === '1'
  const allowRemotePlan = env.ROUTER_ALLOW_REMOTE_PLAN === '1'
  const origin = env.ROUTER_PUBLIC_ORIGIN
  if (origin) {
    const parsed = URL.parse(origin)
    requireThat(
      parsed &&
        parsed.origin === origin &&
        (origin.startsWith('https://') || (allowInsecureHttp && origin.startsWith('http://'))),
      500,
      allowInsecureHttp
        ? '公网访问请指定完整 HTTP 或 HTTPS 源，不含路径'
        : '公网访问请指定完整 HTTPS 源，不含路径；如需明文 HTTP 请显式设置 ROUTER_ALLOW_INSECURE_HTTP=1',
    )
  }
  const upstream = endpoint(env.ROUTER_UPSTREAM_BASE_URL || 'https://api.openai.com/v1')
  requireThat(!new URL(upstream).search, 500, '上游入口不能带查询参数')
  const directory = resolve(env.ROUTER_DATA_DIR || '.routerapi')
  for (const path of ['src', 'dist', 'node_modules']) {
    const root = resolve(path)
    requireThat(
      directory !== root && !directory.startsWith(root + sep),
      500,
      '数据目录必须位于 Web 的目录之外',
    )
  }
  return {
    directory,
    host,
    origin,
    allowInsecureHttp,
    allowRemotePlan,
    upstream,
    trustRealIp: env.ROUTER_TRUST_REAL_IP === '1',
    checkUrl: endpoint(env.ROUTER_CHECK_URL || 'https://api.ipify.org?format=json'),
    trustedProxies:
      env.ROUTER_TRUSTED_PROXIES?.split(',')
        .map((v) => v.trim())
        .filter(Boolean) ?? [],
    timeout: z.coerce
      .number()
      .int()
      .min(5000)
      .max(900000)
      .parse(env.ROUTER_TIMEOUT_MS || 180000),
    masterKey: env.ROUTER_MASTER_KEY,
    rates: rates.parse(JSON.parse(env.ROUTER_PRICES_JSON || '{}')),
  }
}
export const idField = z.string().regex(/^[a-f0-9]{32}$/)
export const nameField = z.string().trim().min(1).max(64)
export const modelField = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:\/-]{0,199}$/)
export const hour = 3600000
export const limits = { control: 32768, body: 128 * 1024 * 1024, server: 64 * 1024 * 1024 }
