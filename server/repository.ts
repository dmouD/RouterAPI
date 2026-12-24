import { z } from 'zod'
import { stats } from './community.ts'
import {
  session,
  type Account,
  type RateSample,
  type Workspace,
  type Usage,
  type Job,
} from '../src/lib/workspace.ts'
import { requireThat, hour } from './config.ts'
import { type User } from './auth.ts'
import { lineInput, type Connection } from './transport.ts'
import type { Store } from './store.ts'

export type Identity = { id: string; name: string; owner: string }
export type SavedAccount = Omit<Account, 'expires' | 'samples'> & { owner: string; sealed: string }
export type LineRow = {
  id: string
  owner: string
  name: string
  healthy: number
  exitIp: string
  sealed: string
}
export type APIKey = Identity & { active: number; sealed: string; scope: 'api' | 'chatgpt' }
export type JobRow = { owner: string; config: string; next: number; error: string }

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
export function ready(db: Store, owner: string) {
  return db
    .all<Row>(
      `SELECT a.* FROM accounts a JOIN lines l ON a.lineId=l.id AND a.owner=l.owner
    WHERE a.owner=? AND a.status='正常' AND l.healthy=1 AND a.cooldown<=? ORDER BY a.rowid`,
      owner,
      Date.now(),
    )
    .map(unpack)
}
export function keyById(db: Store, owner: string, keyId: string) {
  const key = db.one<APIKey>('SELECT * FROM keys WHERE owner=? AND id=?', owner, keyId)
  requireThat(key, 404, '未找到该 API 密钥')
  return key
}
export function limitFor(db: Store, owner: string) {
  return (
    10 +
    2 *
      (db.one<{ n: number }>(
        'SELECT count(*) AS n FROM users WHERE inviter=? AND activated=1',
        owner,
      )?.n ?? 0)
  )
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
) {
  const owner = user.id
  const start = new Date().setHours(0, 0, 0, 0)
  const history =
    view.history === 'none'
      ? []
      : db
          .all<Usage>(
            'SELECT * FROM usage WHERE owner=? ORDER BY time DESC,rowid DESC' +
              (view.history === 'all' ? '' : ' LIMIT 100'),
            owner,
          )
          .map((h) => ({ ...h, stream: !!h.stream, variant: !!h.variant }))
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
    .all<Workspace['lines'][number]>(
      `SELECT id,name,host,port,note,exitIp,country,checkedAt,latency,healthy,
       (SELECT COUNT(*) FROM chatgpt_lines b WHERE b.owner=l.owner AND b.lineId=l.id) AS planBindings
       FROM lines l WHERE owner=? ORDER BY priority DESC,rowid`,
      owner,
    )
    .map((l) => ({ ...l, healthy: !!l.healthy }))
  const keys = db
    .all<Workspace['keys'][number]>(
      'SELECT id,name,hint,createdAt,active,scope FROM keys WHERE owner=? ORDER BY rowid DESC',
      owner,
    )
    .map((k) => ({ ...k, active: !!k.active }))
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
  const list = accounts(db, owner).map(
    ({ id, name, lineId, plan, status, models, probeModel, checkedAt, reason, cooldown }) => ({
      id,
      name,
      lineId,
      plan,
      expires: notes.get(id) ?? '',
      samples: samples.get(id) ?? [],
      status: status === '正常' && cooldown > Date.now() ? '待处理' : status,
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
  // 只序列化白名单字段，不能返回数据库记录本身。
  return session.parse({
    first: false,
    provider,
    workspace: {
      ...stats(db, owner),
      user: {
        email: user.email,
        id: owner,
        admin: !!user.admin,
        totp: !!user.totp,
        limit: limitFor(db, owner),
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
