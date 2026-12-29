import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import { afterAll, expect, test } from 'vitest'
import { settings } from '../../server/config'
import { upstreamOptions, upstreamUrl } from '../../server/upstreams'

const directory = mkdtempSync(join(tmpdir(), 'routerapi-upstreams-'))
afterAll(() => rmSync(directory, { recursive: true, force: true }))

const extra = { id: 'new-api', name: 'New API', url: 'https://new-api.test/gateway/v1' }
function configure(raw?: string, base?: string) {
  return settings({
    ROUTER_DATA_DIR: directory,
    ROUTER_UPSTREAMS: raw,
    ROUTER_UPSTREAM_BASE_URL: base,
  })
}

test('部署模板中注释的上游示例可按环境文件读取，且与部署指南一致', () => {
  const example = readFileSync('deploy/router.env.example', 'utf8')
  const sample = example.match(/^# (ROUTER_UPSTREAMS=.+)$/m)?.[1]
  expect(sample).toBeDefined()
  expect(readFileSync('docs/部署指南.md', 'utf8')).toContain(sample)
  const env = parseEnv(example.replace(/^# (ROUTER_UPSTREAM\w*=)/gm, '$1'))
  expect(configure(env.ROUTER_UPSTREAMS, env.ROUTER_UPSTREAM_BASE_URL).upstreams).toEqual([
    { id: 'new-api', name: 'New API', url: 'https://newapi.example.org/v1' },
  ])
})

test('默认上游兼容旧配置，附加上游保留路径且找不到时禁止回退', () => {
  expect(upstreamOptions(configure())).toEqual([
    { id: 'default', name: '默认上游', url: 'https://api.openai.com/v1' },
  ])
  const config = configure(
    JSON.stringify([{ ...extra, name: '  New API ', url: extra.url + '/' }]),
    'https://primary.test/v1/',
  )
  expect(config.upstreams).toEqual([extra])
  expect(upstreamOptions(config).map((entry) => entry.id)).toEqual(['default', 'new-api'])
  expect(upstreamUrl(config, 'default')).toBe('https://primary.test/v1')
  expect(upstreamUrl(config, extra.id)).toBe(extra.url)
  expect(() => upstreamUrl(config, 'missing')).toThrow('上游未配置')
  expect(config.checkUrl).toBe('https://api.ipify.org/?format=json')
})

test('上游可使用站点根目录、非默认端口和任意服务前缀，不会自行补入 /v1', () => {
  const config = configure(
    JSON.stringify([
      { ...extra, url: 'https://New-API.test:8443/tenant/api/' },
      { id: 'another', name: '另一服务', url: 'https://new-api.test:8443/tenant/other' },
    ]),
    'https://PRIMARY.test:443/',
  )
  expect(upstreamUrl(config, 'default')).toBe('https://primary.test')
  expect(upstreamUrl(config, extra.id)).toBe('https://new-api.test:8443/tenant/api')
  expect(upstreamUrl(config, 'another')).toBe('https://new-api.test:8443/tenant/other')
})

test('附加上游显示名称必须唯一，不能与默认上游重名', () => {
  for (const name of ['默认上游', ' 默认上游 ', 'New API', 'new  api']) {
    const raw = JSON.stringify([extra, { ...extra, id: 'second', name, url: extra.url + '/other' }])
    expect(() => configure(raw)).toThrow('显示名称')
  }
})

test('附加上游拒绝错误格式、保留或重复的标识及多余字段', () => {
  for (const raw of [
    'not-json',
    JSON.stringify(extra),
    JSON.stringify([extra, { ...extra, name: '另一服务' }]),
    JSON.stringify([extra, { ...extra, id: 'NEW-API', name: '另一服务' }]),
    JSON.stringify([{ ...extra, name: ' ' }]),
    JSON.stringify([{ ...extra, token: 'sensitive-placeholder' }]),
    ...['default', 'chatgpt', 'ChatGPT', 'a/b', ''].map((id) => JSON.stringify([{ ...extra, id }])),
  ]) {
    expect(() => configure(raw)).toThrow('ROUTER_UPSTREAMS')
  }
})

test('默认和附加上游都拒绝非 HTTPS、凭据、查询、片段及无效地址，错误不回显配置', () => {
  for (const url of [
    'http://new-api.test/v1',
    'https://user:sensitive-placeholder@new-api.test/v1',
    'https://user@new-api.test',
    'https://@new-api.test',
    extra.url + '?secret=sensitive-placeholder',
    extra.url + '#sensitive-placeholder',
    extra.url + '?',
    extra.url + '#',
    extra.url + '\0private',
    'https://new-api.test\\path',
    'https://new-api.test:99999',
    'https:///new-api.test',
  ]) {
    for (const attempt of [
      () => configure(undefined, url),
      () => configure(JSON.stringify([{ ...extra, url }])),
    ]) {
      expect(attempt).toThrow('HTTPS')
      expect(attempt).not.toThrow('sensitive-placeholder')
    }
  }
})
