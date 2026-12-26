import { expect, test } from 'vitest'
import {
  formatServerPorts,
  normalizePinSha256,
  parsePortRanges,
  parseProxyUri,
  proxySummary,
} from '../../src/lib/line'
import {
  mihomoPrivateRejectRules,
  renderSharedCoreConfig,
  renderSingleCoreConfig,
} from '../../server/proxy/render'
import { createEgressRuntime } from '../../server/proxy/runtime'
import { settings } from '../../server/config'

const sampleUuid = '11111111-2222-3333-4444-555555555555'
const sampleHexPin = 'ab'.repeat(32)
const samplePbk = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopq'

test('解析 Hysteria2 / hy2 分享链接（含端口跳跃、obfs、pinSHA256、默认端口）', () => {
  const parsed = parseProxyUri(
    `hy2://user%3Apass@node.example.com:123,20000-20010/?obfs=salamander&obfs-password=obfspass&sni=sni.example.com&hop-interval=30s&upmbps=50&downmbps=200&pinSHA256=${sampleHexPin}#Hy2-Node`,
  )
  expect(parsed).not.toBeNull()
  expect(parsed!.remark).toBe('Hy2-Node')
  expect(parsed!.spec.protocol).toBe('hysteria2')
  if (parsed!.spec.protocol !== 'hysteria2') throw Error()
  expect(parsed!.spec.host).toBe('node.example.com')
  expect(parsed!.spec.port).toBe(123)
  expect(parsed!.spec.password).toBe('user:pass')
  expect(parsed!.spec.serverPorts).toBe('123,20000-20010')
  expect(parsed!.spec.hopInterval).toBe('30s')
  expect(parsed!.spec.obfs).toBe('salamander')
  expect(parsed!.spec.obfsPassword).toBe('obfspass')
  expect(parsed!.spec.upMbps).toBe(50)
  expect(parsed!.spec.downMbps).toBe(200)
  expect(parsed!.spec.tls.sni).toBe('sni.example.com')
  expect(parsed!.spec.tls.pinSHA256).toBe(normalizePinSha256(sampleHexPin))

  const summary = proxySummary(parsed!.spec)
  expect(summary).toContain('端口 123,20000-20010')
  expect(summary).toContain('salamander')
  expect(summary).toContain('SPKI 锁定')
  expect(summary).not.toContain('user:pass')
  expect(summary).not.toContain('obfspass')

  const defaultPort = parseProxyUri('hysteria2://secret@hy.example.com')
  expect(defaultPort?.spec.port).toBe(443)

  // 缺少 salamander 混淆密码或 pin 格式无效时拒绝
  expect(parseProxyUri('hy2://secret@hy.example.com?obfs=salamander')).toBeNull()
  expect(parseProxyUri('hy2://secret@hy.example.com?pinSHA256=not-a-pin')).toBeNull()
})

test('解析 VLESS（REALITY / WS / gRPC / HTTPUpgrade / XHTTP）与异常处理', () => {
  const reality = parseProxyUri(
    `vless://${sampleUuid}@vless.example.com:443?security=reality&encryption=none&pbk=${samplePbk}&sid=a1b2c3d4&fp=chrome&flow=xtls-rprx-vision&type=tcp&sni=microsoft.com#VLESS-R`,
  )
  expect(reality?.spec.protocol).toBe('vless')
  if (reality?.spec.protocol !== 'vless') throw Error()
  expect(reality.spec.uuid).toBe(sampleUuid)
  expect(reality.spec.security).toBe('reality')
  expect(reality.spec.flow).toBe('xtls-rprx-vision')
  expect(reality.spec.reality).toEqual({ publicKey: samplePbk, shortId: 'a1b2c3d4' })
  const summary = proxySummary(reality.spec)
  expect(summary).toBe('REALITY · TCP · xtls-rprx-vision')
  expect(summary).not.toContain(sampleUuid)
  expect(summary).not.toContain(samplePbk)

  const xhttp = parseProxyUri(
    `vless://${sampleUuid}@cdn.example.com:443?security=tls&type=xhttp&mode=packet-up&path=%2Fxhttp&host=cdn.example.com&alpn=h2,http/1.1`,
  )
  expect(xhttp?.spec.protocol).toBe('vless')
  if (xhttp?.spec.protocol !== 'vless') throw Error()
  expect(xhttp.spec.transport).toBe('xhttp')
  expect(xhttp.spec.xhttpMode).toBe('packet-up')
  expect(xhttp.spec.path).toBe('/xhttp')
  expect(xhttp.spec.tls?.alpn).toEqual(['h2', 'http/1.1'])

  // 缺 pbk、非法 UUID、非法 sid、非法 xhttp mode 均拒绝
  expect(parseProxyUri(`vless://${sampleUuid}@a.example:443?security=reality`)).toBeNull()
  expect(parseProxyUri('vless://bad-uuid@a.example:443?security=tls')).toBeNull()
  expect(
    parseProxyUri(`vless://${sampleUuid}@a.example:443?security=reality&pbk=${samplePbk}&sid=zzzz`),
  ).toBeNull()
  expect(
    parseProxyUri(`vless://${sampleUuid}@a.example:443?security=tls&type=xhttp&mode=bad`),
  ).toBeNull()
})

