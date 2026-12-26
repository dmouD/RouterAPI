import { Problem, requireThat } from '../config.ts'
import { parsePortRanges } from '../../src/lib/line.ts'
import type {
  AnyTlsInput,
  CoreEngine,
  Hysteria2Input,
  ResolvedProxySpec,
  TrojanInput,
  VlessInput,
} from './types.ts'

export type InboundAuth = {
  username: string
  password: string
}

export type SharedRouteEntry = {
  tag: string
  auth: InboundAuth
  spec: Exclude<ResolvedProxySpec, { protocol: 'socks5' }>
}

function singBoxPorts(raw: string): string[] {
  const ranges = parsePortRanges(raw)
  if (!ranges) throw new Problem(400, '端口跳跃格式无效')
  return ranges.map((r) => (r.start === r.end ? `${r.start}:${r.start}` : `${r.start}:${r.end}`))
}

function mihomoPorts(raw: string): string {
  const ranges = parsePortRanges(raw)
  if (!ranges) throw new Problem(400, '端口跳跃格式无效')
  return ranges.map((r) => (r.start === r.end ? `${r.start}` : `${r.start}-${r.end}`)).join(',')
}

function secondsFromDuration(raw: string | undefined): number | undefined {
  if (!raw) return undefined
  const match = /^([1-9]\d{0,4})(s|m|h)$/.exec(raw.trim())
  if (!match) return undefined
  const value = Number(match[1])
  if (match[2] === 's') return value
  if (match[2] === 'm') return value * 60
  return value * 3600
}

function singBoxTls(
  spec: Exclude<ResolvedProxySpec, { protocol: 'socks5' }>,
  allowInsecure: boolean,
) {
  if (spec.protocol === 'vless' && spec.security === 'none') return undefined
  const tls = spec.tls ?? {}
  if (tls.insecure) {
    requireThat(
      allowInsecure,
      403,
      '当前实例禁止跳过 TLS 证书校验（insecure），请改用 pinSHA256 锁定证书或联系管理员显式放开',
    )
  }
  const serverName = tls.sni || spec.host
  const block: Record<string, unknown> = {
    enabled: true,
    server_name: serverName,
    insecure: Boolean(tls.insecure),
  }
  if (tls.alpn?.length) block.alpn = tls.alpn
  if (tls.pinSHA256) block.certificate_public_key_sha256 = [tls.pinSHA256]
  if (tls.ech) block.ech = { enabled: true, config: [tls.ech] }
  if (tls.fp && spec.protocol !== 'hysteria2') {
    block.utls = { enabled: true, fingerprint: tls.fp }
  }
  if ((spec.protocol === 'vless' || spec.protocol === 'trojan') && spec.security === 'reality') {
    requireThat(spec.reality?.publicKey, 400, 'REALITY 缺少 publicKey（pbk）')
    block.utls = { enabled: true, fingerprint: tls.fp || 'chrome' }
    block.reality = {
      enabled: true,
      public_key: spec.reality.publicKey,
      ...(spec.reality.shortId ? { short_id: spec.reality.shortId } : {}),
    }
  }
  return block
}

function singBoxTransport(spec: VlessInput | TrojanInput) {
  if (spec.transport === 'tcp') return undefined
  if (spec.transport === 'xhttp') {
    throw new Problem(400, 'sing-box 官方内核不支持 VLESS XHTTP 传输，请切换为 mihomo 内核')
  }
  if (spec.transport === 'ws') {
    const out: Record<string, unknown> = { type: 'ws', path: spec.path || '/' }
    const hostHeader = spec.transportHost || spec.tls?.sni || spec.host
    if (hostHeader) out.headers = { Host: hostHeader }
    return out
  }
  if (spec.transport === 'grpc') {
    return { type: 'grpc', service_name: spec.serviceName || '' }
  }
  if (spec.transport === 'httpupgrade') {
    const out: Record<string, unknown> = { type: 'httpupgrade', path: spec.path || '/' }
    const hostHeader = spec.transportHost || spec.tls?.sni || spec.host
    if (hostHeader) out.host = hostHeader
    return out
  }
  return undefined
}

