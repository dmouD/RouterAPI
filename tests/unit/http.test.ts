import { expect, test } from 'vitest'
import { IncomingMessage } from 'node:http'
import { Socket } from 'node:net'
import { gzipSync, zstdCompressSync, brotliCompressSync, deflateSync } from 'node:zlib'
import { settings, limits } from '../../server/config'
import { readBytes, validateHost, clientIp } from '../../server/http'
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
  expect(settings({}).upstream).toBe('https://api.openai.com/v1')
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
