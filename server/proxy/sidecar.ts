import { timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { z } from 'zod'
import { Problem, requireThat } from '../config.ts'
import { LocalCoreProvider } from './local-core.ts'
import { proxyInputSchema, type CoreEngine, type ResolvedProxySpec } from './types.ts'

const maxBodyBytes = 32 * 1024
const probeBody = z.object({
  id: z.string().regex(/^[a-f0-9]{32}$/),
  spec: proxyInputSchema.and(z.object({ address: z.ipv4() })),
})
const lineBody = z.object({
  spec: proxyInputSchema.and(z.object({ address: z.ipv4() })),
})

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(JSON.stringify(body))
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.byteLength
    if (total > maxBodyBytes) throw new Problem(413, '请求体过大')
    chunks.push(buf)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } catch {
    throw new Problem(400, '请求体不是有效 JSON')
  }
}

export type SidecarServerOptions = {
  host: string
  port: number
  token: string
  engine: CoreEngine
  bin: string
  allowInsecure?: boolean
  idleMs?: number
  probeTtlMs?: number
}

// 独立的 RouterAPI 代理 Sidecar 服务：供模式 3（Docker Compose 或独立 systemd 服务）调用。
export function createSidecarServer(options: SidecarServerOptions) {
  requireThat(options.token.length >= 16, 500, 'Sidecar token 长度至少 16 位')
  const expected = Buffer.from('Bearer ' + options.token, 'utf8')
  const provider = new LocalCoreProvider({
    type: options.engine,
    bin: options.bin,
    idleMs: options.idleMs ?? 600000,
    allowInsecure: Boolean(options.allowInsecure),
  })
  const probeTimers = new Map<string, NodeJS.Timeout>()
  const probeTtlMs = options.probeTtlMs ?? 60000

  const clearProbeTimer = (probeId: string) => {
    const timer = probeTimers.get(probeId)
    if (timer) {
      clearTimeout(timer)
      probeTimers.delete(probeId)
    }
  }

  const server = createServer(async (req, res) => {
    try {
      const path = (req.url ?? '/').split('?')[0]
      if (req.method === 'GET' && path === '/healthz') {
        return sendJson(res, 200, { ok: true, engine: options.engine })
      }
      const header = req.headers.authorization ?? ''
      const actual = Buffer.from(header, 'utf8')
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
        return sendJson(res, 401, { error: 'unauthorized' })
      }

      if (req.method === 'POST' && path === '/v1/lines/probe') {
        const parsed = probeBody.parse(await readJsonBody(req))
        const spec = parsed.spec as ResolvedProxySpec
        requireThat(spec.protocol !== 'socks5', 400, 'Sidecar 不托管 SOCKS5 线路')
        const lease = await provider.acquire(parsed.id, spec)
        lease.release()
        clearProbeTimer(parsed.id)
        const timer = setTimeout(() => {
          probeTimers.delete(parsed.id)
          void provider.invalidate(parsed.id)
        }, probeTtlMs)
        timer.unref()
        probeTimers.set(parsed.id, timer)
        return sendJson(res, 200, lease.connection)
      }

      const match = /^\/v1\/lines\/([a-f0-9]{32})$/.exec(path)
      if (!match) return sendJson(res, 404, { error: 'not_found' })
      const lineId = match[1]

      if (req.method === 'PUT') {
        const parsed = lineBody.parse(await readJsonBody(req))
        const spec = parsed.spec as ResolvedProxySpec
        requireThat(spec.protocol !== 'socks5', 400, 'Sidecar 不托管 SOCKS5 线路')
        clearProbeTimer(lineId)
        const lease = await provider.acquire(lineId, spec)
        lease.release()
        return sendJson(res, 200, lease.connection)
      }

      if (req.method === 'DELETE') {
        clearProbeTimer(lineId)
        await provider.invalidate(lineId)
        res.writeHead(204).end()
        return
      }

      return sendJson(res, 405, { error: 'method_not_allowed' })
    } catch (error) {
      const status =
        error instanceof Problem ? error.status : error instanceof z.ZodError ? 400 : 500
      return sendJson(res, status, { error: status === 500 ? 'internal_error' : 'bad_request' })
    }
  })

  const sweeper = setInterval(() => provider.clean(), 30000)
  sweeper.unref()

  return {
    server,
    async listen() {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(options.port, options.host, () => resolve())
      })
      const addr = server.address()
      return typeof addr === 'object' && addr ? addr.port : options.port
    },
    async close() {
      clearInterval(sweeper)
      for (const timer of probeTimers.values()) clearTimeout(timer)
      probeTimers.clear()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await provider.close()
    },
  }
}

// 直接通过 `node --experimental-strip-types server/proxy/sidecar.ts` 启动时作为独立进程运行。
if (process.argv[1]?.endsWith('sidecar.ts')) {
  const host = (process.env.SIDECAR_HOST || '127.0.0.1').trim()
  const port = Number(process.env.SIDECAR_PORT || 10900)
  const token = (process.env.SIDECAR_TOKEN || '').trim()
  const engineRaw = (process.env.SIDECAR_ENGINE || 'sing-box').trim().toLowerCase()
  const engine: CoreEngine = engineRaw === 'mihomo' ? 'mihomo' : 'sing-box'
  const bin = (process.env.SIDECAR_BIN || engine).trim()
  const sidecar = createSidecarServer({
    host,
    port,
    token,
    engine,
    bin,
    allowInsecure: process.env.SIDECAR_ALLOW_INSECURE === '1',
    idleMs: Number(process.env.SIDECAR_IDLE_MS || 600000),
    probeTtlMs: Number(process.env.SIDECAR_PROBE_TTL_MS || 60000),
  })
  const boundPort = await sidecar.listen()
  console.log(`RouterAPI proxy sidecar (${engine}) http://${host}:${boundPort}`)
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => void sidecar.close().then(() => process.exit(0)))
  }
}
