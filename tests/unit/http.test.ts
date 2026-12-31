import { expect, test } from 'vitest'
import { IncomingMessage } from 'node:http'
import { Socket } from 'node:net'
import { gzipSync, zstdCompressSync, brotliCompressSync, deflateSync } from 'node:zlib'
import { settings, limits } from '../../server/config'
import {
  readBytes,
  readJson,
  validateHost,
  clientIp,
  personalAccess,
  planAccess,
  secureCookie,
} from '../../server/http'
import { limitsFrom } from '../../server/rates'

function input(bytes: Buffer, encoding: string) {
  const request = new IncomingMessage(new Socket())
  request.headers = { 'content-encoding': encoding }
  request.push(bytes)
  request.push(null)
  request.complete = true
  return request
}

test('按字节同时限制压缩体、展开后的请求和不含长度的请求', async () => {
  const bytes = Buffer.alloc(512, 65)
  for (const [encoding, compress] of [
    ['gzip', gzipSync],
    ['zstd', zstdCompressSync],
    ['deflate', deflateSync],
    ['br', brotliCompressSync],
  ] as const) {
    const data = compress(bytes)
    expect(await readBytes(input(data, encoding), 512)).toEqual(bytes)
    await expect(readBytes(input(data, encoding), 511)).rejects.toMatchObject({ status: 413 })
  }
  await expect(readBytes(input(gzipSync(Buffer.from('x')), 'gzip'), 10)).rejects.toMatchObject({
    status: 413,
  })
  await expect(readBytes(input(bytes, 'identity'), 511)).rejects.toMatchObject({ status: 413 })
  await expect(readBytes(input(bytes, 'unknown'), 1000)).rejects.toMatchObject({ status: 415 })
  const oversized = input(Buffer.alloc(0), 'identity')
  oversized.headers['content-length'] = String(limits.body + 1)
  await expect(readBytes(oversized, limits.body)).rejects.toMatchObject({ status: 413 })
})

test('客户端上传请求体中途断开归类为 499，完整传输的非法 JSON 或损坏压缩仍返回 400', async () => {
  for (const [encoding, partial] of [
    ['identity', Buffer.from('{"model":"gpt')],
    ['gzip', gzipSync(Buffer.from('{"model":"gpt-6.3-astra"}')).subarray(0, 8)],
    ['zstd', zstdCompressSync(Buffer.from('{"model":"gpt-6.3-astra"}')).subarray(0, 8)],
  ] as const) {
    const req = new IncomingMessage(new Socket())
    req.headers = { 'content-type': 'application/json', 'content-encoding': encoding }
    req.complete = false
    const pending = readJson(req, 4096)
    req.push(partial)
    queueMicrotask(() => {
      req.aborted = true
      req.emit('aborted')
      req.destroy()
    })
    await expect(pending).rejects.toMatchObject({ status: 499 })
  }

  const alreadyAborted = new IncomingMessage(new Socket())
  alreadyAborted.headers = { 'content-type': 'application/json' }
  alreadyAborted.complete = false
  alreadyAborted.aborted = true
  await expect(readJson(alreadyAborted, 4096)).rejects.toMatchObject({ status: 499 })

  const badJson = input(Buffer.from('{"broken"'), 'identity')
  badJson.headers['content-type'] = 'application/json'
  await expect(readJson(badJson, 4096)).rejects.toMatchObject({ status: 400 })

  const badGzip = input(Buffer.from('not-gzip-data'), 'gzip')
  badGzip.headers['content-type'] = 'application/json'
  await expect(readJson(badGzip, 4096)).rejects.toMatchObject({ status: 400 })
})