test('解析 Trojan 与 AnyTLS，拒绝 AnyTLS + REALITY 组合', () => {
  const trojan = parseProxyUri(
    'trojan://t-pass@tr.example.com:443?type=grpc&serviceName=svc-a&sni=tr.example.com#TR',
  )
  expect(trojan?.spec.protocol).toBe('trojan')
  if (trojan?.spec.protocol !== 'trojan') throw Error()
  expect(trojan.spec.transport).toBe('grpc')
  expect(trojan.spec.serviceName).toBe('svc-a')
  expect(proxySummary(trojan.spec)).not.toContain('t-pass')

  const anytls = parseProxyUri(
    'anytls://a-pass@any.example.com:8443?sni=any.example.com&fp=chrome&alpn=h2,http/1.1&idle_session_check_interval=30s&idle_session_timeout=60s&min_idle_session=2#Any',
  )
  expect(anytls?.spec.protocol).toBe('anytls')
  if (anytls?.spec.protocol !== 'anytls') throw Error()
  expect(anytls.spec.port).toBe(8443)
  expect(anytls.spec.idleSessionCheckInterval).toBe('30s')
  expect(anytls.spec.idleSessionTimeout).toBe('60s')
  expect(anytls.spec.minIdleSession).toBe(2)
  expect(proxySummary(anytls.spec)).not.toContain('a-pass')

  expect(
    parseProxyUri(`anytls://a-pass@any.example.com:443?security=reality&pbk=${samplePbk}`),
  ).toBeNull()
})

test('端口跳跃与 pinSHA256 工具边界', () => {
  expect(parsePortRanges('123, 5000-6000')).toEqual([
    { start: 123, end: 123 },
    { start: 5000, end: 6000 },
  ])
  expect(formatServerPorts('443, 20000:20005')).toBe('443,20000-20005')
  expect(parsePortRanges('6000-5000')).toBeNull()
  expect(parsePortRanges('0-10')).toBeNull()
  const base64 = normalizePinSha256(sampleHexPin)
  expect(base64).toMatch(/^[A-Za-z0-9+/]{43}=$/)
  expect(normalizePinSha256('ab:'.repeat(31) + 'ab')).toBe(base64)
  expect(normalizePinSha256(base64!)).toBe(base64)
  expect(normalizePinSha256('1234')).toBeNull()
})