function singBoxOutbound(
  tag: string,
  spec: Exclude<ResolvedProxySpec, { protocol: 'socks5' }>,
  allowInsecure: boolean,
): Record<string, unknown> {
  // 始终填入后端已校验并锁定的公网 IPv4，防止二次 DNS 解析造成 DNS Rebinding。
  const tls = singBoxTls(spec, allowInsecure)
  if (spec.protocol === 'hysteria2') {
    const hy = spec as Hysteria2Input & { address: string }
    const out: Record<string, unknown> = {
      type: 'hysteria2',
      tag,
      server: hy.address,
      password: hy.password,
      tls,
    }
    if (hy.serverPorts) {
      out.server_ports = singBoxPorts(hy.serverPorts)
      if (hy.hopInterval) out.hop_interval = hy.hopInterval
    } else {
      out.server_port = hy.port
    }
    if (hy.upMbps) out.up_mbps = hy.upMbps
    if (hy.downMbps) out.down_mbps = hy.downMbps
    if (hy.obfs === 'salamander') {
      requireThat(hy.obfsPassword, 400, 'Hysteria2 salamander 混淆需要提供 obfs-password')
      out.obfs = { type: 'salamander', password: hy.obfsPassword }
    }
    return out
  }
  if (spec.protocol === 'vless') {
    const vless = spec as VlessInput & { address: string }
    const out: Record<string, unknown> = {
      type: 'vless',
      tag,
      server: vless.address,
      server_port: vless.port,
      uuid: vless.uuid,
      packet_encoding: 'xudp',
    }
    if (vless.flow) out.flow = vless.flow
    if (tls) out.tls = tls
    const transport = singBoxTransport(vless)
    if (transport) out.transport = transport
    return out
  }
  if (spec.protocol === 'trojan') {
    const trojan = spec as TrojanInput & { address: string }
    const out: Record<string, unknown> = {
      type: 'trojan',
      tag,
      server: trojan.address,
      server_port: trojan.port,
      password: trojan.password,
      tls,
    }
    const transport = singBoxTransport(trojan)
    if (transport) out.transport = transport
    return out
  }
  const anytls = spec as AnyTlsInput & { address: string }
  requireThat(!('reality' in anytls && anytls.reality), 400, 'AnyTLS 不支持 REALITY')
  const out: Record<string, unknown> = {
    type: 'anytls',
    tag,
    server: anytls.address,
    server_port: anytls.port,
    password: anytls.password,
    tls,
  }
  if (anytls.idleSessionCheckInterval)
    out.idle_session_check_interval = anytls.idleSessionCheckInterval
  if (anytls.idleSessionTimeout) out.idle_session_timeout = anytls.idleSessionTimeout
  if (anytls.minIdleSession !== undefined) out.min_idle_session = anytls.minIdleSession
  return out
}

