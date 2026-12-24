import { randomInt } from 'node:crypto'
import { hour, requireThat } from '../config.ts'
import { digest, random, type Store } from '../store.ts'
import { enabled } from './oauth.ts'
import type { Profiles } from './profiles.ts'

type Grant = { owner: string; sid: string; profileId: string; stop: AbortController }
type Pending = { expires: number; code?: string; grant?: Grant }

// 终端只持有短期、不落盘的本机凭据。配对码只能在已登录的浏览器中确认一次。
export class Terminals {
  private sessions = new Map<string, Pending>()
  private db: Store
  private profiles: Profiles
  constructor(db: Store, profiles: Profiles) {
    this.db = db
    this.profiles = profiles
  }
  issue() {
    this.clean()
    requireThat(this.sessions.size < 32, 429, '等待配对的终端太多，请稍后再试')
    const token = random()
    let code: string
    do {
      code = String(randomInt(100000000)).padStart(8, '0')
    } while ([...this.sessions.values()].some((entry) => entry.code === code))
    const expires = Date.now() + 5 * 60000
    this.sessions.set(digest(token), { code, expires })
    return { code, token, expires }
  }
  approve(owner: string, sid: string, profileId: string, code: string) {
    this.clean()
    const profile = this.profiles.load(owner, profileId)
    requireThat(profile.lockedUntil <= Date.now(), 409, '此连接正在更新，请稍后重试')
    requireThat(profile.active && enabled(profile.data), 403, '请先选择已授权套餐的账号')
    const entry = [...this.sessions.values()].find((item) => item.code === code)
    requireThat(entry, 400, '终端配对码错误或已过期')
    this.disconnect(owner)
    entry.grant = { owner, sid, profileId, stop: new AbortController() }
    entry.expires = Date.now() + hour
    delete entry.code
  }
  private remove(key: string) {
    this.sessions.get(key)?.grant?.stop.abort()
    this.sessions.delete(key)
  }
  private active(grant: Grant) {
    return !!this.db.one(
      'SELECT 1 FROM sessions s JOIN chatgpt_profiles p ON p.owner=s.owner WHERE s.hash=? AND s.owner=? AND p.id=? AND p.active=1 AND s.expires>?',
      grant.sid,
      grant.owner,
      grant.profileId,
      Date.now(),
    )
  }
  get(header?: string) {
    this.clean()
    const token = header?.match(/^Bearer ([\w-]{43})$/)?.[1]
    const key = token && digest(token)
    const item = key && this.sessions.get(key)
    requireThat(item, 401, '终端连接已失效，请重新配对')
    return { ...item, close: () => this.remove(key) }
  }
  status(owner: string) {
    this.clean()
    return [...this.sessions.values()].find((item) => item.grant?.owner === owner)?.expires ?? null
  }
  disconnect(owner: string, sid?: string) {
    for (const [key, item] of this.sessions) {
      if (item.grant?.owner === owner && (!sid || item.grant.sid === sid)) this.remove(key)
    }
  }
  clean() {
    for (const [key, item] of this.sessions) {
      if (item.expires <= Date.now() || (item.grant && !this.active(item.grant))) this.remove(key)
    }
  }
  close() {
    for (const key of this.sessions.keys()) this.remove(key)
  }
}
