import { realpathSync } from 'node:fs'
import { isIP } from 'node:net'
import { dirname, resolve, sep } from 'node:path'
import { z } from 'zod'
import { upstreamNameKey, validUpstreamSyntax } from '../src/lib/admin-catalog.ts'
import { loadSmtpConfigFile, smtpEncryptions, type SmtpEncryption } from './config-file.ts'
import type { DiagnosticReason } from '../src/lib/diagnostic-events.ts'

export class Problem extends Error {
  status: number
  readonly diagnosticReason?: DiagnosticReason
  constructor(status: number, message: string, diagnosticReason?: DiagnosticReason) {
    super(message)
    this.status = status
    this.diagnosticReason = diagnosticReason
  }
}

export function requireThat(
  condition: unknown,
  status: number,
  message: string,
  diagnosticReason?: DiagnosticReason,
): asserts condition {
  if (!condition) throw new Problem(status, message, diagnosticReason)
}

export function endpoint(raw: string) {
  const url = URL.parse(raw)
  requireThat(
    url && url.protocol === 'https:' && !url.username && !url.password && !url.href.includes('#'),
    500,
    '上游和出口检测地址需要使用 HTTPS',
  )
  return url.href.replace(/\/$/, '')
}

export function upstreamEndpoint(raw: string) {
  requireThat(
    validUpstreamSyntax(raw),
    500,
    '上游入口必须是 HTTPS 地址，不能带凭据、查询参数或片段',
  )
  return endpoint(raw)
}

export const defaultUpstreamName = '默认上游'
const upstreamList = z.array(
  z.strictObject({
    id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/),
    name: z.string().trim().min(1).max(64),
    url: z.string(),
  }),
)
export type UpstreamConfig = z.infer<typeof upstreamList>[number]

function parseUpstreams(raw?: string): UpstreamConfig[] {
  if (!raw?.trim()) return []
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    throw new Problem(500, 'ROUTER_UPSTREAMS 必须是 JSON 数组')
  }
  const parsed = upstreamList.safeParse(value)
  requireThat(parsed.success, 500, 'ROUTER_UPSTREAMS 需要包含有效的 id、name 和 url')
  const ids = new Set(['default', 'chatgpt'])
  const names = new Set([defaultUpstreamName])
  return parsed.data.map(({ id, name, url }) => {
    const key = id.toLowerCase()
    requireThat(!ids.has(key), 500, 'ROUTER_UPSTREAMS 的 id 重复或使用了保留名称')
    ids.add(key)
    const label = upstreamNameKey(name)
    requireThat(!names.has(label), 500, 'ROUTER_UPSTREAMS 的显示名称重复或使用了默认上游名称')
    names.add(label)
    return { id, name, url: upstreamEndpoint(url) }
  })
}

const rates = z.record(
  z.string(),
  z.object({
    input: z.number().nonnegative(),
    cached: z.number().nonnegative().optional(),
    output: z.number().nonnegative(),
  }),
)
export interface SmtpConfig {
  enabled: boolean
  username: string
  fromAddress: string
  password: string
  displayName: string
  host: string
  port: number
  encryption: SmtpEncryption
}

export interface ProxyCoreConfig {
  defaultBackend: 'auto' | 'local' | 'external'
  allowInsecure: boolean
  local?: {
    type: 'sing-box' | 'mihomo'
    bin: string
    idleMs: number
    maxProcesses: number
  }
  external?:
    | {
        mode: 'sidecar'
        url: string
        token: string
        engine: 'sing-box' | 'mihomo'
        allowedSocksHosts: string[]
      }
    | {
        mode: 'config'
        configPath: string
        socksHost: string
        socksPort: number
        engine: 'sing-box' | 'mihomo'
        reloadUrl?: string
        reloadToken?: string
        allowWatcher: boolean
      }
}

export interface Config {
  directory: string
  host: string
  origin?: string
  allowInsecureHttp: boolean
  allowRemotePlan: boolean
  trustRealIp: boolean
  upstream: string
  upstreams?: UpstreamConfig[]
  checkUrl: string
  trustedProxies: string[]
  proxyCore?: ProxyCoreConfig
  smtp?: SmtpConfig
  ca?: string
  timeout: number
  masterKey?: string
  rates: z.infer<typeof rates>
}
function parseCoreEngine(
  raw: string | undefined,
  bin?: string,
  strict = false,
): 'sing-box' | 'mihomo' {
  const value = raw?.trim().toLowerCase()
  if (value) {
    requireThat(
      value === 'sing-box' || value === 'mihomo',
      500,
      '代理核心类型仅支持 sing-box 或 mihomo',
    )
    return value
  }
  requireThat(!strict, 500, '必须显式指定代理核心类型（sing-box 或 mihomo）')
  if (bin && /mihomo|clash/i.test(bin)) return 'mihomo'
  return 'sing-box'
}

