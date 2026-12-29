import { randomUUID } from 'node:crypto'
import type { PlanCheck } from '../../src/lib/chatgpt.ts'
import type { OutletBinding } from '../../src/lib/workspace.ts'
import type { LineAttempt } from '../meter.ts'
import { setTimeout as pause } from 'node:timers/promises'
import { Problem, requireThat, type Config } from '../config.ts'
import { backupFields, lineById, routedLine, storedLine } from '../repository.ts'
import { requireResourceSlot } from '../resource-quotas.ts'
import type { EgressRuntime } from '../proxy/types.ts'
import { digest, id, type Store } from '../store.ts'
import { proxyFetch } from './network.ts'
import {
  credentials,
  enabled,
  ExpiredGrant,
  PlanOAuth,
  resource,
  type Credentials,
  type PlanFetch,
} from './oauth.ts'

export type BrowserLine = { lineId: string; exitIp: string }
type Row = OutletBinding & {
  owner: string
  id: string
  sealed: string
  active: number
  lockedUntil: number
}
const profileQuery = `SELECT p.*, b.lineId, b.exitIp, b.backupLineId, b.backupExitIp, b.policy FROM chatgpt_profiles p
  LEFT JOIN chatgpt_lines b ON p.id=b.profileId AND p.owner=b.owner`
export type Profile = Row & { data: Credentials }
function context(row: Pick<Row, 'owner' | 'id'>) {
  return 'chatgpt:' + row.owner + ':' + row.id
}
export function profileLabel(profileId: string) {
  return 'ChatGPT · ' + profileId.slice(0, 8)
}
const changed = '账号连接已改变，请刷新后重试'

export class Profiles {
  private db: Store
  private config: Config
  private direct: PlanFetch
  private egress: EgressRuntime
  onChange?: (owner: string) => void
  onReset?: (owner: string, profileId: string) => void
  private live = new Map<string, AbortController>()
  constructor(db: Store, config: Config, direct: PlanFetch, egress: EgressRuntime) {
    this.db = db
    this.config = config
    this.direct = direct
    this.egress = egress
  }
  host() {
    const key = 'chatgpt:host'
    this.db.run('INSERT OR IGNORE INTO meta VALUES (?,?)', key, 'urn:uuid:' + randomUUID())
    return this.db.one<{ value: string }>('SELECT value FROM meta WHERE name=?', key)!.value
  }
  private unpack(row: Row): Profile {
    const data = credentials.parse(JSON.parse(this.db.open(context(row), row.sealed)))
    return { ...row, data }
  }
  load(owner: string, profileId: string) {
    const row = this.db.one<Row>(profileQuery + ' WHERE p.id=? AND p.owner=?', profileId, owner)
    requireThat(row, 404, '未找到此 ChatGPT 连接')
    return this.unpack(row)
  }
  status(owner: string) {
    const poolMap = new Map(
      this.db
        .all<{
          profileId: string
          paused: number
          priority: number
          rank: number
        }>(
          'SELECT profileId, paused, priority, row_number() OVER (PARTITION BY channelId ORDER BY priority DESC,rowid) AS rank FROM chatgpt_pool WHERE owner=?',
          owner,
        )
        .map((row) => [
          row.profileId,
          { paused: row.paused, priority: row.priority, rank: row.rank },
        ]),
    )
    const profiles = this.db
      .all<Row>(profileQuery + ' WHERE p.owner=? ORDER BY p.rowid', owner)
      .map((row) => {
        const { id, active, data } = this.unpack(row)
        const checks = data.tokens
          ? this.db.all<PlanCheck>(
              'SELECT model, checkedAt, status, duration FROM chatgpt_checks WHERE profileId=? ORDER BY checkedAt DESC',
              id,
            )
          : []
        const member = poolMap.get(id)
        return {
          id,
          ...(member ? { pool: member } : {}),
          email: data.email,
          ...(row.lineId ? { lineId: row.lineId, exitIp: row.exitIp } : {}),
          ...backupFields(row),
          label: profileLabel(id),
          ...(checks.length ? { checks } : {}),
          active: !!active,
          status: !data.tokens ? 'signed_out' : enabled(data) ? 'ready' : 'identity',
        }
      })
    return {
      profiles,
      welcome:
        profiles.some((p) => p.active && p.status === 'ready') &&
        !this.db.one('SELECT 1 FROM meta WHERE name=?', 'chatgpt:welcomed:' + owner),
    }
  }
  acknowledge(owner: string) {
    this.db.run('INSERT OR IGNORE INTO meta VALUES (?,?)', 'chatgpt:welcomed:' + owner, '1')
  }

