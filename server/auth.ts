import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import { TOTP, Secret } from 'otpauth'
import { digest, hashPassword, id, random, type Store, verifyPassword } from './store.ts'
import { type Config, hour, requireThat, Problem } from './config.ts'
import { clientIp, Limiter } from './http.ts'
import type { PlanPoolPolicy } from '../src/lib/workspace.ts'

export type User = {
  id: string
  email: string
  admin: number
  password: string
  invite: string
  totp: string | null
  counter: number
  planPolicy: PlanPoolPolicy
}
const login = z.object({
  email: z
    .email()
    .max(254)
    .transform((e) => e.toLowerCase()),
  password: z.string().min(1).max(256),
  remember: z.boolean().default(false),
  otp: z.string().max(6).default(''),
})
const newPassword = z.string().min(8).max(256)
const registration = login.extend({
  password: newPassword,
  cdk: z.string().max(128).default(''),
  invite: z.string().max(128).default(''),
})
const proof = z.object({ password: z.string().max(256), otp: z.string().max(6).default('') })
const cookie = 'routerapi_sid'
export function getSid(req: IncomingMessage) {
  return digest(
    req.headers.cookie
      ?.split(/;\s*/)
      .find((s) => s.startsWith(cookie + '='))
      ?.slice(cookie.length + 1) ?? '',
  )
}
function setSession(res: ServerResponse, secure: boolean, value: string, seconds?: number) {
  const lifetime = seconds === undefined ? '' : '; Max-Age=' + seconds
  res.setHeader(
    'Set-Cookie',
    cookie +
      '=' +
      value +
      '; HttpOnly; SameSite=Lax; Path=/' +
      (secure ? '; Secure' : '') +
      lifetime,
  )
}
function otp(secret: string, email: string) {
  return new TOTP({
    issuer: 'RouterAPI',
    label: email,
    secret: Secret.fromBase32(secret),
    period: 30,
    digits: 6,
  })
}
export class Auth {
  db: Store
  limiter = new Limiter()
  pending = new Map<string, { secret: string; expires: number }>()
  config: Config
  constructor(db: Store, config: Config) {
    this.db = db
    this.config = config
  }
  first() {
    return !this.db.one('SELECT 1 FROM users LIMIT 1')
  }
  current(req: IncomingMessage) {
    return this.db.one<User>(
      'SELECT u.* FROM sessions s JOIN users u ON s.owner=u.id WHERE s.hash=? AND s.expires>?',
      getSid(req),
      Date.now(),
    )
  }
  private async prove(user: User | undefined, password: string, code: string) {
    const match = await verifyPassword(password, user?.password)
    requireThat(match && user, 401, '邮箱或当前密码不正确')
    const fresh = this.db.one<User>('SELECT * FROM users WHERE id=?', user.id)
    requireThat(
      fresh?.password === user.password && fresh.totp === user.totp,
      401,
      '安全设置已变更，请重新登录',
    )
    if (user.totp) {
      requireThat(code, 401, '请输入两步验证码')
      const token = otp(this.db.open('totp:' + user.id, user.totp), user.email)
      const now = Date.now()
      const delta = token.validate({ token: code, timestamp: now, window: 1 })
      requireThat(delta !== null, 401, '验证码错误或已过期')
      const counter = Math.floor(now / 30000) + delta
      requireThat(
        this.db.run(
          'UPDATE users SET counter=? WHERE id=? AND counter<?',
          counter,
          user.id,
          counter,
        ),
        401,
        '验证码已使用，请等待下一组',
      )
    }
    return user
  }
  async signIn(
    path: string,
    body: unknown,
    req: IncomingMessage,
    res: ServerResponse,
    external: boolean,
    secure = external,
  ) {
    const ip = clientIp(this.config, req)
    this.limiter.allow('auth-ip:' + ip, 60)
    const input = login.parse(body)
    this.limiter.allow('auth:' + input.email, 10)
    let owner: string
    if (path === '/api/register') {
      const reg = registration.parse(body)
      const password = await hashPassword(reg.password)
      owner = id()
      this.db.atomic(() => {
        let inviter: string | null = null
        const first = this.first()
        if (first) {
          requireThat(!external, 403, '首次初始化请在服务器本机通过回环地址完成')
        } else if (reg.invite) {
          const user = this.db.one<{ id: string }>(
            'SELECT id FROM users WHERE invite=?',
            reg.invite,
          )
          requireThat(user, 400, '邀请链接已失效')
          inviter = user.id
        } else {
          const changed = this.db.run(
            'UPDATE codes SET usedBy=? WHERE hash=? AND usedBy IS NULL',
            owner,
            digest(reg.cdk),
          )
          requireThat(changed, 400, 'CDK 无效或已使用')
        }
        requireThat(
          !this.db.one('SELECT id FROM users WHERE email=?', reg.email),
          409,
          '该邮箱已经注册',
        )
        this.db.run(
          'INSERT INTO users(id,email,password,admin,invite,inviter,joined) VALUES(?,?,?,?,?,?,?)',
          owner,
          reg.email,
          password,
          Number(first),
          random(),
          inviter,
          Date.now(),
        )
      })
    } else {
      const user = this.db.one<User>('SELECT * FROM users WHERE email=?', input.email)
      owner = (await this.prove(user, input.password, input.otp)).id
    }
    const sid = random()
    this.db.run('DELETE FROM sessions WHERE hash=? OR expires<=?', getSid(req), Date.now())
    this.db.run(
      'INSERT INTO sessions VALUES (?,?,?)',
      digest(sid),
      owner,
      Date.now() + hour * (input.remember ? 720 : 24),
    )
    setSession(res, secure, sid, input.remember ? 2592000 : undefined)
    return {}
  }
  async manage(
    path: string,
    body: unknown,
    user: User,
    req: IncomingMessage,
    res: ServerResponse,
    secure: boolean,
  ) {
    if (path === '/api/logout') {
      this.db.run('DELETE FROM sessions WHERE hash=?', getSid(req))
      this.pending.delete(getSid(req))
      setSession(res, secure, '', 0)
      return {}
    }
    if (path === '/api/invite/reset') {
      this.db.run('UPDATE users SET invite=? WHERE id=?', random(), user.id)
      return {}
    }
    if (path === '/api/cdk') {
      requireThat(user.admin, 403, '仅管理员可生成 CDK')
      this.limiter.allow('cdk:' + user.id, 30)
      const value = 'cdk-' + random()
      this.db.run(
        'INSERT INTO codes(hash,creator,created) VALUES(?,?,?)',
        digest(value),
        user.id,
        Date.now(),
      )
      return { value }
    }
    this.limiter.allow('proof:' + user.id, 10)
    if (path === '/api/totp/confirm') {
      const item = this.pending.get(getSid(req))
      requireThat(!user.totp && item && item.expires > Date.now(), 400, '请重新获取二维码')
      const { code } = z.object({ code: z.string().regex(/^\d{6}$/) }).parse(body)
      const token = otp(item.secret, user.email)
      const now = Date.now()
      const delta = token.validate({ token: code, timestamp: now, window: 1 })
      requireThat(delta !== null, 400, '验证码错误，请检查设备时间')
      this.db.run(
        'UPDATE users SET totp=?,counter=? WHERE id=?',
        this.db.seal('totp:' + user.id, item.secret),
        Math.floor(now / 30000) + delta,
        user.id,
      )
      this.pending.delete(getSid(req))
      this.db.run('DELETE FROM sessions WHERE owner=? AND hash<>?', user.id, getSid(req))
      return {}
    }
    const input = proof.parse(body)
    await this.prove(user, input.password, input.otp)
    requireThat(this.current(req)?.id === user.id, 401, '登录已失效')
    switch (path) {
      case '/api/password': {
        const parsed = proof.extend({ next: newPassword }).parse(body)
        requireThat(parsed.next !== input.password, 400, '新密码不能与当前密码相同')
        const password = await hashPassword(parsed.next)
        requireThat(this.current(req)?.password === user.password, 401, '登录已失效')
        this.db.atomic(() => {
          this.db.run('UPDATE users SET password=? WHERE id=?', password, user.id)
          this.db.run('DELETE FROM sessions WHERE owner=?', user.id)
        })
        setSession(res, secure, '', 0)
        return {}
      }
      case '/api/totp/start': {
        requireThat(!user.totp, 409, '两步验证已开启')
        const secret = new Secret({ size: 20 }).base32
        this.pending.set(getSid(req), { secret, expires: Date.now() + 300000 })
        return { uri: otp(secret, user.email).toString(), secret }
      }
      case '/api/totp/disable': {
        this.db.run('UPDATE users SET totp=NULL,counter=-1 WHERE id=?', user.id)
        this.db.run('DELETE FROM sessions WHERE owner=? AND hash<>?', user.id, getSid(req))
        return {}
      }
      default:
        throw new Problem(404, '找不到该操作')
    }
  }
}
