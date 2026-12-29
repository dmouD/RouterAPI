import { isIP } from 'node:net'
import ipaddr from 'ipaddr.js'
import { validAddress } from '../src/lib/line.ts'
import {
  hasUpstreamRoute,
  upstreamNameKey,
  type UpstreamProtocol,
} from '../src/lib/admin-catalog.ts'
import {
  defaultUpstreamName,
  Problem,
  requireThat,
  upstreamEndpoint,
  type Config,
  type UpstreamConfig,
} from './config.ts'
import type { Store } from './store.ts'

export type ManagedUpstream = UpstreamConfig & {
  protocol: UpstreamProtocol
  enabled: boolean
  version: number
}

export function managedUrl(raw: string) {
  let address: string
  try {
    address = upstreamEndpoint(raw).replace(/\/+$/, '')
  } catch {
    throw new Problem(400, '请填写完整的 HTTPS 基址，不含凭据、查询参数或片段')
  }
  requireThat(address.length <= 2048, 400, 'HTTPS 基址过长，请缩短路径')
  const url = new URL(address)
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
  const publicHost = isIP(host)
    ? ipaddr.process(host).range() === 'unicast'
    : validAddress(host, url.port || '443') &&
      host.includes('.') &&
      !/(^|\.)(localhost|local|internal|lan|home|localdomain|home\.arpa)$/i.test(host)
  requireThat(
    publicHost && url.port !== '0',
    400,
    '请使用公开服务地址，内网入口请通过服务端环境配置',
  )
  requireThat(!hasUpstreamRoute(url.pathname), 400, '请填写上游基址，无需附加接口路径')
  return address
}

export function managedUpstreams(db: Store): ManagedUpstream[] {
  return db
    .all<Omit<ManagedUpstream, 'enabled'> & { enabled: number }>(
      'SELECT id,name,url,protocol,enabled,version FROM managed_upstreams ORDER BY rowid',
    )
    .map((row) => ({ ...row, enabled: !!row.enabled }))
}

export function pausedUpstreams(db: Store) {
  return new Set(
    db.all<{ id: string }>('SELECT id FROM managed_upstreams WHERE enabled=0').map((row) => row.id),
  )
}

export function upstreamOptions(config: Config, db?: Store): (UpstreamConfig | ManagedUpstream)[] {
  const options: (UpstreamConfig | ManagedUpstream)[] = [
    { id: 'default', name: defaultUpstreamName, url: config.upstream },
    ...(config.upstreams ?? []),
  ]
  if (db) {
    const ids = new Set(options.map((v) => v.id.toLowerCase()))
    const names = new Set(options.map((v) => upstreamNameKey(v.name)))
    for (const row of managedUpstreams(db)) {
      requireThat(
        !ids.has(row.id.toLowerCase()) && !names.has(upstreamNameKey(row.name)),
        500,
        '服务端上游和后台上游的标识或名称冲突，请核对配置',
      )
      names.add(upstreamNameKey(row.name))
      ids.add(row.id.toLowerCase())
      options.push(row)
    }
  }
  return options
}

export function upstreamUrl(config: Config, id: string, db?: Store): string {
  if (db) {
    const row = db.one<{ url: string; enabled: number }>(
      'SELECT url,enabled FROM managed_upstreams WHERE id=?',
      id,
    )
    if (row) {
      requireThat(row.enabled, 409, '该上游已停用，请联系管理员')
      return row.url
    }
  }
  if (id === 'default') return config.upstream
  const upstream = config.upstreams?.find((option) => option.id === id)
  requireThat(upstream, 409, '渠道对应的上游未配置，请联系管理员')
  return upstream.url
}