  private selected(owner: string) {
    return this.db.one<{ id: string }>(
      'SELECT id FROM chatgpt_profiles WHERE owner=? AND active=1',
      owner,
    )?.id
  }

  checkLine(owner: string, line: BrowserLine) {
    const current = lineById(this.db, owner, line.lineId)
    requireThat(current.exitIp === line.exitIp, 409, 'ISP 出口已变化，请重新确认出口')
    return current
  }

  boundNetwork(owner: string, line: BrowserLine): PlanFetch {
    const row = this.checkLine(owner, line)
    return async (url, init) => {
      const lease = await this.egress.acquire(storedLine(this.db, row), {
        signal: init.signal ?? undefined,
      })
      return proxyFetch(this.config, lease)(url, init)
    }
  }

  async managementProxy(owner: string, profileId: string) {
    const profile = this.load(owner, profileId)
    if (profile.lineId == null && profile.exitIp == null) return undefined
    requireThat(profile.lineId && profile.exitIp, 409, 'ISP 绑定不完整，请重新授权')
    return this.egress.acquire(storedLine(this.db, routedLine(this.db, owner, profile)))
  }

  private networkFor({ owner, id, lineId, exitIp }: Profile, attempt?: LineAttempt): PlanFetch {
    if (lineId == null && exitIp == null) return this.direct
    // 质检等操作包含多个 HTTPS 请求。读取目录后线路可能已失效，发送前再次核对。
    return async (url, init) => {
      requireThat(lineId && exitIp, 409, 'ISP 绑定不完整，请重新授权')
      const binding = this.db.one<OutletBinding>(
        'SELECT * FROM chatgpt_lines WHERE owner=? AND profileId=? AND lineId=? AND exitIp=?',
        owner,
        id,
        lineId,
        exitIp,
      )
      requireThat(binding, 409, changed)
      const route = routedLine(this.db, owner, binding)
      const lease = await this.egress.acquire(storedLine(this.db, route), {
        signal: init.signal ?? undefined,
      })
      const network = proxyFetch(this.config, lease)
      if (attempt && url === resource + '/responses' && !init.signal?.aborted) {
        attempt.id = route.id
        attempt.outlet = route.id === binding.lineId ? 'primary' : 'backup'
        attempt.start = Date.now()
      }
      return network(url, init)
    }
  }

  // 身份与签发的客户端注册共同标识连接。相同邮箱可能对应多个工作区。
  checkIdentity(owner: string, data: Credentials, prior?: Profile) {
    const old = this.db.one<Row>(
      'SELECT * FROM chatgpt_profiles WHERE registration=?',
      digest(data.clientId),
    )
    if (!prior) {
      requireThat(!old, 409, '此授权已绑定，请返回原账号手动重新授权')
      requireResourceSlot(this.db, owner, 'profiles')
      return
    }
    requireThat(old && old.id === prior.id && old.sealed === prior.sealed, 409, changed)
    requireThat(
      old.owner === owner && prior.data.subject === data.subject,
      409,
      '授权身份与原账号不一致，已保留原连接',
    )
    requireThat(old.lockedUntil <= Date.now(), 409, '账号正在更新，请稍后重试')
  }

