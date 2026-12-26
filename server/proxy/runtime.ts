import { Problem, requireThat, type Config } from '../config.ts'
import { parsePortRanges } from '../../src/lib/line.ts'
import type { ProxyCapabilities } from '../../src/lib/workspace.ts'
import ipaddr from 'ipaddr.js'
import { isAllowedProxy } from '../transport.ts'
import { ExternalCoreProvider } from './external.ts'
import { LocalCoreProvider } from './local-core.ts'
import type {
  CoreEngine,
  EgressLease,
  EgressRuntime,
  ProxySpecLike,
  ResolvedProxySpec,
  StoredProxyLine,
} from './types.ts'

function engineSupports(engine: CoreEngine, spec: ProxySpecLike): boolean {
  if (spec.protocol === 'vless' && spec.transport === 'xhttp') {
    return engine === 'mihomo'
  }
  if (spec.protocol === 'anytls' && spec.reality) {
    return false
  }
  if (engine === 'mihomo' && (spec.tls?.pinSHA256 || spec.tls?.ech)) {
    return false
  }
  return true
}

function assertPolicy(config: Config, spec: ResolvedProxySpec) {
  requireThat(
    isAllowedProxy(config, spec.address, spec.port),
    403,
    '代理地址或端口已不在管理员许可范围内',
  )
  if (spec.protocol === 'socks5') return
  if (spec.tls?.insecure) {
    requireThat(
      config.proxyCore?.allowInsecure,
      403,
      '当前实例禁止跳过 TLS 证书校验（insecure），请重新配置 pinSHA256 指纹',
    )
  }
  if (spec.protocol === 'hysteria2' && spec.serverPorts) {
    const isPublic = ipaddr.process(spec.address).range() === 'unicast'
    if (!isPublic) {
      const ranges = parsePortRanges(spec.serverPorts)
      requireThat(ranges, 400, '端口跳跃格式无效')
      let total = 0
      for (const range of ranges) {
        total += range.end - range.start + 1
        requireThat(range.end - range.start <= 16 && total <= 32, 403, '非公网代理端口跳跃范围过大')
        for (let p = range.start; p <= range.end; p++) {
          requireThat(
            isAllowedProxy(config, spec.address, p),
            403,
            '非公网代理端口跳跃范围包含未获许可的端口',
          )
        }
      }
    }
  }
}

export function createEgressRuntime(config: Config): EgressRuntime {
  const core = config.proxyCore
  const local = core?.local
    ? new LocalCoreProvider({
        ...core.local,
        allowInsecure: core.allowInsecure,
      })
    : undefined
  const external = core?.external
    ? new ExternalCoreProvider({
        ...core.external,
        allowInsecure: core.allowInsecure,
      })
    : undefined

  const pickBackend = (spec: ProxySpecLike): 'local' | 'external' => {
    requireThat(
      local || external,
      503,
      '当前实例未启用扩展协议核心。请配置 ROUTER_PROXY_CORE_BIN（本地核心）或 ROUTER_PROXY_EXTERNAL_*（外置核心），或继续使用 SOCKS5H / 本地代理端口',
    )
    const wanted = spec.backend && spec.backend !== 'auto' ? spec.backend : core?.defaultBackend
    if (wanted === 'local') {
      requireThat(local, 503, '当前实例未配置本地代理核心（ROUTER_PROXY_CORE_BIN）')
      requireThat(
        engineSupports(local.engine, spec),
        400,
        `当前本地核心（${local.engine}）不支持该协议/传输组合`,
      )
      return 'local'
    }
    if (wanted === 'external') {
      requireThat(external, 503, '当前实例未配置外置代理核心（ROUTER_PROXY_EXTERNAL_*）')
      requireThat(
        engineSupports(external.engine, spec),
        400,
        `当前外置核心（${external.engine}）不支持该协议/传输组合`,
      )
      return 'external'
    }
    // auto 模式：优先匹配支持该传输组合的后端（如 VLESS + XHTTP 优先选 mihomo）。
    if (local && engineSupports(local.engine, spec)) return 'local'
    if (external && engineSupports(external.engine, spec)) return 'external'
    throw new Problem(
      400,
      '当前已配置的代理核心不支持该协议/传输组合（例如 VLESS XHTTP 需使用 mihomo 内核）',
    )
  }

  return {
    capabilities(): ProxyCapabilities {
      const hasExtended = Boolean(local || external)
      return {
        protocols: hasExtended ? ['socks5', 'hysteria2', 'vless', 'trojan', 'anytls'] : ['socks5'],
        backends: [
          'direct',
          ...(local ? (['local'] as const) : []),
          ...(external ? (['external'] as const) : []),
        ],
        ...(local ? { localCore: local.engine } : {}),
        ...(external ? { externalCore: external.mode, externalEngine: external.engine } : {}),
        allowInsecure: Boolean(core?.allowInsecure),
      }
    },

    assertSupported(spec) {
      if (spec.protocol === 'socks5') return
      pickBackend(spec)
    },

    pickBackend(spec) {
      return pickBackend(spec)
    },

    async acquire(line, options) {
      assertPolicy(config, line.spec)
      if (line.spec.protocol === 'socks5') {
        return {
          connection: {
            host: line.spec.host,
            address: line.spec.address,
            port: line.spec.port,
            username: line.spec.username,
            password: line.spec.password,
          },
          managed: false,
          backend: 'direct',
          release: () => {},
        }
      }
      const target = pickBackend(line.spec)
      return target === 'local'
        ? local!.acquire(line.id, line.spec, options?.signal)
        : external!.acquire(line.id, line.spec, options?.signal)
    },

    async withProbe(spec, fn, options) {
      assertPolicy(config, spec)
      if (spec.protocol === 'socks5') {
        return fn({
          connection: {
            host: spec.host,
            address: spec.address,
            port: spec.port,
            username: spec.username,
            password: spec.password,
          },
          managed: false,
          backend: 'direct',
          release: () => {},
        })
      }
      const target = pickBackend(spec)
      return target === 'local'
        ? local!.withProbe(spec, fn, options?.signal)
        : external!.withProbe(spec, fn, options?.signal)
    },

    async invalidate(lineId) {
      await Promise.allSettled([local?.invalidate(lineId), external?.invalidate(lineId)])
    },

    async syncExternal(lines: StoredProxyLine[]) {
      if (!external) return
      // 仅同步实际路由至 external 的线路，绝不把 local 线路明文凭据写入外置共享文件。
      const filtered = lines.filter((line) => {
        if (line.spec.protocol === 'socks5') return false
        try {
          assertPolicy(config, line.spec)
          return pickBackend(line.spec) === 'external'
        } catch {
          return false
        }
      })
      await external.sync(filtered)
    },

    clean() {
      local?.clean()
    },

    async close() {
      await Promise.allSettled([local?.close(), external?.waitIdle()])
    },
  }
}

export function directOnlyLease(
  config: Pick<Config, 'trustedProxies'>,
  line: { host: string; address: string; port: number; username: string; password: string },
): EgressLease {
  requireThat(isAllowedProxy(config, line.address, line.port), 403, '代理地址未获许可')
  return {
    connection: line,
    managed: false,
    backend: 'direct',
    release: () => {},
  }
}
