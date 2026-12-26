import { z } from 'zod'
import {
  formatServerPorts,
  normalizePinSha256,
  proxyBackends,
  trojanTransports,
  vlessTransports,
  xhttpModes,
  type ProxyBackend,
  type ProxyProtocol,
} from '../../src/lib/line.ts'
import type { ProxyCapabilities } from '../../src/lib/workspace.ts'

export type CoreEngine = 'sing-box' | 'mihomo'

const shortSecret = z
  .string()
  .min(1)
  .max(512)
  .refine((v) => !v.includes('\0'))
const optionalCredential = z
  .string()
  .refine((v) => Buffer.byteLength(v) <= 255 && !v.includes('\0'))
const domainOrIp = z.string().trim().min(1).max(253)
const portNumber = z.number().int().min(1).max(65535)
const durationField = z
  .string()
  .trim()
  .regex(/^[1-9]\d{0,4}(?:s|m|h)$/)
const alpnItem = z
  .string()
  .trim()
  .regex(/^[a-z0-9./_-]{1,32}$/i)
const fingerprintField = z
  .string()
  .trim()
  .regex(/^[a-z0-9._-]{1,32}$/i)
const safePath = z
  .string()
  .trim()
  .max(512)
  .refine((v) => !/[\r\n\0]/.test(v))
const safeHost = z
  .string()
  .trim()
  .max(253)
  .refine((v) => !/[\r\n\0]/.test(v))

export const tlsSpecSchema = z.object({
  sni: domainOrIp.optional(),
  insecure: z.boolean().optional(),
  alpn: z.array(alpnItem).max(8).optional(),
  fp: fingerprintField.optional(),
  pinSHA256: z
    .string()
    .trim()
    .transform((v, ctx) => {
      const normalized = normalizePinSha256(v)
      if (!normalized) {
        ctx.addIssue({ code: 'custom', message: 'pinSHA256 格式无效' })
        return z.NEVER
      }
      return normalized
    })
    .optional(),
  ech: z
    .string()
    .trim()
    .min(4)
    .max(8192)
    .regex(/^[A-Za-z0-9+/=_-]+$/)
    .optional(),
})

export const realitySpecSchema = z.object({
  publicKey: z
    .string()
    .trim()
    .min(16)
    .max(128)
    .regex(/^[A-Za-z0-9+/=_-]+$/),
  shortId: z
    .string()
    .trim()
    .max(16)
    .regex(/^[0-9a-f]*$/i)
    .default(''),
})

export const socks5InputSchema = z.object({
  protocol: z.literal('socks5').default('socks5'),
  backend: z.enum(proxyBackends).optional(),
  host: domainOrIp,
  port: portNumber,
  username: optionalCredential.default(''),
  password: optionalCredential.default(''),
})

export const hysteria2InputSchema = z.object({
  protocol: z.literal('hysteria2'),
  backend: z.enum(proxyBackends).default('auto'),
  host: domainOrIp,
  port: portNumber,
  password: shortSecret,
  serverPorts: z
    .string()
    .trim()
    .max(128)
    .transform((v, ctx) => {
      const formatted = formatServerPorts(v)
      if (!formatted) {
        ctx.addIssue({ code: 'custom', message: '端口跳跃格式无效' })
        return z.NEVER
      }
      return formatted
    })
    .optional(),
  hopInterval: durationField.optional(),
  obfs: z.literal('salamander').optional(),
  obfsPassword: shortSecret.optional(),
  upMbps: z.number().int().min(1).max(100000).optional(),
  downMbps: z.number().int().min(1).max(100000).optional(),
  tls: tlsSpecSchema.default({}),
})

export const vlessInputSchema = z.object({
  protocol: z.literal('vless'),
  backend: z.enum(proxyBackends).default('auto'),
  host: domainOrIp,
  port: portNumber,
  uuid: z
    .string()
    .trim()
    .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i),
  flow: z
    .string()
    .trim()
    .max(64)
    .regex(/^[a-z0-9-]+$/i)
    .optional(),
  encryption: z.string().trim().max(128).default('none'),
  security: z.enum(['none', 'tls', 'reality']),
  transport: z.enum(vlessTransports).default('tcp'),
  path: safePath.optional(),
  transportHost: safeHost.optional(),
  serviceName: safePath.optional(),
  xhttpMode: z.enum(xhttpModes).optional(),
  tls: tlsSpecSchema.optional(),
  reality: realitySpecSchema.optional(),
})