  save(owner: string, data: Credentials, prior?: Profile, line?: BrowserLine) {
    const registration = digest(data.clientId)
    const { profileId, previous } = this.db.atomic(() => {
      const previous = this.selected(owner)
      this.checkIdentity(owner, data, prior)
      if (line) this.checkLine(owner, line)
      const profileId = prior?.id ?? id()
      const sealed = this.db.seal(context({ owner, id: profileId }), JSON.stringify(data))
      this.db.run('UPDATE chatgpt_profiles SET active=0 WHERE owner=? AND active=1', owner)
      if (prior)
        this.db.run(
          'UPDATE chatgpt_profiles SET sealed=?,active=1 WHERE owner=? AND id=?',
          sealed,
          owner,
          profileId,
        )
      else
        this.db.run(
          'INSERT INTO chatgpt_profiles(id,owner,registration,sealed,active) VALUES(?,?,?,?,1)',
          profileId,
          owner,
          registration,
          sealed,
        )
      if (prior) {
        this.db.run('DELETE FROM chatgpt_checks WHERE profileId=?', profileId)
        this.db.run('DELETE FROM chatgpt_pool WHERE profileId=?', profileId)
      }
      if (line)
        this.db.run(
          `INSERT INTO chatgpt_lines(profileId,owner,lineId,exitIp) VALUES(?,?,?,?)
          ON CONFLICT(profileId) DO UPDATE SET lineId=excluded.lineId,exitIp=excluded.exitIp,
          backupLineId=NULL, backupExitIp=NULL, policy='primary'`,
          profileId,
          owner,
          line.lineId,
          line.exitIp,
        )
      return { profileId, previous }
    })
    if (prior) this.onReset?.(owner, profileId)
    if (previous && previous !== profileId) this.interrupt(previous)
    this.interrupt(profileId)
    this.onChange?.(owner)
    return profileId
  }
  recordCheck(owner: string, profileId: string, sealed: string, check: PlanCheck) {
    this.db.run(
      `INSERT INTO chatgpt_checks(profileId,model,checkedAt,status,duration)
       SELECT id,?,?,?,? FROM chatgpt_profiles WHERE owner=? AND id=? AND sealed=? AND active=1
       ON CONFLICT(profileId,model) DO UPDATE SET
       checkedAt=excluded.checkedAt, status=excluded.status, duration=excluded.duration
       WHERE excluded.checkedAt>=chatgpt_checks.checkedAt`,
      check.model,
      check.checkedAt,
      check.status,
      check.duration,
      owner,
      profileId,
      sealed,
    )
  }

  select(owner: string, profileId: string) {
    const previous = this.db.atomic(() => {
      const prior = this.selected(owner)
      const next = this.load(owner, profileId)
      requireThat(next.lockedUntil <= Date.now(), 409, '此连接正在更新，请稍后重试')
      this.db.run('UPDATE chatgpt_profiles SET active=0 WHERE owner=? AND active=1', owner)
      this.db.run('UPDATE chatgpt_profiles SET active=1 WHERE id=? AND owner=?', profileId, owner)
      return prior
    })
    if (previous === profileId) return
    if (previous) this.interrupt(previous)
    this.onChange?.(owner)
  }
  private interrupt(profileId: string) {
    this.live.get(profileId)?.abort()
    this.live.delete(profileId)
  }
  close() {
    for (const profileId of this.live.keys()) this.interrupt(profileId)
  }

