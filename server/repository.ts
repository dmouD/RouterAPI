import { z } from 'zod'
import { stats } from './community.ts'
import { directories } from './model-directory.ts'
import { adminAccess } from './admin-permissions.ts'
import { resourceLimits, resourceUsage } from './resource-quotas.ts'
import {
  session,
  selectOutlet,
  type OutletBinding,
  type Account,
  type RateSample,
  type Workspace,
  type Usage,
  type Job,
} from '../src/lib/workspace.ts'
import { requireThat, hour } from './config.ts'
import { type User } from './auth.ts'
import { lineInput, type Connection } from './transport.ts'
import type { ProxyBackend, ProxyProtocol } from '../src/lib/line.ts'
import type { ProxyCapabilities } from '../src/lib/workspace.ts'
import { proxyInputSchema, type ResolvedProxySpec, type StoredProxyLine } from './proxy/types.ts'
import type { Store } from './store.ts'
import { keyPermissions } from './channels.ts'

export type Identity = { id: string; name: string; owner: string }
export type SavedAccount = Omit<Account, 'expires' | 'samples'> & { owner: string; sealed: string }
export type LineRow = {
  id: string
  owner: string
  name: string
  protocol: ProxyProtocol
  backend: ProxyBackend
  summary: string
  healthy: number
  exitIp: string
  checkedAt: number
  intervalMinutes: number
  sealed: string
}
type KeyRow = Identity & {
  active: number
  sealed: string
  scope: 'api' | 'chatgpt'
  channelIds: string
  models: string
  maxConcurrency: number
}
export type APIKey = Omit<KeyRow, 'channelIds' | 'models'> & z.infer<typeof keyPermissions>
function grants(row: Pick<KeyRow, 'channelIds' | 'models' | 'maxConcurrency'>) {
  return keyPermissions.parse({
    channelIds: JSON.parse(row.channelIds),
    models: JSON.parse(row.models),
    maxConcurrency: row.maxConcurrency,
  })
}
export function keyByHash(db: Store, hash: string): APIKey | undefined {
  const row = db.one<KeyRow>('SELECT * FROM keys WHERE hash=? AND active=1', hash)
  if (row) return { ...row, ...grants(row) }
}
export function currentKey(db: Store, key: APIKey): APIKey {
  const row = db.one<KeyRow>(
    'SELECT * FROM keys WHERE owner=? AND id=? AND active=1 AND scope=?',
    key.owner,
    key.id,
    key.scope,
  )
  requireThat(row, 401, '密钥已停用或删除')
  return { ...row, ...grants(row) }
}
export type JobRow = { owner: string; config: string; next: number; error: string }
type UsageRow = Omit<Usage, 'stream' | 'variant' | 'cacheReported'> & {
  stream: number
  variant: number
  cacheReported: number | null
}

export function lineById(db: Store, owner: string, lineId: string, healthy = true) {
  const row = db.one<LineRow>('SELECT * FROM lines WHERE owner=? AND id=?', owner, lineId)
  requireThat(row, 404, '未找到该线路')
  requireThat(!healthy || row.healthy, 409, '该线路不可用，请先重新检测')
  return row
}
export function connection(db: Store, row: LineRow): Connection {
  const saved = db.open('line:' + row.owner + ':' + row.id, row.sealed)
  return lineInput.extend({ address: z.ipv4() }).parse(JSON.parse(saved))
}
export function storedLine(db: Store, row: LineRow): StoredProxyLine {
  const raw = JSON.parse(db.open('line:' + row.owner + ':' + row.id, row.sealed)) as Record<
    string,
    unknown
  >
  const withProtocol = typeof raw.protocol === 'string' ? raw : { ...raw, protocol: 'socks5' }
  const address = z.ipv4().parse(raw.address)
  const parsed = proxyInputSchema.parse(withProtocol)
  const spec: ResolvedProxySpec = { ...parsed, address }
  return {
    id: row.id,
    owner: row.owner,
    protocol: spec.protocol,
    backend: (spec.protocol === 'socks5' ? 'auto' : spec.backend) ?? 'auto',
    spec,
  }
}
export function allStoredLines(db: Store): StoredProxyLine[] {
  return db
    .all<LineRow>('SELECT * FROM lines ORDER BY owner,rowid')
    .map((row) => storedLine(db, row))
}
export function lineStates(db: Store, owner: string) {
  return db.all<Pick<LineRow, 'id' | 'healthy' | 'exitIp'>>(
    'SELECT id,healthy,exitIp FROM lines WHERE owner=?',
    owner,
  )
}

