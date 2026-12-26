export const proxyProtocols = ['socks5', 'hysteria2', 'vless', 'trojan', 'anytls'] as const
export type ProxyProtocol = (typeof proxyProtocols)[number]
export const proxyBackends = ['auto', 'local', 'external'] as const
export type ProxyBackend = (typeof proxyBackends)[number]
export const vlessTransports = ['tcp', 'ws', 'grpc', 'httpupgrade', 'xhttp'] as const
export type VlessTransport = (typeof vlessTransports)[number]
export const trojanTransports = ['tcp', 'ws', 'grpc'] as const
export type TrojanTransport = (typeof trojanTransports)[number]
export const proxySecurities = ['none', 'tls', 'reality'] as const
export type ProxySecurity = (typeof proxySecurities)[number]
export const xhttpModes = ['auto', 'packet-up', 'stream-up', 'stream-one'] as const
export type XhttpMode = (typeof xhttpModes)[number]

export type Socks5Spec = {
  protocol: 'socks5'
  backend?: ProxyBackend
  host: string
  port: number
  username: string
  password: string
}

export type ProxyTlsSpec = {
  sni?: string
  insecure?: boolean
  alpn?: string[]
  fp?: string
  pinSHA256?: string
  ech?: string
}

export type ProxyRealitySpec = {
  publicKey: string
  shortId?: string
}

export type Hysteria2Spec = {
  protocol: 'hysteria2'
  backend: ProxyBackend
  host: string
  port: number
  password: string
  serverPorts?: string
  hopInterval?: string
  obfs?: 'salamander'
  obfsPassword?: string
  upMbps?: number
  downMbps?: number
  tls: ProxyTlsSpec
}

export type VlessSpec = {
  protocol: 'vless'
  backend: ProxyBackend
  host: string
  port: number
  uuid: string
  flow?: string
  encryption?: string
  security: ProxySecurity
  transport: VlessTransport
  path?: string
  transportHost?: string
  serviceName?: string
  xhttpMode?: XhttpMode
  tls?: ProxyTlsSpec
  reality?: ProxyRealitySpec
}

export type TrojanSpec = {
  protocol: 'trojan'
  backend: ProxyBackend
  host: string
  port: number
  password: string
  security: 'tls' | 'reality'
  transport: TrojanTransport
  path?: string
  transportHost?: string
  serviceName?: string
  tls: ProxyTlsSpec
  reality?: ProxyRealitySpec
}

export type AnyTlsSpec = {
  protocol: 'anytls'
  backend: ProxyBackend
  host: string
  port: number
  password: string
  idleSessionCheckInterval?: string
  idleSessionTimeout?: string
  minIdleSession?: number
  tls: ProxyTlsSpec
}

export type ProxySpec = Socks5Spec | Hysteria2Spec | VlessSpec | TrojanSpec | AnyTlsSpec

export const protocolLabels: Record<ProxyProtocol, string> = {
  socks5: 'SOCKS5H',
  hysteria2: 'Hysteria2',
  vless: 'VLESS',
  trojan: 'Trojan',
  anytls: 'AnyTLS',
}

export const backendLabels: Record<ProxyBackend, string> = {
  auto: '自动选择',
  local: '本地核心',
  external: '外置核心',
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const durationPattern = /^[1-9]\d{0,4}(?:s|m|h)$/
const hexPinPattern = /^[0-9a-f]{64}$/i
const base64PinPattern = /^[A-Za-z0-9+/]{43}=?$/
const base64UrlPinPattern = /^[A-Za-z0-9_-]{43}=?$/

export function validAddress(host: string, port: string) {
  if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) return false
  if (!host || host.length > 253) return false
  if (/^[\d.]+$/.test(host)) {
    const parts = host.split('.')
    return parts.length === 4 && parts.every((s) => /^\d{1,3}$/.test(s) && Number(s) <= 255)
  }
  return host.split('.').every((s) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i.test(s))
}

