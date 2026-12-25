import { lookup } from 'node:dns/promises'
import { request } from 'node:https'
import type { IncomingMessage } from 'node:http'
import { isIP } from 'node:net'
import ipaddr from 'ipaddr.js'
import { SocksProxyAgent } from 'socks-proxy-agent'
import { z } from 'zod'
import { validAddress } from '../src/lib/line.ts'
import { limits, modelField, Problem, requireThat, type Config } from './config.ts'
import { readBytes } from './http.ts'

const credential = z.string().refine((v) => Buffer.byteLength(v) <= 255 && !v.includes('\0'))
export const lineInput = z.object({
  host: z.string().trim().max(253),
  port: z.number().int().min(1).max(65535),
  username: credential.default(''),
  password: credential.default(''),
})
export type Connection = z.infer<typeof lineInput> & { address: string }

export function isAllowedProxy(
  config: Pick<Config, 'trustedProxies'>,
  address: string,
  port: number,
) {
  return (
    config.trustedProxies.includes(address + ':' + port) ||
    ipaddr.process(address).range() === 'unicast'
  )
}

function allowed(config: Config, address: string, port: number) {
  return isAllowedProxy(config, address, port)
}

export async function resolveProxy(config: Config, raw: unknown): Promise<Connection> {
  const line = lineInput.parse(raw)
  requireThat(
    validAddress(line.host, String(line.port)) && Boolean(line.username) === Boolean(line.password),
    400,
    '请核对主机、端口，代理用户名和密码应同时提供或同时留空',
  )
  const answers = await lookup(line.host, { family: 4, all: true }).catch(() => [])
  requireThat(answers.length, 422, '无法解析代理主机的 IPv4 地址')
  requireThat(
    answers.every(({ address }) => allowed(config, address, line.port)),
    403,
    '仅支持公网 IPv4 或由管理员明确许可的代理地址和端口',
  )
  return { ...line, address: answers[0].address }
}

export async function through(
  config: Config,
  line: Connection,
  target: string,
  options: {
    token?: string
    body?: Buffer
    signal?: AbortSignal
    timeout?: number
  } = {},
): Promise<IncomingMessage> {
  const headers: Record<string, string> = { Accept: 'application/json, text/event-stream' }
  if (options.token) headers.Authorization = 'Bearer ' + options.token
  if (options.body) headers['Content-Type'] = 'application/json'
  return proxyRequest(config, line, target, { ...options, headers })
}

// 网关和本机套餐共用代理握手与 TLS 校验，各自构造上游地址和请求头。
export async function proxyRequest(
  config: Config,
  line: Connection,
  target: string,
  options: {
    headers: Record<string, string>
    body?: Buffer
    signal?: AbortSignal
    timeout?: number
  },
): Promise<IncomingMessage> {
  requireThat(allowed(config, line.address, line.port), 403, '代理地址未获许可')
  const auth = line.username
    ? encodeURIComponent(line.username) + ':' + encodeURIComponent(line.password) + '@'
    : ''
  const timeout = options.timeout ?? config.timeout
  const agent = new SocksProxyAgent(`socks5h://${auth}${line.address}:${line.port}`, { timeout })
  const deadline = AbortSignal.timeout(timeout)
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline
  const headers: Record<string, string> = { ...options.headers, 'Accept-Encoding': 'identity' }
  if (options.body) headers['Content-Length'] = String(options.body.byteLength)
  return new Promise((resolve, reject) => {
    const req = request(
      target,
      {
        method: options.body ? 'POST' : 'GET',
        agent,
        headers,
        signal,
        ca: config.ca,
        rejectUnauthorized: true,
      },
      resolve,
    )
    req.once('error', () =>
      reject(
        new Problem(
          options.signal?.aborted ? 499 : deadline.aborted ? 504 : 502,
          options.signal?.aborted
            ? '客户端已断开'
            : deadline.aborted
              ? '上游响应超时'
              : '代理连接或上游 TLS 校验失败，请核对线路和认证信息',
        ),
      ),
    )
    req.end(options.body)
  })
}

export async function readUpstream(res: IncomingMessage) {
  const status = res.statusCode ?? 502
  if (status < 200 || status >= 300) {
    res.destroy()
    const message = (
      {
        401: '上游凭据无效或已撤销',
        403: '当前上游账号没有此权限',
        429: '上游额度不足或请求过于频繁',
        400: '上游拒绝了请求参数，请核对所选模型及输入',
        404: '未找到上游模型或接口',
      } as Record<number, string>
    )[status]
    throw new Problem(status >= 400 ? status : 502, message ?? '上游服务暂时不可用')
  }
  try {
    const bytes = await readBytes(res, limits.server)
    return { bytes, data: JSON.parse(bytes.toString('utf8')) as unknown }
  } catch {
    res.destroy()
    throw new Problem(502, '上游响应不是有效的 JSON 或连接中断')
  }
}

export async function checkExit(config: Config, line: Connection, signal?: AbortSignal) {
  const start = Date.now()
  const res = await through(config, line, config.checkUrl, { timeout: 15000, signal })
  const { data } = await readUpstream(res)
  const region = z
    .string()
    .trim()
    .regex(/^[A-Za-z]{2}$/)
    .catch('')
  const result = z.object({ ip: z.string(), country_code: region, country: region }).safeParse(data)
  requireThat(result.success && isIP(result.data.ip), 502, '出口检测服务没有返回有效 IP')
  return {
    exitIp: result.data.ip,
    country: (result.data.country_code || result.data.country).toUpperCase(),
    latency: Date.now() - start,
    checkedAt: Date.now(),
  }
}

export async function queryModels(config: Config, line: Connection, token: string) {
  const res = await through(config, line, config.upstream + '/models', { token, timeout: 30000 })
  const { data } = await readUpstream(res)
  const parsed = z.object({ data: z.array(z.object({ id: z.string() })) }).safeParse(data)
  requireThat(parsed.success, 502, '上游返回的模型目录格式错误')
  const models = [
    ...new Set(parsed.data.data.map((m) => m.id).filter((m) => modelField.safeParse(m).success)),
  ]
  requireThat(models.length, 422, '此凭据没有可见的上游模型')
  return models
}