export const trojanInputSchema = z.object({
  protocol: z.literal('trojan'),
  backend: z.enum(proxyBackends).default('auto'),
  host: domainOrIp,
  port: portNumber,
  password: shortSecret,
  security: z.enum(['tls', 'reality']).default('tls'),
  transport: z.enum(trojanTransports).default('tcp'),
  path: safePath.optional(),
  transportHost: safeHost.optional(),
  serviceName: safePath.optional(),
  tls: tlsSpecSchema.default({}),
  reality: realitySpecSchema.optional(),
})

export const anyTlsInputSchema = z.object({
  protocol: z.literal('anytls'),
  backend: z.enum(proxyBackends).default('auto'),
  host: domainOrIp,
  port: portNumber,
  password: shortSecret,
  idleSessionCheckInterval: durationField.optional(),
  idleSessionTimeout: durationField.optional(),
  minIdleSession: z.number().int().min(0).max(64).optional(),
  tls: tlsSpecSchema.default({}),
})

export const proxyInputSchema = z.discriminatedUnion('protocol', [
  socks5InputSchema,
  hysteria2InputSchema,
  vlessInputSchema,
  trojanInputSchema,
  anyTlsInputSchema,
])

export type Socks5Input = z.infer<typeof socks5InputSchema>
export type Hysteria2Input = z.infer<typeof hysteria2InputSchema>
export type VlessInput = z.infer<typeof vlessInputSchema>
export type TrojanInput = z.infer<typeof trojanInputSchema>
export type AnyTlsInput = z.infer<typeof anyTlsInputSchema>
export type ProxyInput = z.infer<typeof proxyInputSchema>

export type ResolvedSocks5 = Socks5Input & { address: string }
export type ResolvedProxySpec = ProxyInput & { address: string }

export type StoredProxyLine = {
  id: string
  owner: string
  protocol: ProxyProtocol
  backend: ProxyBackend
  spec: ResolvedProxySpec
}

export type LocalSocksConnection = {
  host: string
  port: number
  username: string
  password: string
  address: string
}

export interface EgressLease {
  readonly connection: LocalSocksConnection
  readonly managed: boolean
  readonly backend: 'direct' | 'local' | 'external'
  release(): void
}

const trustedLeases = new WeakSet<EgressLease>()

// 使用模块私有 WeakSet 登记由 EgressRuntime 内部签发的可信受管租约，禁止通过对象结构伪造。
export function registerManagedLease(lease: EgressLease): EgressLease {
  if (lease.managed) trustedLeases.add(lease)
  return lease
}

export function isManagedLease(target: unknown): target is EgressLease {
  return typeof target === 'object' && target !== null && trustedLeases.has(target as EgressLease)
}

export function isEgressLease(target: unknown): target is EgressLease {
  return (
    typeof target === 'object' &&
    target !== null &&
    'connection' in target &&
    'release' in target &&
    typeof (target as EgressLease).release === 'function'
  )
}

export interface EgressRuntime {
  capabilities(): ProxyCapabilities
  assertSupported(spec: ProxySpecLike): void
  pickBackend(spec: ProxySpecLike): 'local' | 'external'
  acquire(line: StoredProxyLine, options?: { signal?: AbortSignal }): Promise<EgressLease>
  withProbe<T>(
    spec: ResolvedProxySpec,
    fn: (lease: EgressLease) => Promise<T>,
    options?: { signal?: AbortSignal },
  ): Promise<T>
  invalidate(lineId: string): Promise<void>
  syncExternal?(lines: StoredProxyLine[]): Promise<void>
  clean(): void
  close(): Promise<void>
}

export type ProxySpecLike = {
  protocol: ProxyProtocol
  backend?: ProxyBackend
  transport?: string
  reality?: unknown
  tls?: { pinSHA256?: string; ech?: string }
}