export function normalizePinSha256(raw: string): string | null {
  const cleaned = raw
    .trim()
    .replace(/^sha256[:/]/i, '')
    .replace(/:/g, '')
  if (!cleaned) return null
  if (hexPinPattern.test(cleaned)) {
    const bytes = new Uint8Array(32)
    for (let i = 0; i < 32; i++) {
      bytes[i] = Number.parseInt(cleaned.slice(i * 2, i * 2 + 2), 16)
    }
    let binary = ''
    for (const b of bytes) binary += String.fromCharCode(b)
    return btoa(binary)
  }
  if (base64UrlPinPattern.test(cleaned)) {
    const std = cleaned.replace(/-/g, '+').replace(/_/g, '/')
    return std.length === 43 ? std + '=' : std
  }
  if (base64PinPattern.test(cleaned)) {
    return cleaned.length === 43 ? cleaned + '=' : cleaned
  }
  return null
}

export type PortRange = { start: number; end: number }

export function parsePortRanges(raw: string): PortRange[] | null {
  const text = raw.trim()
  if (!text) return null
  const parts = text
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (!parts.length || parts.length > 16) return null
  const ranges: PortRange[] = []
  for (const part of parts) {
    const match = /^(\d{1,5})(?:[-:](\d{1,5}))?$/.exec(part)
    if (!match) return null
    const start = Number(match[1])
    const end = match[2] ? Number(match[2]) : start
    if (start < 1 || start > 65535 || end < 1 || end > 65535 || end < start) return null
    ranges.push({ start, end })
  }
  return ranges
}

export function formatServerPorts(raw: string): string | null {
  const ranges = parsePortRanges(raw)
  if (!ranges) return null
  return ranges.map((r) => (r.start === r.end ? String(r.start) : `${r.start}-${r.end}`)).join(',')
}

export function isTruthyFlag(raw: string | null | undefined) {
  if (!raw) return false
  return raw === '1' || raw.toLowerCase() === 'true'
}

export function parseAlpn(raw: string | null | undefined): string[] | undefined {
  if (!raw) return undefined
  const items = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^[a-z0-9./_-]{1,32}$/i.test(s))
  return items.length ? [...new Set(items)].slice(0, 8) : undefined
}

function parseBandwidth(raw: string | null | undefined): number | undefined {
  if (!raw) return undefined
  const match = /^\s*(\d+(?:\.\d+)?)\s*(?:mbps|m)?\s*$/i.exec(raw)
  if (!match) return undefined
  const value = Math.round(Number(match[1]))
  return Number.isInteger(value) && value >= 1 && value <= 100000 ? value : undefined
}

function parseDuration(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (/^\d{1,5}$/.test(trimmed) && Number(trimmed) > 0) return trimmed + 's'
  return durationPattern.test(trimmed) ? trimmed : undefined
}

