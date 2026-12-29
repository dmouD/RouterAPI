import { expect, test } from 'vitest'
import { managedUrl } from '../../server/upstreams'
import { modelDirectory } from '../../server/model-directory'
import { parseUpstreamModels } from '../../server/transport'
import { adminPresetName, adminPresets, canOpenAdminPage } from '../../src/lib/admin-permissions'
import {
  providerPresets,
  type AdminModelsData,
  type AdminUpstream,
  type ModelRule,
} from '../../src/lib/admin-catalog'
import {
  catalogRows,
  modelDraftIssue,
  connectionMessage,
  upstreamDraftIssue,
} from '../../src/lib/catalog-form'

const upstream: AdminUpstream = {
  id: 'main',
  name: '开发 Test',
  host: 'api.example.org',
  url: 'https://api.example.org/v1',
  protocol: 'responses',
  channels: 1,
  models: 0,
  version: 1,
  origin: 'managed',
  enabled: true,
}
const alias: ModelRule = {
  id: 'a',
  upstreamId: upstream.id,
  name: 'writer',
  target: 'real',
  enabled: true,
  version: 1,
}
const original = { ...alias, id: 'b', name: 'real' }
const catalog: AdminModelsData = {
  sources: [
    { ...upstream, ownModels: ['real', 'original'] },
    { ...upstream, id: 'another', ownModels: ['real'], enabled: false },
  ],
  rules: [alias],
}

test('配置管理员预设只包含两个独立权限，不将新增页面授予旧角色', () => {
  expect(adminPresetName(['models', 'upstreams'])).toBe('配置管理员')
  const user = { role: 'admin' as const, permissions: adminPresets.配置管理员, expires: null }
  expect(canOpenAdminPage(user, '/admin/upstreams/')).toBe(true)
  expect(canOpenAdminPage(user, '/admin/models')).toBe(true)
  expect(canOpenAdminPage(user, '/admin/users')).toBe(false)
  expect(canOpenAdminPage({ ...user, permissions: ['models'] }, '/admin/upstreams')).toBe(false)
  expect(canOpenAdminPage({ ...user, permissions: ['upstreams'] }, '/admin/models')).toBe(false)
  expect(canOpenAdminPage({ ...user, permissions: adminPresets.运营管理员 }, '/admin/models')).toBe(
    false,
  )
})

test('预设基址无需额外接口路径，部署者自选的服务保持空地址', () => {
  expect(providerPresets.filter((item) => !item.url).map((item) => item.name)).toEqual([
    '自定义',
    'New API',
  ])
  for (const preset of providerPresets) {
    if (!preset.url) continue
    expect(managedUrl(preset.url)).toBe(preset.url)
    expect(upstreamDraftIssue(preset.name, preset.url, [])).toBe('')
  }
  expect(managedUrl('https://Gateway.example.org:443/v1///')).toBe('https://gateway.example.org/v1')
  expect(managedUrl('https://gateway.example.org:8443/team/a')).toBe(
    'https://gateway.example.org:8443/team/a',
  )
  expect(upstreamDraftIssue('  开发   test  ', upstream.url!, [upstream])).toContain('已使用')
  expect(upstreamDraftIssue(upstream.name, upstream.url!, [upstream], upstream.id)).toBe('')
  expect(upstreamDraftIssue('', upstream.url!, [])).toContain('名称')
})

test('前后端均拦截非基址，服务端另行排除本地地址、非公网 IP 与无效域名', () => {
  for (const url of [
    'invalid',
    'http://gateway.test',
    'https://@gateway.test',
    'https://user@gateway.test',
    'https://gateway.test?a=b',
    'https://gateway.test#section',
    'https://gateway.test/v1/responses',
    'https://gateway.test/v1/models///',
    'https://gateway.test/chat/completions/',
  ]) {
    expect(upstreamDraftIssue('测试', url, [])).not.toBe('')
    expect(() => managedUrl(url)).toThrow()
  }
  for (const host of [
    '10.0.0.1',
    '127.0.0.1',
    '169.254.1.2',
    '[::1]',
    '[::ffff:192.168.0.1]',
    '[fc00::1]',
    'localhost',
    'printer.local',
    'team.internal.',
    'intranet',
    'server.home.arpa',
    'invalid..test',
    '-bad.example.org',
    'valid.test:0',
  ]) {
    expect(() => managedUrl('https://' + host)).toThrow('公开服务地址')
  }
})