function isLoopbackHost(hostname: string) {
  const h = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
  return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '0:0:0:0:0:0:0:1'
}

function controlEndpoint(raw: string) {
  const url = new URL(raw)
  requireThat(
    (url.protocol === 'https:' || (url.protocol === 'http:' && isLoopbackHost(url.hostname))) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash,
    500,
    '外置代理控制地址须为 HTTPS 或本机回环 HTTP，且不能包含凭据或查询参数',
  )
  return url.href.replace(/\/$/, '')
}

function assertOutsideWebRoots(targetPath: string, label: string) {
  const resolved = resolve(targetPath)
  let realParent = resolved
  try {
    realParent = realpathSync(dirname(resolved))
  } catch {
    realParent = dirname(resolved)
  }
  for (const dir of ['src', 'dist', 'node_modules']) {
    const root = resolve(dir)
    requireThat(
      resolved !== root &&
        !resolved.startsWith(root + sep) &&
        realParent !== root &&
        !realParent.startsWith(root + sep),
      500,
      `${label}必须位于 Web 目录（src/dist/node_modules）之外`,
    )
  }
}

function parseSmtp(env: NodeJS.ProcessEnv, directory: string): SmtpConfig | undefined {
  const fileRaw = loadSmtpConfigFile(directory, env.ROUTER_CONFIG_FILE?.trim())
  const envEnabled = env.ROUTER_SMTP_ENABLED?.trim()
  const enabled =
    envEnabled !== undefined && envEnabled !== ''
      ? envEnabled === '1' || envEnabled.toLowerCase() === 'true'
      : Boolean(fileRaw.enabled)
  if (!enabled) return undefined

  const host = (env.ROUTER_SMTP_HOST?.trim() || fileRaw.smtp_host || '').trim()
  const portRaw =
    env.ROUTER_SMTP_PORT?.trim() || (fileRaw.smtp_port ? String(fileRaw.smtp_port) : '')
  const port = z.coerce.number().int().min(1).max(65535).parse(portRaw)
  const encRaw = (env.ROUTER_SMTP_ENCRYPTION?.trim() || fileRaw.encryption || 'ssl').toLowerCase()
  requireThat(
    (smtpEncryptions as readonly string[]).includes(encRaw),
    500,
    'SMTP encryption 仅支持 ssl、starttls 或 none',
  )
  const username = (env.ROUTER_SMTP_USERNAME?.trim() || fileRaw.username || '').trim()
  const fromAddress = (
    env.ROUTER_SMTP_FROM_ADDRESS?.trim() ||
    fileRaw.from_address ||
    username
  ).trim()
  const password = env.ROUTER_SMTP_PASSWORD ? env.ROUTER_SMTP_PASSWORD : (fileRaw.password ?? '')
  const displayName = (env.ROUTER_SMTP_DISPLAY_NAME?.trim() || fileRaw.display_name || 'RouterAPI')
    .replace(/[\r\n\0]/g, '')
    .trim()
  requireThat(host && fromAddress, 500, '启用 SMTP 时必须填写 smtp_host 与 from_address')
  requireThat(z.email().safeParse(fromAddress).success, 500, 'SMTP from_address 邮箱格式无效')
  return {
    enabled: true,
    username,
    fromAddress,
    password,
    displayName,
    host,
    port,
    encryption: encRaw as SmtpEncryption,
  }
}

