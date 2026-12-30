import { isIP } from 'node:net'
import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  createGunzip,
  createInflate,
  createBrotliDecompress,
  createZstdDecompress,
} from 'node:zlib'
import { Problem, requireThat, limits, type Config } from './config.ts'

export function json(res: ServerResponse, data: unknown, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(data))
}

export async function readBytes(message: IncomingMessage, limit: number) {
  const length = Number(message.headers['content-length'])
  requireThat(!(length > limit), 413, '请求或响应超过大小限制')
  const encoding = message.headers['content-encoding']?.toLowerCase() || 'identity'
  const decode =
    encoding === 'gzip'
      ? createGunzip()
      : encoding === 'br'
        ? createBrotliDecompress()
        : encoding === 'deflate'
          ? createInflate()
          : encoding === 'zstd'
            ? createZstdDecompress()
            : null
  requireThat(decode || encoding === 'identity', 415, '不支持该压缩方式')
  let aborted = message.aborted || (message.destroyed && !message.complete)
  if (aborted) throw new Problem(499, '客户端已断开')
  let rawSize = 0
  const count = (chunk: Buffer) => {
    rawSize += chunk.length
    if (decode && rawSize > limit) {
      message.unpipe(decode)
      decode.destroy(new Problem(413, '压缩数据超过大小限制'))
    }
  }
  if (decode) message.on('data', count)
  const source = decode ? message.pipe(decode) : message
  const chunks: Buffer[] = []
  let size = 0
  const onAbort = () => {
    if (message.complete) return
    aborted = true
    decode?.destroy(new Problem(499, '客户端已断开'))
  }
  message.once('aborted', onAbort)
  message.once('close', onAbort)
  try {
    for await (const item of source.iterator({ destroyOnReturn: false })) {
      const chunk = item as Buffer
      size += chunk.length
      requireThat(size <= limit, 413, '请求或响应超过大小限制')
      chunks.push(chunk)
    }
    if (aborted || message.aborted || !message.complete) throw new Problem(499, '客户端已断开')
    return Buffer.concat(chunks)
  } catch (e) {
    if (e instanceof Problem) throw e
    if (aborted || message.aborted || (message.destroyed && !message.complete))
      throw new Problem(499, '客户端已断开')
    throw e
  } finally {
    message.off('aborted', onAbort)
    message.off('close', onAbort)
    message.off('data', count)
    if (decode) {
      message.unpipe(decode)
      decode.destroy()
    }
    if (!message.complete) message.resume()
  }
}

export async function readJson(req: IncomingMessage, limit = limits.control): Promise<unknown> {
  requireThat(
    req.headers['content-type']?.split(';')[0].trim().toLowerCase() === 'application/json',
    415,
    '请使用 application/json',
  )
  try {
    const bytes = await readBytes(req, limit)
    return JSON.parse(bytes.toString('utf8')) as unknown
  } catch (e) {
    if (e instanceof Problem) throw e
    throw new Problem(400, '请提交合法的 JSON 数据')
  }
}

export function clientIp(config: Config, req: IncomingMessage) {
  const direct = req.socket.remoteAddress ?? ''
  const forwarded = req.headers['x-real-ip']
  if (
    config.trustRealIp &&
    config.origin &&
    req.headers.host === new URL(config.origin).host &&
    ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(direct) &&
    typeof forwarded === 'string' &&
    isIP(forwarded)
  )
    return forwarded
  return direct
}

// validateHost 已验证 Host 和直连 IP。未配置公网源且无反代头时属于纯本机直连。
export function personalAccess(config: Config, req: IncomingMessage) {
  return (
    !config.origin &&
    !['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-real-ip', 'x-forwarded-proto'].some(
      (h) => h in req.headers,
    )
  )
}

// 显式开启 ROUTER_ALLOW_REMOTE_PLAN=1 后允许远程/反代访问 ChatGPT 个人套餐。
export function planAccess(config: Config, req: IncomingMessage) {
  return personalAccess(config, req) || config.allowRemotePlan
}

export function secureCookie(config: Config, external: boolean) {
  return external && !!config.origin?.startsWith('https://')
}

export function requestOrigin(config: Config, req: IncomingMessage, external: boolean) {
  return external && config.origin ? config.origin : 'http://' + req.headers.host
}

export function validateHost(config: Config, req: IncomingMessage, control: boolean) {
  const host = req.headers.host
  const local =
    host &&
    /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/.test(host) &&
    ['::1', '127.0.0.1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')
  const external = config.origin && host === new URL(config.origin).host
  requireThat(local || external, 403, '请通过本机或配置的工作空间域名访问')
  const origin = external ? config.origin : 'http://' + host
  if (req.headers.origin) requireThat(req.headers.origin === origin, 403, '来源不匹配')
  if (control && req.method !== 'GET') {
    requireThat(
      req.headers['x-routerapi'] === '1' && req.headers['sec-fetch-site'] !== 'cross-site',
      403,
      '请求来源校验失败',
    )
  }
  return Boolean(external)
}

export class Limiter {
  buckets = new Map<string, { count: number; until: number }>()
  allow(key: string, limit: number, window = 60000) {
    const now = Date.now()
    let item = this.buckets.get(key)
    if (!item || item.until <= now) {
      if (this.buckets.size >= 10000) this.clean()
      requireThat(this.buckets.size < 10000, 429, '请求过于频繁，请稍后再试')
      item = { count: 0, until: now + window }
      this.buckets.set(key, item)
    }
    requireThat(++item.count <= limit, 429, '请求过于频繁，请稍后再试')
  }
  clean() {
    for (const [key, item] of this.buckets) if (item.until <= Date.now()) this.buckets.delete(key)
  }
}