test('目录检查按合法 ID 去重，区分空目录、格式不兼容、需授权和其他状态', () => {
  expect(
    parseUpstreamModels({
      data: [{ id: 'a' }, { id: 'a' }, { id: 'bad id' }, { id: 'org/v2:beta' }],
    }),
  ).toEqual(['a', 'org/v2:beta'])
  expect(parseUpstreamModels({ data: [] })).toEqual([])
  expect(parseUpstreamModels({ data: [{ name: 'a' }] })).toBeNull()
  const message = (status: number, count: number | null = null) =>
    connectionMessage({ status, count, duration: 5 })
  expect(message(200, 0)).toContain('0 个模型')
  expect(message(200)).toContain('格式不兼容')
  for (const status of [401, 403]) expect(message(status)).toContain('尚未验证')
  for (const status of [302, 404, 500]) expect(message(status)).toContain('未成功')
})

test('别名依赖真实目录，停用原名级联隐藏别名且不改变账号原始模型数组', () => {
  const raw = ['real', 'original']
  expect(modelDirectory([]).visible(raw)).toBe(raw)
  expect(modelDirectory([original]).visible(raw)).toBe(raw)
  const directory = modelDirectory([alias])
  expect(directory.native('writer')).toBe(false)
  expect(directory.target('writer')).toBe('real')
  expect(directory.visible(raw)).toEqual(['real', 'original', 'writer'])
  expect(directory.visible(['original'])).toEqual(['original'])
  expect(directory.visible([...raw, 'writer'])).toEqual(['real', 'original', 'writer'])
  const disabled = modelDirectory([alias, { ...original, enabled: false }])
  expect(disabled.target('writer')).toBeUndefined()
  expect(disabled.target('real')).toBeUndefined()
  expect(disabled.visible(raw)).toEqual(['original'])
  expect(modelDirectory([{ ...alias, enabled: false }]).visible(raw)).toEqual(raw)
  expect(raw).toEqual(['real', 'original'])
})

test('模型行合并已配置规则和本人的原始目录，区分上游、原名和别名的停用原因', () => {
  const data = {
    ...catalog,
    rules: [
      alias,
      { ...original, enabled: false },
      { ...alias, id: 'c', name: 'unseen', target: 'absent', enabled: false },
    ],
  }
  const rows = catalogRows(data)
  expect(rows.map((row) => [row.source.id, row.name, row.reason, row.observed])).toEqual([
    ['main', 'writer', '原名已停用', true],
    ['main', 'real', '已停用', true],
    ['main', 'unseen', '已停用', false],
    ['main', 'original', '', true],
    ['another', 'real', '上游已停用', true],
  ])
})

test('映射校验拒绝重复、原名冲突、别名链和无效 ID，允许跨上游同名与编辑已有目标', () => {
  const issue = (name: string, target: string) => modelDraftIssue(catalog, 'main', name, target)
  expect(issue('writer', 'real')).toContain('已存在')
  expect(issue('original', 'real')).toContain('同名')
  expect(issue('next', 'writer')).toContain('原始模型')
  expect(issue('bad id', 'real')).toContain('模型 ID')
  expect(issue('next', '')).toContain('填写上游模型')
  expect(modelDraftIssue(catalog, 'missing', 'writer', 'original')).toContain('上游')
  expect(modelDraftIssue(catalog, 'another', 'writer', 'real')).toBe('')
  expect(modelDraftIssue(catalog, 'main', 'writer', 'original', 'a')).toBe('')
  expect(issue('real', 'real')).toBe('')
})
