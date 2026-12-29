import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { expect, test } from 'vitest'
import tutorial from '../../src/assets/tutorial.json'
import { planClientPath, planSwitchConfig } from '../../src/lib/examples'

const read = (file: string) => readFileSync(file, 'utf8')
const architecture = read('docs/仓库架构.md')
const maintenance = read('docs/维护指南.md')

test('CC Switch 教程中的配置、时间点和链接与套餐指南及录制章节同步', () => {
  const guide = read('docs/development.md')
  const path = planClientPath('CC Switch')
  const chapter = tutorial.chapters.find((item) => item.path === path)
  expect(chapter?.route).toBe('plan')
  if (!chapter) throw Error('缺少 CC Switch 视频章节')
  const timestamp = new Date(chapter.time * 1000).toISOString().slice(14, 19)
  expect(read('README.md')).toContain(timestamp)
  expect(guide).toContain(timestamp + ' 演示[套餐号池接入 CC Switch]')
  expect(guide).toContain(path)
  expect(guide).toContain('/tutorial?chapter=cc-switch')
  expect(guide.replaceAll('\r\n', '\n')).toContain(
    planSwitchConfig('http://127.0.0.1:5173/v1', '', ''),
  )
})

test('架构文档列出本地管理和网关接口，区分外部 OAuth 地址', () => {
  // 只检查本地分发入口，排除供应商地址和临时回环监听器。
  const handlers = [
    'app',
    'admin',
    'auth',
    'benchmark',
    'channels',
    'resources',
    'gateway',
    'chatgpt/router',
    'chatgpt/pool',
  ]
  const paths = new Set<string>()
  for (const name of handlers) {
    const source = read('server/' + name + '.ts')
    for (const [, path] of source.matchAll(/['"](\/(?:api|v1)\/[a-z0-9/-]*[a-z0-9])['"]/g)) {
      paths.add(path)
    }
  }
  const rows = architecture.matchAll(/^\|\s*(?:GET|POST)\s*\|\s*`(\/[^`]+)`/gm)
  expect(Array.from(rows, (row) => row[1]).sort()).toEqual([...paths].sort())
})

test('页面、数据表和服务配置可从维护文档查到', () => {
  for (const [, path] of read('src/main.tsx').matchAll(/<Route path="([^"]+)"/g)) {
    expect(architecture).toContain('`' + path + '`')
  }
  for (const [, table] of read('server/store.ts').matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)) {
    expect(architecture).toContain('`' + table + '`')
  }
  const settings = read('server/config.ts') + read('server/start.ts')
  for (const [, name] of settings.matchAll(/env\.(ROUTER_\w+|PORT)\b/g)) {
    expect(maintenance).toContain('`' + name + '`')
  }
})

test('项目说明和指南中的本地文件与章节链接可访问，且不依赖本机截图', () => {
  for (const file of [
    'README.md',
    'AGENTS.md',
    'docs/development.md',
    'docs/部署指南.md',
    'docs/仓库架构.md',
    'docs/维护指南.md',
  ]) {
    const doc = read(file)
    for (const [, link] of doc.matchAll(/\]\(([^)]+)\)/g)) {
      if (/^https?:/.test(link)) continue
      const [path, heading] = link.split('#')
      const target = path ? resolve(dirname(file), path) : resolve(file)
      expect(target, link).not.toMatch(
        /\/(?:test-results|playwright-report|screenshots)\/|\/docs\/.*\.(?:png|jpe?g|webp|gif)$/i,
      )
      expect(existsSync(target), link).toBe(true)
      if (heading) {
        const titles = Array.from(read(target).matchAll(/^#+ (.+)$/gm), (m) =>
          m[1].toLowerCase().replace(/ /g, '-'),
        )
        expect(titles, link).toContain(heading)
      }
    }
  }
})

test('部署模板使用同一入口、端口和持久目录', () => {
  const service = read('deploy/routerapi.service')
  const proxy = read('deploy/nginx.conf')
  const env = Object.fromEntries(
    read('deploy/router.env.example')
      .split(/\r?\n/)
      .filter((line) => /^[A-Z_]+=/.test(line))
      .map((line) => line.split('=')),
  )
  const { host, origin } = new URL(env.ROUTER_PUBLIC_ORIGIN)
  expect(env.ROUTER_PUBLIC_ORIGIN).toBe(origin)
  expect(proxy).toContain('server_name ' + host + ';')
  expect(proxy).toContain('proxy_set_header Host ' + host + ';')
  expect(proxy).toContain('proxy_pass http://127.0.0.1:' + env.PORT + ';')
  expect(proxy).toContain('proxy_buffering off;')
  expect(service).toContain('ExecStart=/usr/bin/' + JSON.parse(read('package.json')).scripts.start)
  const directory = service.match(/^StateDirectory=(.+)$/m)?.[1]
  expect(env.ROUTER_DATA_DIR).toBe('/var/lib/' + directory)
})