function mihomoProxy(
  name: string,
  spec: Exclude<ResolvedProxySpec, { protocol: 'socks5' }>,
  allowInsecure: boolean,
): Record<string, unknown> {
  const tls = spec.tls ?? {}
  if (tls.insecure) {
    requireThat(
      allowInsecure,
      403,
      '当前实例禁止跳过 TLS 证书校验（insecure），请改用 pinSHA256 锁定证书或联系管理员显式放开',
    )
  }
  requireThat(
    !tls.pinSHA256,
    400,
    'mihomo 暂不支持按 SPKI 公钥 pinSHA256 锁定（其 fingerprint 为整张证书指纹），请改用 sing-box 内核',
  )
  requireThat(!tls.ech, 400, 'mihomo 渲染暂不支持 ECH，请改用 sing-box 内核')
  const sni = tls.sni || spec.host
  if (spec.protocol === 'hysteria2') {
    const hy = spec as Hysteria2Input & { address: string }
    const out: Record<string, unknown> = {
      name,
      type: 'hysteria2',
      server: hy.address,
      port: hy.port,
      password: hy.password,
      sni,
      'skip-cert-verify': Boolean(tls.insecure),
    }
    if (hy.serverPorts) {
      out.ports = mihomoPorts(hy.serverPorts)
      const sec = secondsFromDuration(hy.hopInterval)
      if (sec) out['hop-interval'] = sec
    }
    if (hy.upMbps) out.up = `${hy.upMbps} Mbps`
    if (hy.downMbps) out.down = `${hy.downMbps} Mbps`
    if (hy.obfs === 'salamander') {
      requireThat(hy.obfsPassword, 400, 'Hysteria2 salamander 混淆需要提供 obfs-password')
      out.obfs = 'salamander'
      out['obfs-password'] = hy.obfsPassword
    }
    if (tls.alpn?.length) out.alpn = tls.alpn
    return out
  }
  if (spec.protocol === 'vless') {
    const vless = spec as VlessInput & { address: string }
    const out: Record<string, unknown> = {
      name,
      type: 'vless',
      server: vless.address,
      port: vless.port,
      uuid: vless.uuid,
      udp: true,
      tls: vless.security !== 'none',
      network: vless.transport === 'httpupgrade' ? 'ws' : vless.transport,
    }
    if (vless.flow) out.flow = vless.flow
    if (vless.security !== 'none') {
      out.servername = sni
      out['skip-cert-verify'] = Boolean(tls.insecure)
      if (tls.alpn?.length) out.alpn = tls.alpn
      if (tls.fp) out['client-fingerprint'] = tls.fp
    }
    if (vless.security === 'reality') {
      requireThat(vless.reality?.publicKey, 400, 'REALITY 缺少 publicKey（pbk）')
      out['client-fingerprint'] = tls.fp || 'chrome'
      out['reality-opts'] = {
        'public-key': vless.reality.publicKey,
        ...(vless.reality.shortId ? { 'short-id': vless.reality.shortId } : {}),
      }
    }
    if (vless.transport === 'ws' || vless.transport === 'httpupgrade') {
      const wsOpts: Record<string, unknown> = { path: vless.path || '/' }
      const hostHeader = vless.transportHost || sni
      if (hostHeader) wsOpts.headers = { Host: hostHeader }
      if (vless.transport === 'httpupgrade') wsOpts['v2ray-http-upgrade'] = true
      out['ws-opts'] = wsOpts
    } else if (vless.transport === 'grpc') {
      out['grpc-opts'] = { 'grpc-service-name': vless.serviceName || '' }
    } else if (vless.transport === 'xhttp') {
      const xhttpOpts: Record<string, unknown> = {
        path: vless.path || '/',
        mode: vless.xhttpMode || 'auto',
      }
      const hostHeader = vless.transportHost || sni
      if (hostHeader) xhttpOpts.headers = { Host: hostHeader }
      out['xhttp-opts'] = xhttpOpts
    }
    return out
  }
  if (spec.protocol === 'trojan') {
    const trojan = spec as TrojanInput & { address: string }
    const out: Record<string, unknown> = {
      name,
      type: 'trojan',
      server: trojan.address,
      port: trojan.port,
      password: trojan.password,
      udp: true,
      sni,
      'skip-cert-verify': Boolean(tls.insecure),
      network: trojan.transport,
    }
    if (tls.alpn?.length) out.alpn = tls.alpn
    if (tls.fp) out['client-fingerprint'] = tls.fp
    if (trojan.security === 'reality') {
      requireThat(trojan.reality?.publicKey, 400, 'REALITY 缺少 publicKey（pbk）')
      out['client-fingerprint'] = tls.fp || 'chrome'
      out['reality-opts'] = {
        'public-key': trojan.reality.publicKey,
        ...(trojan.reality.shortId ? { 'short-id': trojan.reality.shortId } : {}),
      }
    }
    if (trojan.transport === 'ws') {
      const wsOpts: Record<string, unknown> = { path: trojan.path || '/' }
      const hostHeader = trojan.transportHost || sni
      if (hostHeader) wsOpts.headers = { Host: hostHeader }
      out['ws-opts'] = wsOpts
    } else if (trojan.transport === 'grpc') {
      out['grpc-opts'] = { 'grpc-service-name': trojan.serviceName || '' }
    }
    return out
  }
  const anytls = spec as AnyTlsInput & { address: string }
  requireThat(!('reality' in anytls && anytls.reality), 400, 'mihomo 不支持 AnyTLS + REALITY')
  const out: Record<string, unknown> = {
    name,
    type: 'anytls',
    server: anytls.address,
    port: anytls.port,
    password: anytls.password,
    udp: true,
    sni,
    'skip-cert-verify': Boolean(tls.insecure),
  }
  if (tls.alpn?.length) out.alpn = tls.alpn
  if (tls.fp) out['client-fingerprint'] = tls.fp
  const checkSec = secondsFromDuration(anytls.idleSessionCheckInterval)
  const timeoutSec = secondsFromDuration(anytls.idleSessionTimeout)
  if (checkSec) out['idle-session-check-interval'] = checkSec
  if (timeoutSec) out['idle-session-timeout'] = timeoutSec
  return out
}