function decodePart(value: string) {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function extractAuthority(raw: string, defaultPort?: string) {
  const schemeEnd = raw.indexOf('://')
  if (schemeEnd === -1) return null
  const rest = raw.slice(schemeEnd + 3)
  const hashIdx = rest.indexOf('#')
  const remark =
    hashIdx === -1
      ? ''
      : decodePart(rest.slice(hashIdx + 1))
          .trim()
          .slice(0, 64)
  const beforeHash = hashIdx === -1 ? rest : rest.slice(0, hashIdx)
  const queryIdx = beforeHash.indexOf('?')
  const queryText = queryIdx === -1 ? '' : beforeHash.slice(queryIdx + 1)
  const beforeQuery = queryIdx === -1 ? beforeHash : beforeHash.slice(0, queryIdx)
  const slashIdx = beforeQuery.indexOf('/')
  const authority = slashIdx === -1 ? beforeQuery : beforeQuery.slice(0, slashIdx)
  const pathname = slashIdx === -1 ? '' : beforeQuery.slice(slashIdx)
  const atIdx = authority.lastIndexOf('@')
  const userInfo = atIdx === -1 ? '' : authority.slice(0, atIdx)
  const hostPort = atIdx === -1 ? authority : authority.slice(atIdx + 1)
  if (!hostPort || hostPort.startsWith('[')) return null
  const colonIdx = hostPort.indexOf(':')
  const host = (colonIdx === -1 ? hostPort : hostPort.slice(0, colonIdx)).trim()
  const rawPort = colonIdx === -1 ? (defaultPort ?? '') : hostPort.slice(colonIdx + 1).trim()
  if (!host || !rawPort) return null
  const params = new URLSearchParams(queryText)
  return { userInfo, host, rawPort, pathname, params, remark }
}

function parseTlsParams(params: URLSearchParams): { tls: ProxyTlsSpec; ok: boolean } {
  const sni = params.get('sni')?.trim() || params.get('peer')?.trim() || undefined
  const fp = params.get('fp')?.trim() || params.get('client-fingerprint')?.trim() || undefined
  const alpn = parseAlpn(params.get('alpn'))
  const insecure = isTruthyFlag(params.get('insecure')) || isTruthyFlag(params.get('allowInsecure'))
  const rawPin = params.get('pinSHA256') ?? params.get('pinsha256') ?? params.get('pin') ?? ''
  let pinSHA256: string | undefined
  if (rawPin.trim()) {
    const normalized = normalizePinSha256(rawPin)
    if (!normalized) return { tls: {}, ok: false }
    pinSHA256 = normalized
  }
  const ech = params.get('ech')?.trim() || undefined
  const tls: ProxyTlsSpec = {}
  if (sni) tls.sni = sni
  if (fp) tls.fp = fp
  if (alpn) tls.alpn = alpn
  if (insecure) tls.insecure = true
  if (pinSHA256) tls.pinSHA256 = pinSHA256
  if (ech) tls.ech = ech
  return { tls, ok: true }
}

export type ParsedProxyUri = {
  spec: ProxySpec
  remark: string
}

export function parseProxyUri(input: string): ParsedProxyUri | null {
  const raw = input.trim()
  if (!raw) return null
  const lower = raw.toLowerCase()

  if (lower.startsWith('socks5://') || lower.startsWith('socks5h://')) {
    try {
      const url = new URL(raw)
      if (url.search || !['', '/'].includes(url.pathname) || !validAddress(url.hostname, url.port))
        return null
      const username = decodeURIComponent(url.username)
      const password = decodeURIComponent(url.password)
      if (Boolean(username) !== Boolean(password)) return null
      return {
        spec: {
          protocol: 'socks5',
          host: url.hostname,
          port: Number(url.port),
          username,
          password,
        },
        remark: url.hash ? decodePart(url.hash.slice(1)).trim().slice(0, 64) : '',
      }
    } catch {
      return null
    }
  }

  if (lower.startsWith('hysteria2://') || lower.startsWith('hy2://')) {
    const parsed = extractAuthority(raw, '443')
    if (!parsed || !parsed.userInfo) return null
    const password = decodePart(parsed.userInfo)
    if (!password) return null
    const portRanges = parsePortRanges(parsed.rawPort)
    if (!portRanges || !validAddress(parsed.host, String(portRanges[0].start))) return null
    const { tls, ok } = parseTlsParams(parsed.params)
    if (!ok) return null
    const multiPort =
      parsed.rawPort.includes(',') || parsed.rawPort.includes('-') || portRanges.length > 1
    const serverPorts = multiPort ? (formatServerPorts(parsed.rawPort) ?? undefined) : undefined
    const obfsRaw = parsed.params.get('obfs')?.trim().toLowerCase()
    const obfsPassword = parsed.params.get('obfs-password')?.trim() || undefined
    if (obfsRaw && obfsRaw !== 'none' && obfsRaw !== 'salamander') return null
    if (obfsRaw === 'salamander' && !obfsPassword) return null
    const hopInterval = parseDuration(
      parsed.params.get('hop-interval') ?? parsed.params.get('hopInterval'),
    )
    const upMbps = parseBandwidth(parsed.params.get('upmbps') ?? parsed.params.get('up'))
    const downMbps = parseBandwidth(parsed.params.get('downmbps') ?? parsed.params.get('down'))
    return {
      spec: {
        protocol: 'hysteria2',
        backend: 'auto',
        host: parsed.host,
        port: portRanges[0].start,
        password,
        ...(serverPorts ? { serverPorts } : {}),
        ...(hopInterval ? { hopInterval } : {}),
        ...(obfsRaw === 'salamander' ? { obfs: 'salamander' as const, obfsPassword } : {}),
        ...(upMbps ? { upMbps } : {}),
        ...(downMbps ? { downMbps } : {}),
        tls,
      },
      remark: parsed.remark,
    }
  }

  if (lower.startsWith('vless://')) {
    const parsed = extractAuthority(raw)
    if (!parsed || !validAddress(parsed.host, parsed.rawPort)) return null
    const uuid = decodePart(parsed.userInfo).trim()
    if (!uuidPattern.test(uuid)) return null
    const rawSecurity = (parsed.params.get('security')?.trim().toLowerCase() || 'none') as string
    if (!(proxySecurities as readonly string[]).includes(rawSecurity)) return null
    const security = rawSecurity as ProxySecurity
    const rawType = (parsed.params.get('type')?.trim().toLowerCase() || 'tcp') as string
    const transportMap: Record<string, VlessTransport> = {
      tcp: 'tcp',
      raw: 'tcp',
      ws: 'ws',
      websocket: 'ws',
      grpc: 'grpc',
      httpupgrade: 'httpupgrade',
      xhttp: 'xhttp',
      splithttp: 'xhttp',
    }
    const transport = transportMap[rawType]
    if (!transport) return null
    const { tls, ok } = parseTlsParams(parsed.params)
    if (!ok) return null
    const pbk = parsed.params.get('pbk')?.trim() || ''
    const sid = parsed.params.get('sid')?.trim() || ''
    if (security === 'reality' && (!pbk || (sid && !/^[0-9a-f]{1,16}$/i.test(sid)))) return null
    const flow = parsed.params.get('flow')?.trim() || undefined
    const encryption = parsed.params.get('encryption')?.trim() || 'none'
    const path = parsed.params.get('path')?.trim() || undefined
    const transportHost = parsed.params.get('host')?.trim() || undefined
    const serviceName =
      parsed.params.get('serviceName')?.trim() ||
      parsed.params.get('service_name')?.trim() ||
      undefined
    const rawMode = parsed.params.get('mode')?.trim().toLowerCase()
    if (transport === 'xhttp' && rawMode && !(xhttpModes as readonly string[]).includes(rawMode))
      return null
    return {
      spec: {
        protocol: 'vless',
        backend: 'auto',
        host: parsed.host,
        port: Number(parsed.rawPort),
        uuid,
        ...(flow ? { flow } : {}),
        encryption,
        security,
        transport,
        ...(path ? { path } : {}),
        ...(transportHost ? { transportHost } : {}),
        ...(serviceName ? { serviceName } : {}),
        ...(transport === 'xhttp' && rawMode ? { xhttpMode: rawMode as XhttpMode } : {}),
        ...(security !== 'none' ? { tls } : {}),
        ...(security === 'reality' ? { reality: { publicKey: pbk, shortId: sid } } : {}),
      },
      remark: parsed.remark,
    }
  }

  if (lower.startsWith('trojan://')) {
    const parsed = extractAuthority(raw, '443')
    if (!parsed || !parsed.userInfo || !validAddress(parsed.host, parsed.rawPort)) return null
    const password = decodePart(parsed.userInfo)
    if (!password) return null
    const rawSecurity = (parsed.params.get('security')?.trim().toLowerCase() || 'tls') as string
    if (rawSecurity !== 'tls' && rawSecurity !== 'reality') return null
    const rawType = (parsed.params.get('type')?.trim().toLowerCase() || 'tcp') as string
    const transportMap: Record<string, TrojanTransport> = {
      tcp: 'tcp',
      raw: 'tcp',
      ws: 'ws',
      websocket: 'ws',
      grpc: 'grpc',
    }
    const transport = transportMap[rawType]
    if (!transport) return null
    const { tls, ok } = parseTlsParams(parsed.params)
    if (!ok) return null
    const pbk = parsed.params.get('pbk')?.trim() || ''
    const sid = parsed.params.get('sid')?.trim() || ''
    if (rawSecurity === 'reality' && (!pbk || (sid && !/^[0-9a-f]{1,16}$/i.test(sid)))) return null
    const path = parsed.params.get('path')?.trim() || undefined
    const transportHost = parsed.params.get('host')?.trim() || undefined
    const serviceName =
      parsed.params.get('serviceName')?.trim() ||
      parsed.params.get('service_name')?.trim() ||
      undefined
    return {
      spec: {
        protocol: 'trojan',
        backend: 'auto',
        host: parsed.host,
        port: Number(parsed.rawPort),
        password,
        security: rawSecurity,
        transport,
        ...(path ? { path } : {}),
        ...(transportHost ? { transportHost } : {}),
        ...(serviceName ? { serviceName } : {}),
        tls,
        ...(rawSecurity === 'reality' ? { reality: { publicKey: pbk, shortId: sid } } : {}),
      },
      remark: parsed.remark,
    }
  }

  if (lower.startsWith('anytls://')) {
    const parsed = extractAuthority(raw, '443')
    if (!parsed || !parsed.userInfo || !validAddress(parsed.host, parsed.rawPort)) return null
    const rawSecurity = parsed.params.get('security')?.trim().toLowerCase()
    if (rawSecurity === 'reality' || parsed.params.get('pbk')?.trim()) return null
    const password = decodePart(parsed.userInfo)
    if (!password) return null
    const { tls, ok } = parseTlsParams(parsed.params)
    if (!ok) return null
    const idleSessionCheckInterval = parseDuration(
      parsed.params.get('idle_session_check_interval') ??
        parsed.params.get('idle-session-check-interval'),
    )
    const idleSessionTimeout = parseDuration(
      parsed.params.get('idle_session_timeout') ?? parsed.params.get('idle-session-timeout'),
    )
    const rawMinIdle =
      parsed.params.get('min_idle_session') ?? parsed.params.get('min-idle-session')
    const minIdle =
      rawMinIdle && /^\d{1,3}$/.test(rawMinIdle.trim()) ? Number(rawMinIdle.trim()) : undefined
    return {
      spec: {
        protocol: 'anytls',
        backend: 'auto',
        host: parsed.host,
        port: Number(parsed.rawPort),
        password,
        ...(idleSessionCheckInterval ? { idleSessionCheckInterval } : {}),
        ...(idleSessionTimeout ? { idleSessionTimeout } : {}),
        ...(minIdle !== undefined && minIdle >= 0 && minIdle <= 64
          ? { minIdleSession: minIdle }
          : {}),
        tls,
      },
      remark: parsed.remark,
    }
  }

  // 兼容旧版 HOST:PORT[:USERNAME[:PASSWORD]]
  if (/^[a-z]+:\/\//i.test(raw)) return null
  const [host, port, username = '', ...parts] = raw.split(':')
  if (!validAddress(host, port)) return null
  return {
    spec: {
      protocol: 'socks5',
      host,
      port: Number(port),
      username,
      password: parts.join(':'),
    },
    remark: '',
  }
}

export function proxySummary(spec: ProxySpec): string {
  if (spec.protocol === 'socks5') return ''
  const parts: string[] = []
  if (spec.protocol === 'hysteria2') {
    if (spec.serverPorts) parts.push(`端口 ${spec.serverPorts}`)
    if (spec.obfs) parts.push(spec.obfs)
    if (spec.tls.pinSHA256) parts.push('SPKI 锁定')
    if (spec.tls.insecure) parts.push('跳过证书校验')
    return parts.join(' · ')
  }
  if (spec.protocol === 'vless') {
    parts.push(spec.security.toUpperCase())
    parts.push(spec.transport.toUpperCase())
    if (spec.flow) parts.push(spec.flow)
    if (spec.tls?.insecure) parts.push('跳过证书校验')
    return parts.join(' · ')
  }
  if (spec.protocol === 'trojan') {
    parts.push(spec.security.toUpperCase())
    parts.push(spec.transport.toUpperCase())
    if (spec.tls.insecure) parts.push('跳过证书校验')
    return parts.join(' · ')
  }
  if (spec.protocol === 'anytls') {
    if (spec.tls.alpn?.length) parts.push(spec.tls.alpn.join('/'))
    if (spec.minIdleSession) parts.push(`热会话 ${spec.minIdleSession}`)
    if (spec.tls.insecure) parts.push('跳过证书校验')
    return parts.join(' · ')
  }
  return ''
}

export function parseLine(input: string) {
  const parsed = parseProxyUri(input)
  if (!parsed || parsed.spec.protocol !== 'socks5') return null
  return {
    host: parsed.spec.host,
    port: String(parsed.spec.port),
    username: parsed.spec.username,
    password: parsed.spec.password,
  }
}