  // 在事务外等待 OpenAI，以短租约保护同一注册的轮换令牌，跨进程也只换一次。
  private async locked<T>(
    owner: string,
    profileId: string,
    work: (profile: Profile) => Promise<T>,
  ) {
    const until = Date.now() + 25000
    while (Date.now() < until) {
      const current = this.load(owner, profileId)
      const stamp = Date.now() + 30000
      if (
        this.db.run(
          'UPDATE chatgpt_profiles SET lockedUntil=? WHERE owner=? AND id=? AND sealed=? AND lockedUntil<=?',
          stamp,
          owner,
          profileId,
          current.sealed,
          Date.now(),
        )
      ) {
        try {
          return await work(current)
        } finally {
          this.db.run(
            'UPDATE chatgpt_profiles SET lockedUntil=0 WHERE owner=? AND id=? AND lockedUntil=?',
            owner,
            profileId,
            stamp,
          )
        }
      }
      await pause(80)
    }
    throw new Problem(409, '账号正在更新，请稍后重试')
  }
  private replace(profile: Profile, data: Credentials) {
    const sealed = this.db.seal(context(profile), JSON.stringify(data))
    requireThat(
      this.db.run(
        'UPDATE chatgpt_profiles SET sealed=? WHERE owner=? AND id=? AND sealed=?',
        sealed,
        profile.owner,
        profile.id,
        profile.sealed,
      ),
      409,
      changed,
    )
  }
  async signOut(owner: string, profileId: string, forget = false) {
    if (this.load(owner, profileId).active) this.onChange?.(owner)
    this.interrupt(profileId)
    return this.locked(owner, profileId, async (profile) => {
      this.onReset?.(owner, profileId)
      // 线路不可用时撤销会返回 false，仍须清除本机凭据。
      const revoked =
        !profile.data.tokens || (await new PlanOAuth(this.networkFor(profile)).revoke(profile.data))
      if (forget) {
        this.db.atomic(() => {
          requireThat(
            this.db.run(
              'DELETE FROM chatgpt_profiles WHERE owner=? AND id=? AND sealed=?',
              owner,
              profileId,
              profile.sealed,
            ),
            409,
            changed,
          )
          // 远端撤销期间，其他窗口可能已经选了新账号。
          if (!this.selected(owner))
            this.db.run(
              'UPDATE chatgpt_profiles SET active=1 WHERE owner=? AND id=(SELECT id FROM chatgpt_profiles WHERE owner=? ORDER BY rowid LIMIT 1)',
              owner,
              owner,
            )
        })
      } else this.replace(profile, { ...profile.data, tokens: null })
      this.interrupt(profileId)
      return { revoked }
    })
  }

  async access(
    owner: string,
    profileId: string,
    pool?: { membership: string; signal: AbortSignal },
  ) {
    let current = this.load(owner, profileId)
    const eligible = (p: Profile) => {
      if (pool) {
        requireThat(!pool.signal.aborted, 409, '已取消此次套餐调用')
        requireThat(
          this.db.one(
            'SELECT 1 FROM chatgpt_pool WHERE owner=? AND profileId=? AND membership=? AND paused=0',
            owner,
            profileId,
            pool.membership,
          ),
          409,
          '套餐号池已变更，已停止调用',
        )
      } else requireThat(p.active, 409, '当前 ChatGPT 账号已经切换，请刷新页面')
      requireThat(p.data.tokens, 401, '请先重新连接 ChatGPT')
      requireThat(enabled(p.data), 403, '当前账号尚未允许使用 ChatGPT 套餐')
    }
    eligible(current)
    if (current.lockedUntil > Date.now() || current.data.tokens!.expires <= Date.now() + 60000) {
      await this.locked(owner, profileId, async (profile) => {
        eligible(profile)
        if (profile.data.tokens!.expires > Date.now() + 60000) return
        try {
          const data = await new PlanOAuth(this.networkFor(profile)).renew(profile.data)
          this.replace(profile, data)
          if (!enabled(data) || data.email !== profile.data.email) {
            this.interrupt(profileId)
            this.onReset?.(owner, profileId)
            this.onChange?.(owner)
          }
        } catch (e) {
          if (e instanceof ExpiredGrant) {
            this.replace(profile, { ...profile.data, tokens: null })
            this.interrupt(profileId)
            this.onReset?.(owner, profileId)
            this.onChange?.(owner)
          }
          throw e
        }
      })
      current = this.load(owner, profileId)
      eligible(current)
    }
    // 同一次读取决定令牌与线路，避免切换账号后借用另一条出口。
    const line: LineAttempt =
      current.lineId == null && current.exitIp == null ? { outlet: 'direct' } : {}
    const access = {
      line,
      token: current.data.tokens!.access,
      sealed: current.sealed,
      network: this.networkFor(current, line),
    }
    // 号池有独立的请求生命周期，切换网页对话账号不会中断外部客户端。
    if (pool) return { ...access, signal: pool.signal }
    let live = this.live.get(profileId)
    if (!live) {
      live = new AbortController()
      this.live.set(profileId, live)
    }
    return { ...access, signal: live.signal }
  }
}