export const mihomoPrivateRejectRules = [
  'IP-CIDR,0.0.0.0/8,REJECT,no-resolve',
  'IP-CIDR,10.0.0.0/8,REJECT,no-resolve',
  'IP-CIDR,100.64.0.0/10,REJECT,no-resolve',
  'IP-CIDR,127.0.0.0/8,REJECT,no-resolve',
  'IP-CIDR,169.254.0.0/16,REJECT,no-resolve',
  'IP-CIDR,172.16.0.0/12,REJECT,no-resolve',
  'IP-CIDR,192.168.0.0/16,REJECT,no-resolve',
  'IP-CIDR,224.0.0.0/4,REJECT,no-resolve',
  'IP-CIDR6,::/128,REJECT,no-resolve',
  'IP-CIDR6,::1/128,REJECT,no-resolve',
  'IP-CIDR6,fc00::/7,REJECT,no-resolve',
  'IP-CIDR6,fe80::/10,REJECT,no-resolve',
  'IP-CIDR6,ff00::/8,REJECT,no-resolve',
] as const

// 渲染单个节点配置（绝不包含 direct outbound，严禁回退直连）。
export function renderSingleCoreConfig(
  engine: CoreEngine,
  spec: Exclude<ResolvedProxySpec, { protocol: 'socks5' }>,
  listenPort: number,
  auth: InboundAuth,
  allowInsecure = false,
): string {
  if (engine === 'sing-box') {
    const config = {
      log: { disabled: true, level: 'error' },
      inbounds: [
        {
          type: 'socks',
          tag: 'socks-in',
          listen: '127.0.0.1',
          listen_port: listenPort,
          users: [{ username: auth.username, password: auth.password }],
        },
      ],
      outbounds: [singBoxOutbound('proxy-out', spec, allowInsecure)],
      route: {
        rules: [{ action: 'reject', ip_is_private: true }],
        final: 'proxy-out',
      },
    }
    return JSON.stringify(config)
  }

  // YAML 1.2 完全兼容 JSON 子集，避免引入额外 YAML 序列化依赖与注入风险。
  const config = {
    'socks-port': listenPort,
    'allow-lan': false,
    'bind-address': '127.0.0.1',
    mode: 'rule',
    'log-level': 'silent',
    authentication: [`${auth.username}:${auth.password}`],
    'skip-auth-prefixes': [],
    proxies: [mihomoProxy('proxy-out', spec, allowInsecure)],
    rules: [...mihomoPrivateRejectRules, 'MATCH,proxy-out'],
  }
  return JSON.stringify(config)
}

// 渲染外置共享配置（单端口 + 多用户按 auth_user 隔离路由，绝不含 direct）。
export function renderSharedCoreConfig(
  engine: CoreEngine,
  entries: SharedRouteEntry[],
  listenHost: string,
  listenPort: number,
  allowInsecure = false,
): string {
  if (engine === 'sing-box') {
    const users = entries.map((e) => ({ username: e.auth.username, password: e.auth.password }))
    const outbounds = entries.map((e) => singBoxOutbound(e.tag, e.spec, allowInsecure))
    const rules: Record<string, unknown>[] = entries.map((e) => ({
      inbound: ['socks-in'],
      auth_user: [e.auth.username],
      outbound: e.tag,
    }))
    // 拒绝私有目的地址（与单节点模式保持一致），未命中已授权用户时一律 reject，杜绝直连回退。
    rules.unshift({ action: 'reject', ip_is_private: true })
    rules.push({ inbound: ['socks-in'], action: 'reject' })
    return JSON.stringify({
      log: { disabled: true, level: 'error' },
      inbounds: [
        {
          type: 'socks',
          tag: 'socks-in',
          listen: listenHost,
          listen_port: listenPort,
          users,
        },
      ],
      outbounds,
      route: { rules },
    })
  }

  // mihomo 不支持类似 sing-box 的 auth_user 规则字段；改用 listeners 多端口模式需要每个条目带独立端口。
  // 为保持单端口共享配置的安全与确定性，这里仅允许单节点映射；多节点推荐使用 sing-box 或 Sidecar 模式。
  requireThat(
    entries.length <= 1,
    400,
    '外置共享单端口配置模式暂仅支持 sing-box 多用户分流（auth_user），mihomo 请使用本地核心或 Sidecar 模式',
  )
  const rules = entries.length
    ? [...mihomoPrivateRejectRules, `MATCH,${entries[0].tag}`]
    : ['MATCH,REJECT']
  return JSON.stringify({
    'socks-port': listenPort,
    'allow-lan': false,
    'bind-address': listenHost,
    mode: 'rule',
    'log-level': 'silent',
    authentication: entries.map((e) => `${e.auth.username}:${e.auth.password}`),
    'skip-auth-prefixes': [],
    proxies: entries.map((e) => mihomoProxy(e.tag, e.spec, allowInsecure)),
    rules,
  })
}
