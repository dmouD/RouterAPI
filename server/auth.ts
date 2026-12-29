import { randomInt, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import { TOTP, Secret } from 'otpauth'
import { digest, hashPassword, id, random, type Store, verifyPassword } from './store.ts'
import { type Config, hour, requireThat, Problem } from './config.ts'
import { clientIp, Limiter } from './http.ts'
import { recordAdminAction } from './admin-common.ts'
import { adminAccess } from './admin-permissions.ts'
import { canAdmin } from '../src/lib/admin-permissions.ts'
import type { MailSender } from './mail.ts'
import {
  renderRegisterCodeEmail,
  renderResetPasswordEmail,
  renderSmtpTestEmail,
} from './mail-templates.ts'
import type { PlanPoolOrder, PlanPoolPolicy } from '../src/lib/workspace.ts'

export type User = {
  id: string
  email: string
  admin: number
  password: string
  invite: string
  totp: string | null
  counter: number
  planPolicy: PlanPoolPolicy
  planOrder: PlanPoolOrder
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
  emailCode: z.string().trim().max(6).default(''),
})
const emailOnly = z.object({
  email: z
    .email()
    .max(254)
    .transform((e) => e.toLowerCase()),
})
const sendCodeInput = emailOnly.extend({
  purpose: z.enum(['register', 'reset']),
  cdk: z.string().trim().max(128).default(''),
  invite: z.string().trim().max(128).default(''),
})
const resetPasswordInput = emailOnly.extend({
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/),
  next: newPassword,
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
  resetCooldown = new Map<string, number>()
  config: Config
  mailer?: MailSender
  constructor(db: Store, config: Config, mailer?: MailSender) {
    this.db = db
    this.config = config
    this.mailer = mailer
  }
  get smtpEnabled() {
    return Boolean(this.mailer?.enabled)
  }
  // 先在事务外核验并持久化失败计数，避免外层 db.atomic 抛错回滚导致防爆破失效。
  private verifyEmailCode(email: string, purpose: 'register' | 'reset', code: string): string {
    requireThat(/^\d{6}$/.test(code), 400, '请输入 6 位邮箱验证码')
    const now = Date.now()
    const row = this.db.one<{ id: string; codeHash: string; attempts: number }>(
      `SELECT id,codeHash,attempts FROM email_codes
       WHERE email=? AND purpose=? AND used=0 AND expires>?
       ORDER BY createdAt DESC LIMIT 1`,
      email,
      purpose,
      now,
    )
    requireThat(row, 400, '邮箱验证码已过期或未发送，请重新获取')
    requireThat(row.attempts < 5, 429, '验证码错误次数过多，请重新获取')
    const expected = Buffer.from(row.codeHash, 'hex')
    const actual = Buffer.from(digest(email + ':' + purpose + ':' + code), 'hex')
    const match = expected.length === actual.length && timingSafeEqual(expected, actual)
    if (!match) {
      this.db.run('UPDATE email_codes SET attempts=attempts+1 WHERE id=?', row.id)
      throw new Problem(400, '邮箱验证码不正确')
    }
    return row.id
  }
  private markEmailCodeUsed(codeId: string) {
    const changed = this.db.run(
      'UPDATE email_codes SET used=1 WHERE id=? AND used=0 AND expires>? AND attempts<5',
      codeId,
      Date.now(),
    )
    requireThat(changed, 400, '邮箱验证码已失效，请重新获取')
  }
  async sendEmailCode(body: unknown, req: IncomingMessage) {
    requireThat(this.mailer?.enabled, 503, '当前实例未启用 SMTP 邮件服务')
    const ip = clientIp(this.config, req)
    this.limiter.allow('mail-ip:' + ip, 20)
    const input = sendCodeInput.parse(body)
    if (input.purpose === 'register') {
      requireThat(!this.first(), 400, '首次初始化无需邮箱验证码')
      if (input.invite) {
        const inviter = this.db.one<{ id: string }>(
          'SELECT id FROM users WHERE invite=?',
          input.invite,
        )
        requireThat(inviter, 400, '邀请链接已失效')
      } else if (input.cdk) {
        const codeRow = this.db.one<{ hash: string }>(
          'SELECT hash FROM codes WHERE hash=? AND usedBy IS NULL',
          digest(input.cdk),
        )
        requireThat(codeRow, 400, 'CDK 无效或已使用')
      } else {
        throw new Problem(400, '请先填写有效的邀请链接或 CDK 激活码')
      }
    }
    this.limiter.allow('mail:' + input.email, 5)
    const now = Date.now()
    const emailKey = digest(input.email)
    if (input.purpose === 'reset') {
      const last = this.resetCooldown.get(emailKey) ?? 0
      requireThat(now - last >= 60000, 429, '发送过于频繁，请 60 秒后重试')
      this.resetCooldown.set(emailKey, now)
    } else {
      const recent = this.db.one<{ createdAt: number }>(
        'SELECT createdAt FROM email_codes WHERE email=? AND purpose=? ORDER BY createdAt DESC LIMIT 1',
        input.email,
        input.purpose,
      )
      requireThat(!recent || now - recent.createdAt >= 60000, 429, '发送过于频繁，请 60 秒后重试')
    }
    const exists = Boolean(this.db.one('SELECT 1 FROM users WHERE email=?', input.email))
    if (input.purpose === 'register') {
      requireThat(!exists, 409, '该邮箱已经注册')
    } else if (!exists) {
      // 与已注册邮箱保持一致的 60 秒冷却与返回体，避免通过 429 探测邮箱。
      return { sent: true }
    }
    const code = String(randomInt(0, 1000000)).padStart(6, '0')
    const recordId = id()
    this.db.run(
      'INSERT INTO email_codes(id,email,purpose,codeHash,expires,used,attempts,createdAt) VALUES(?,?,?,?,?,0,0,?)',
      recordId,
      input.email,
      input.purpose,
      digest(input.email + ':' + input.purpose + ':' + code),
      now + 600000,
      now,
    )
    try {
      const brandName = this.config.smtp?.displayName || 'RouterAPI'
      const rendered =
        input.purpose === 'register'
          ? renderRegisterCodeEmail({ code, email: input.email, brandName })
          : renderResetPasswordEmail({ code, email: input.email, brandName })
      await this.mailer.send({
        to: input.email,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html,
        attachments: rendered.attachments,
      })
    } catch (error) {
      this.db.run('DELETE FROM email_codes WHERE id=?', recordId)
      if (input.purpose === 'reset') this.resetCooldown.delete(emailKey)
      throw error
    }
    return { sent: true }
  }
  async resetPassword(body: unknown, req: IncomingMessage) {
    requireThat(this.mailer?.enabled, 503, '当前实例未启用 SMTP 邮件服务')
    const ip = clientIp(this.config, req)
    this.limiter.allow('reset-ip:' + ip, 20)
    const input = resetPasswordInput.parse(body)
    this.limiter.allow('reset:' + input.email, 10)
    const codeId = this.verifyEmailCode(input.email, 'reset', input.code)
    const user = this.db.one<User>('SELECT * FROM users WHERE email=?', input.email)
    const password = await hashPassword(input.next)
    this.db.atomic(() => {
      this.markEmailCodeUsed(codeId)
      requireThat(user, 400, '邮箱验证码不正确或已过期')
      this.db.run('UPDATE users SET password=? WHERE id=?', password, user.id)
      this.db.run('DELETE FROM sessions WHERE owner=?', user.id)
    })
    return { reset: true }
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
  async verifyAdmin(user: User, req: IncomingMessage, password: string, code: string) {
    this.limiter.allow('proof:' + user.id, 10)
    await this.prove(user, password, code)
    requireThat(this.current(req)?.id === user.id, 401, '登录已失效，请重新登录')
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
      const isFirst = this.first()
      const codeId =
        !isFirst && this.smtpEnabled
          ? this.verifyEmailCode(reg.email, 'register', reg.emailCode)
          : undefined
      const password = await hashPassword(reg.password)
      owner = id()
      this.db.atomic(() => {
        let inviter: string | null = null
        const first = this.first()
        if (first) {
          requireThat(!external, 403, '首次初始化请在服务器本机通过回环地址完成')
        } else {
          if (this.smtpEnabled) {
            requireThat(codeId, 400, '请输入 6 位邮箱验证码')
            this.markEmailCodeUsed(codeId)
          }
          if (reg.invite) {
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
        if (first) this.db.run("INSERT INTO meta VALUES ('instance-owner',?)", owner)
        this.db.defaultChannels(owner)
      })
    } else {
      const user = this.db.one<User>('SELECT * FROM users WHERE email=?', input.email)
      owner = (await this.prove(user, input.password, input.otp)).id
    }
    const sid = random()
    const now = Date.now()
    this.db.atomic(() => {
      this.db.run('DELETE FROM sessions WHERE hash=? OR expires<=?', getSid(req), now)
      // 临时管理员即使选择记住登录，旧会话也不能越过授权截止时间。
      const deadline = adminAccess(this.db, owner).expires
      const expires = now + hour * (input.remember ? 720 : 24)
      this.db.run(
        'INSERT INTO sessions VALUES (?,?,?)',
        digest(sid),
        owner,
        Math.min(expires, deadline ?? expires),
      )
      this.db.run('UPDATE users SET lastLogin=? WHERE id=?', now, owner)
    })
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
      const value = 'cdk-' + random()
      this.db.atomic(() => {
        requireThat(canAdmin(adminAccess(this.db, user.id), 'cdk'), 403, '当前账号无权生成 CDK')
        this.limiter.allow('cdk:' + user.id, 30)
        this.db.run(
          'INSERT INTO codes(hash,creator,created) VALUES(?,?,?)',
          digest(value),
          user.id,
          Date.now(),
        )
        recordAdminAction(this.db, user.id, 'cdk')
      })
      return { value }
    }
    if (path === '/api/smtp/test') {
      requireThat(
        adminAccess(this.db, user.id).role === 'owner',
        403,
        '仅超级管理员可测试 SMTP 发信',
      )
      requireThat(this.mailer?.enabled, 503, '当前实例未启用 SMTP 邮件服务')
      this.limiter.allow('smtp-test:' + user.id, 5)
      const target =
        z
          .object({
            to: z.email().max(254).optional(),
          })
          .parse(body).to ?? user.email
      const rendered = renderSmtpTestEmail({
        recipient: target,
        host: this.config.smtp?.host,
        port: this.config.smtp?.port,
        encryption: this.config.smtp?.encryption,
        brandName: this.config.smtp?.displayName || 'RouterAPI',
      })
      await this.mailer.send({
        to: target,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html,
        attachments: rendered.attachments,
      })
      recordAdminAction(this.db, user.id, 'smtp')
      return { sent: true, to: target }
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