export function routedLine(db: Store, owner: string, binding: OutletBinding) {
  const candidates = db.all<LineRow>(
    'SELECT * FROM lines WHERE owner=? AND id IN (?,?)',
    owner,
    binding.lineId ?? null,
    binding.backupLineId ?? null,
  )
  const chosen = selectOutlet(binding, candidates)
  requireThat(chosen, 409, '指定的 ISP 不可用或出口 IP 已变化，请重新检测并核对线路配置', 'outlet')
  return chosen
}

export function backupFields(binding: OutletBinding) {
  const { backupLineId, backupExitIp, policy } = binding
  return backupLineId && backupExitIp && policy ? { backupLineId, backupExitIp, policy } : {}
}

type Row = Omit<SavedAccount, 'models'> & { models: string }
function unpack(row: Row): SavedAccount {
  return { ...row, models: z.array(z.string()).parse(JSON.parse(row.models)) }
}
export function accountById(db: Store, owner: string, accountId: string) {
  const account = db.one<Row>('SELECT * FROM accounts WHERE owner=? AND id=?', owner, accountId)
  requireThat(account, 404, '未找到该上游账号')
  return unpack(account)
}
export function accounts(db: Store, owner: string) {
  return db.all<Row>('SELECT * FROM accounts WHERE owner=? ORDER BY rowid', owner).map(unpack)
}
export function upstreamKey(db: Store, account: SavedAccount) {
  return db.open('account:' + account.owner + ':' + account.id, account.sealed)
}
export function ready(db: Store, owner: string, lines = lineStates(db, owner)) {
  return db
    .all<Row>(
      `SELECT * FROM accounts WHERE owner=? AND status='正常' AND cooldown<=? ORDER BY rowid`,
      owner,
      Date.now(),
    )
    .filter((a) => selectOutlet(a, lines))
    .map(unpack)
}
export function keyById(db: Store, owner: string, keyId: string) {
  const key = db.one<KeyRow>('SELECT * FROM keys WHERE owner=? AND id=?', owner, keyId)
  requireThat(key, 404, '未找到该 API 密钥')
  return { ...key, ...grants(key) }
}