test('渲染 sing-box 1.12+ 与 mihomo 配置：锁定 IPv4、禁 direct 回退、拦截不安全配置', () => {
  const auth = { username: 'ra-user', password: 'ra-password' }
  const hy = {
    protocol: 'hysteria2' as const,
    backend: 'auto' as const,
    host: 'node.example.com',
    address: '203.0.113.10',
    port: 443,
    serverPorts: '20000-20010',
    hopInterval: '30s',
    password: 'hy-secret',
    tls: { sni: 'sni.example.com', pinSHA256: normalizePinSha256(sampleHexPin)! },
  }
  const sb = JSON.parse(renderSingleCoreConfig('sing-box', hy, 18080, auth, false))
  expect(sb.inbounds[0]).toMatchObject({
    type: 'socks',
    listen: '127.0.0.1',
    listen_port: 18080,
    users: [auth],
  })
  expect(sb.outbounds).toHaveLength(1)
  expect(sb.outbounds[0]).toMatchObject({
    type: 'hysteria2',
    server: '203.0.113.10',
    server_ports: ['20000:20010'],
    hop_interval: '30s',
    tls: {
      enabled: true,
      server_name: 'sni.example.com',
      insecure: false,
      certificate_public_key_sha256: [hy.tls.pinSHA256],
    },
  })
  expect(
    sb.outbounds.some((o: { type: string }) => o.type === 'direct' || o.type === 'block'),
  ).toBe(false)
  expect(sb.route.final).toBe('proxy-out')

  const xhttp = {
    protocol: 'vless' as const,
    backend: 'auto' as const,
    host: 'cdn.example.com',
    address: '203.0.113.20',
    port: 443,
    uuid: sampleUuid,
    encryption: 'none',
    security: 'tls' as const,
    transport: 'xhttp' as const,
    path: '/xh',
    xhttpMode: 'stream-up' as const,
    tls: { sni: 'cdn.example.com' },
  }
  expect(() => renderSingleCoreConfig('sing-box', xhttp, 18080, auth, false)).toThrow(/XHTTP/)
  const mh = JSON.parse(renderSingleCoreConfig('mihomo', xhttp, 18081, auth, false))
  expect(mh['bind-address']).toBe('127.0.0.1')
  expect(mh['allow-lan']).toBe(false)
  expect(mh.authentication).toEqual(['ra-user:ra-password'])
  expect(mh.proxies[0]).toMatchObject({
    type: 'vless',
    server: '203.0.113.20',
    network: 'xhttp',
    'xhttp-opts': { path: '/xh', mode: 'stream-up', headers: { Host: 'cdn.example.com' } },
  })
  expect(mh.rules).toEqual([...mihomoPrivateRejectRules, 'MATCH,proxy-out'])

  // mihomo 不支持 SPKI pinSHA256 与 ECH，明确拒绝而非静默丢弃或误转证书指纹
  expect(() => renderSingleCoreConfig('mihomo', hy, 18082, auth, false)).toThrow(/pinSHA256/)
  expect(() =>
    renderSingleCoreConfig(
      'mihomo',
      { ...hy, tls: { sni: 'sni.example.com', ech: 'AAAA' } },
      18082,
      auth,
      false,
    ),
  ).toThrow(/ECH/)

  // 默认禁止 insecure=true
  expect(() =>
    renderSingleCoreConfig(
      'sing-box',
      { ...hy, tls: { ...hy.tls, insecure: true } },
      18080,
      auth,
      false,
    ),
  ).toThrow(/insecure/)
  expect(() =>
    renderSingleCoreConfig(
      'mihomo',
      { ...hy, tls: { sni: 'sni.example.com', insecure: true } },
      18080,
      auth,
      false,
    ),
  ).toThrow(/insecure/)

  const hyPlain = { ...hy, tls: { sni: 'sni.example.com' } }
  // 共享 sing-box auth_user 配置默认末尾 reject，绝不直连
  const shared = JSON.parse(
    renderSharedCoreConfig(
      'sing-box',
      [
        { tag: 'line-a', auth: { username: 'u-a', password: 'p-a' }, spec: hyPlain },
        { tag: 'line-b', auth: { username: 'u-b', password: 'p-b' }, spec: hyPlain },
      ],
      '127.0.0.1',
      10800,
      false,
    ),
  )
  expect(shared.inbounds[0].users).toHaveLength(2)
  expect(shared.route.rules).toEqual([
    { action: 'reject', ip_is_private: true },
    { inbound: ['socks-in'], auth_user: ['u-a'], outbound: 'line-a' },
    { inbound: ['socks-in'], auth_user: ['u-b'], outbound: 'line-b' },
    { inbound: ['socks-in'], action: 'reject' },
  ])
  const sharedMihomo = JSON.parse(
    renderSharedCoreConfig(
      'mihomo',
      [{ tag: 'line-a', auth: { username: 'u-a', password: 'p-a' }, spec: hyPlain }],
      '127.0.0.1',
      10800,
      false,
    ),
  )
  expect(sharedMihomo.rules).toEqual([...mihomoPrivateRejectRules, 'MATCH,line-a'])
  expect(() =>
    renderSharedCoreConfig(
      'mihomo',
      [
        { tag: 'line-a', auth: { username: 'u-a', password: 'p-a' }, spec: hyPlain },
        { tag: 'line-b', auth: { username: 'u-b', password: 'p-b' }, spec: hyPlain },
      ],
      '127.0.0.1',
      10800,
      false,
    ),
  ).toThrow(/auth_user/)
})

test('EgressRuntime 能力探测与 auto 路由按核心能力分流', async () => {
  const cfg = settings({
    ROUTER_PROXY_CORE_MODE: 'auto',
    ROUTER_PROXY_CORE_TYPE: 'sing-box',
    ROUTER_PROXY_CORE_BIN: '/usr/local/bin/sing-box',
    ROUTER_PROXY_EXTERNAL_URL: 'http://127.0.0.1:10900',
    ROUTER_PROXY_EXTERNAL_TOKEN: 'secret-token-value-123456',
    ROUTER_PROXY_EXTERNAL_ENGINE: 'mihomo',
  })
  const runtime = createEgressRuntime(cfg)
  expect(runtime.capabilities()).toEqual({
    protocols: ['socks5', 'hysteria2', 'vless', 'trojan', 'anytls'],
    backends: ['direct', 'local', 'external'],
    localCore: 'sing-box',
    externalCore: 'sidecar',
    externalEngine: 'mihomo',
    allowInsecure: false,
  })
  expect(() =>
    runtime.assertSupported({ protocol: 'vless', backend: 'local', transport: 'xhttp' }),
  ).toThrow(/sing-box/)
  expect(() =>
    runtime.assertSupported({ protocol: 'vless', backend: 'auto', transport: 'xhttp' }),
  ).not.toThrow()
  expect(() =>
    runtime.assertSupported({
      protocol: 'hysteria2',
      backend: 'external',
      tls: { pinSHA256: normalizePinSha256(sampleHexPin)! },
    }),
  ).toThrow(/mihomo/)
  expect(() =>
    runtime.assertSupported({
      protocol: 'hysteria2',
      backend: 'external',
      tls: { ech: 'AAAA' },
    }),
  ).toThrow(/mihomo/)
  await runtime.close()
})