function proxyCoreSettings(env: NodeJS.ProcessEnv, dataDir: string): ProxyCoreConfig {
  const defaultRaw = (env.ROUTER_PROXY_CORE_MODE || 'auto').trim().toLowerCase()
  requireThat(
    defaultRaw === 'auto' ||
      defaultRaw === 'local' ||
      defaultRaw === 'external' ||
      defaultRaw === 'off',
    500,
    'ROUTER_PROXY_CORE_MODE 仅支持 off、auto、local 或 external',
  )
  const allowInsecure = env.ROUTER_ALLOW_INSECURE_PROXY === '1'
  if (defaultRaw === 'off') {
    return { defaultBackend: 'auto', allowInsecure }
  }

  const localBin = env.ROUTER_PROXY_CORE_BIN?.trim()
  const local = localBin
    ? {
        type: parseCoreEngine(env.ROUTER_PROXY_CORE_TYPE, localBin),
        bin: localBin,
        idleMs: z.coerce
          .number()
          .int()
          .min(10000)
          .max(24 * 3600 * 1000)
          .parse(env.ROUTER_PROXY_CORE_IDLE_MS || 600000),
        maxProcesses: z.coerce
          .number()
          .int()
          .min(1)
          .max(64)
          .parse(env.ROUTER_PROXY_CORE_MAX_PROCS || 16),
      }
    : undefined

  const extUrl = env.ROUTER_PROXY_EXTERNAL_URL?.trim()
  const extToken = env.ROUTER_PROXY_EXTERNAL_TOKEN?.trim()
  const extConfigPath = env.ROUTER_PROXY_EXTERNAL_CONFIG_PATH?.trim()
  requireThat(
    !(extUrl && extConfigPath),
    500,
    'ROUTER_PROXY_EXTERNAL_URL（Sidecar）与 ROUTER_PROXY_EXTERNAL_CONFIG_PATH（共享配置）不能同时设置',
  )
  const extEngine = parseCoreEngine(
    env.ROUTER_PROXY_EXTERNAL_ENGINE || env.ROUTER_PROXY_EXTERNAL_TYPE,
  )
  let external: ProxyCoreConfig['external']
  if (extUrl) {
    requireThat(
      extToken && extToken.length >= 16,
      500,
      '启用外置代理控制面时需设置至少 16 位的 ROUTER_PROXY_EXTERNAL_TOKEN',
    )
    const normalizedUrl = controlEndpoint(extUrl)
    const urlHost = new URL(normalizedUrl).hostname.replace(/^\[|\]$/g, '')
    const allowedHostsRaw = env.ROUTER_PROXY_EXTERNAL_SOCKS_HOSTS?.trim()
    const allowedSocksHosts = allowedHostsRaw
      ? allowedHostsRaw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [isIP(urlHost) === 4 ? urlHost : '127.0.0.1']
    external = {
      mode: 'sidecar',
      url: normalizedUrl,
      token: extToken,
      engine: extEngine,
      allowedSocksHosts,
    }
  } else if (extConfigPath) {
    const resolvedConfig = resolve(extConfigPath)
    assertOutsideWebRoots(resolvedConfig, '外置代理共享配置文件')
    requireThat(
      resolvedConfig !== resolve(dataDir, 'workspace.db') &&
        resolvedConfig !== resolve(dataDir, 'master.key'),
      500,
      '外置代理共享配置文件不能覆盖数据库或主密钥',
    )
    const socksHost = (env.ROUTER_PROXY_EXTERNAL_SOCKS_HOST || '127.0.0.1').trim()
    const socksPort = z.coerce
      .number()
      .int()
      .min(1)
      .max(65535)
      .parse(env.ROUTER_PROXY_EXTERNAL_SOCKS_PORT || 10800)
    requireThat(
      isIP(socksHost) === 4,
      500,
      'ROUTER_PROXY_EXTERNAL_SOCKS_HOST 需要为合法的 IPv4 地址',
    )
    const reloadUrl = env.ROUTER_PROXY_EXTERNAL_RELOAD_URL?.trim()
    const allowWatcher = env.ROUTER_PROXY_EXTERNAL_WATCHER === '1'
    external = {
      mode: 'config',
      configPath: resolvedConfig,
      socksHost,
      socksPort,
      engine: extEngine,
      allowWatcher,
      ...(reloadUrl ? { reloadUrl: controlEndpoint(reloadUrl) } : {}),
      ...(env.ROUTER_PROXY_EXTERNAL_RELOAD_TOKEN?.trim()
        ? { reloadToken: env.ROUTER_PROXY_EXTERNAL_RELOAD_TOKEN.trim() }
        : {}),
    }
  }

  return {
    defaultBackend: defaultRaw,
    allowInsecure,
    ...(local ? { local } : {}),
    ...(external ? { external } : {}),
  }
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
  const upstream = upstreamEndpoint(env.ROUTER_UPSTREAM_BASE_URL || 'https://api.openai.com/v1')
  const upstreams = parseUpstreams(env.ROUTER_UPSTREAMS)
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
    upstreams,
    trustRealIp: env.ROUTER_TRUST_REAL_IP === '1',
    checkUrl: endpoint(env.ROUTER_CHECK_URL || 'https://api.ipify.org?format=json'),
    trustedProxies:
      env.ROUTER_TRUSTED_PROXIES?.split(',')
        .map((v) => v.trim())
        .filter(Boolean) ?? [],
    proxyCore: proxyCoreSettings(env, directory),
    smtp: parseSmtp(env, directory),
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