export function schedule(row?: JobRow): (Job & { next: number; error: string }) | null {
  if (!row) return null
  return { ...JSON.parse(row.config), next: row.next, error: row.error }
}
export function publicState(
  db: Store,
  user: User,
  provider: string,
  view: { history: 'all' | 'recent' | 'none'; results: boolean },
  routing: Pick<Workspace, 'channels' | 'upstreams'>,
  proxy?: ProxyCapabilities,
  smtp = false,
) {
  const owner = user.id
  const start = new Date().setHours(0, 0, 0, 0)
  const history =
    view.history === 'none'
      ? []
      : db
          .all<UsageRow>(
            'SELECT * FROM usage WHERE owner=? ORDER BY time DESC,rowid DESC' +
              (view.history === 'all' ? '' : ' LIMIT 100'),
            owner,
          )
          .map((h) => ({
            ...h,
            stream: !!h.stream,
            variant: !!h.variant,
            // 旧记录的缓存数为零时，无法区分上游未报告和明确的零命中。
            cacheReported: h.cacheReported === null ? h.cached > 0 : !!h.cacheReported,
          }))
  const totals = db.one<Workspace['totals']>(
    `SELECT count(*) AS requests,coalesce(sum(input+output),0) AS tokens,
    count(*) FILTER(WHERE time>=?) AS todayRequests,coalesce(sum(input+output) FILTER(WHERE time>=?),0) AS todayTokens FROM usage WHERE owner=?`,
    start,
    start,
    owner,
  )
  const guests = db
    .all<{ email: string; joined: number; active: number }>(
      'SELECT email,joined,activated AS active FROM users WHERE inviter=? ORDER BY joined DESC',
      owner,
    )
    .map((g) => ({
      email: g.email[0] + '***@' + g.email.split('@')[1],
      joined: g.joined,
      active: !!g.active,
    }))
  const lines = db
    .all<
      Workspace['lines'][number] & { requests: number; successes: number; averageMs: number | null }
    >(
      `SELECT id,name,host,port,protocol,backend,summary,note,exitIp,country,checkedAt,latency,healthy,
       intervalMinutes,previousIp,changedAt,failures,
       CASE WHEN intervalMinutes>0 THEN checkedAt+intervalMinutes*60000 ELSE 0 END AS nextCheckAt,
       (SELECT COUNT(*) FROM chatgpt_lines b WHERE b.owner=l.owner AND b.lineId=l.id) AS planBindings,
       (SELECT COUNT(*) FROM chatgpt_lines b WHERE b.owner=l.owner AND b.backupLineId=l.id)
        + (SELECT COUNT(*) FROM accounts a WHERE a.owner=l.owner AND a.backupLineId=l.id) AS backupBindings,
       COALESCE(m.requests,0) AS requests, COALESCE(m.successes,0) AS successes,m.averageMs
       FROM lines l LEFT JOIN (
         SELECT lineId, count(*) AS requests, count(*) FILTER(WHERE status=200) AS successes,
           round(avg(lineDuration)) AS averageMs FROM usage WHERE owner=? AND lineId IS NOT NULL GROUP BY lineId
       ) m ON m.lineId=l.id WHERE l.owner=? ORDER BY l.priority DESC,l.rowid`,
      owner,
      owner,
    )
    .map(({ requests, successes, averageMs, ...l }) => ({
      ...l,
      healthy: !!l.healthy,
      metrics: { requests, successes, failures: requests - successes, averageMs },
    }))
  const keys = db
    .all<Omit<KeyRow, 'owner' | 'sealed'> & { hint: string; createdAt: number }>(
      'SELECT id,name,hint,createdAt,active,scope,channelIds,models,maxConcurrency FROM keys WHERE owner=? ORDER BY rowid DESC',
      owner,
    )
    .map((k) => ({ ...k, ...grants(k), active: !!k.active }))
  const notes = new Map(
    db
      .all<{ accountId: string; expires: string }>(
        'SELECT n.* FROM account_notes n JOIN accounts a ON a.id=n.accountId WHERE a.owner=?',
        owner,
      )
      .map((n) => [n.accountId, n.expires]),
  )
  const samples = new Map<string, RateSample[]>()
  for (const row of db.all<RateSample & { accountId: string }>(
    'SELECT s.* FROM rate_samples s JOIN accounts a ON a.id=s.accountId WHERE a.owner=? ORDER BY s.checkedAt DESC',
    owner,
  )) {
    const items = samples.get(row.accountId) ?? []
    items.push(row)
    samples.set(row.accountId, items)
  }
  const directory = directories(db)
  const channelSources = new Map(routing.channels.map((ch) => [ch.id, ch.upstreamId]))
  function gatewayModels(channelId: string, models: string[]) {
    const upstreamId = channelSources.get(channelId)
    if (!upstreamId) return []
    const rules = directory(upstreamId)
    return rules.customized ? rules.visible(models) : undefined
  }
  const list = accounts(db, owner).map(
    ({
      id,
      channelId,
      name,
      lineId,
      plan,
      status,
      models,
      probeModel,
      checkedAt,
      reason,
      cooldown,
      ...rest
    }) => ({
      id,
      channelId,
      name,
      lineId,
      ...backupFields(rest),
      plan,
      expires: notes.get(id) ?? '',
      samples: samples.get(id) ?? [],
      status: status === '正常' && cooldown > Date.now() ? '待处理' : status,
      gatewayModels: gatewayModels(channelId, models),
      models,
      probeModel,
      checkedAt,
      reason: cooldown && cooldown <= Date.now() ? '' : reason,
      cooldown,
    }),
  )
  const results = !view.results
    ? []
    : db
        .all<Workspace['results'][number]>(
          'SELECT * FROM results WHERE owner=? AND time>? ORDER BY time DESC LIMIT 72',
          owner,
          Date.now() - 24 * hour,
        )
        .map((r) => ({ ...r, variant: !!r.variant }))
  const current = db.one<JobRow>('SELECT * FROM jobs WHERE owner=?', owner)
  const access = adminAccess(db, owner)
  const quotas = resourceLimits(db, owner)
  // 只序列化白名单字段，不能返回数据库记录本身。
  return session.parse({
    first: false,
    provider,
    smtp,
    ...(proxy ? { proxy } : {}),
    workspace: {
      ...stats(db, owner),
      ...routing,
      user: {
        email: user.email,
        id: owner,
        ...access,
        admin: access.role !== 'user',
        totp: !!user.totp,
        limit: quotas.accounts,
        quotas,
        resourceUsage: resourceUsage(db, owner),
        planPolicy: user.planPolicy,
        planOrder: user.planOrder,
      },
      lines,
      keys,
      accounts: list,
      history,
      totals,
      invite: user.invite,
      guests,
      results,
      schedule: schedule(current),
    },
  })
}