test('只允许 HTTPS 上游和站点外的数据目录', () => {
  for (const raw of [
    'http://site.example',
    'https://name@site.example',
    'https://site.example/v1?path=1',
  ]) {
    expect(() => settings({ ROUTER_UPSTREAM_BASE_URL: raw })).toThrow()
  }
  for (const path of ['src/deploy', 'dist', 'node_modules/dir']) {
    expect(() => settings({ ROUTER_DATA_DIR: path })).toThrow()
  }
  expect(() => settings({ ROUTER_PUBLIC_ORIGIN: 'http://workspace.test' })).toThrow()
  expect(() => settings({ HOST: 'not-an-ip' })).toThrow()
  expect(settings({}).host).toBe('127.0.0.1')
  expect(settings({ HOST: '0.0.0.0' }).host).toBe('0.0.0.0')
  expect(settings({ HOST: '::1' }).host).toBe('::1')
  const insecure = settings({
    ROUTER_PUBLIC_ORIGIN: 'http://198.51.100.10:5173',
    ROUTER_ALLOW_INSECURE_HTTP: '1',
    ROUTER_ALLOW_REMOTE_PLAN: '1',
  })
  expect(insecure.origin).toBe('http://198.51.100.10:5173')
  expect(insecure.allowInsecureHttp).toBe(true)
  expect(insecure.allowRemotePlan).toBe(true)
  expect(() =>
    settings({
      ROUTER_PUBLIC_ORIGIN: 'http://198.51.100.10:5173/path',
      ROUTER_ALLOW_INSECURE_HTTP: '1',
    }),
  ).toThrow()
  expect(settings({}).upstream).toBe('https://api.openai.com/v1')
})

test('按协议区分安全 Cookie，仅在显式开启远程套餐时放开公网/反代访问', () => {
  const httpsConfig = settings({ ROUTER_PUBLIC_ORIGIN: 'https://site.example' })
  const httpConfig = settings({
    ROUTER_PUBLIC_ORIGIN: 'http://198.51.100.10:5173',
    ROUTER_ALLOW_INSECURE_HTTP: '1',
  })
  const remoteConfig = settings({
    ROUTER_PUBLIC_ORIGIN: 'https://site.example',
    ROUTER_ALLOW_REMOTE_PLAN: '1',
  })
  const req = input(Buffer.alloc(0), 'identity')
  req.headers = { 'x-forwarded-for': '203.0.113.8' }
  expect(secureCookie(httpsConfig, true)).toBe(true)
  expect(secureCookie(httpsConfig, false)).toBe(false)
  expect(secureCookie(httpConfig, true)).toBe(false)
  expect(personalAccess(httpsConfig, req)).toBe(false)
  expect(planAccess(httpsConfig, req)).toBe(false)
  expect(personalAccess(remoteConfig, req)).toBe(false)
  expect(planAccess(remoteConfig, req)).toBe(true)
})

test('仅为显式配置且来自回环反代的站点使用 X-Real-IP', () => {
  const request = input(Buffer.alloc(0), 'identity')
  const config = settings({ ROUTER_PUBLIC_ORIGIN: 'https://site.example' })
  Object.defineProperty(request.socket, 'remoteAddress', { value: '127.0.0.1' })
  request.method = 'POST'
  request.headers = {
    host: 'site.example',
    origin: 'https://site.example',
    'x-routerapi': '1',
    'x-real-ip': '203.0.113.4',
  }
  expect(validateHost(config, request, true)).toBe(true)
  expect(clientIp(config, request)).toBe('127.0.0.1')
  config.trustRealIp = true
  expect(clientIp(config, request)).toBe('203.0.113.4')
  request.headers.host = 'untrusted.example'
  expect(() => validateHost(config, request, true)).toThrow()
  request.headers.host = 'localhost:5173'
  expect(clientIp(config, request)).toBe('127.0.0.1')
  expect(() => validateHost(config, request, true)).toThrow()
  const localConfig = settings({})
  request.headers = {
    host: '127.0.0.1:5173',
    origin: 'null',
    'x-routerapi': '1',
    'sec-fetch-site': 'same-origin',
  }
  expect(() => validateHost(localConfig, request, true)).toThrow('来源不匹配')
  request.headers.origin = 'http://127.0.0.1:5173'
  expect(validateHost(localConfig, request, true)).toBe(false)
})

test('上游限额只读取白名单数值与有效时间字段', () => {
  expect(limitsFrom({}, 'm')).toBeUndefined()
  const result = limitsFrom(
    {
      'x-ratelimit-remaining-tokens': '0',
      'x-ratelimit-reset-tokens': '1m0.58s',
      'x-ratelimit-limit-tokens': 'not-a-number',
      'x-ratelimit-reset-requests': 'unexpected',
    },
    'm',
  )
  expect(result).toMatchObject({
    model: 'm',
    tokensLeft: 0,
    tokens: null,
    tokensReset: '1m0.58s',
    requestsReset: '',
  })
})
