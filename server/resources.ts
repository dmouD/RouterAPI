import { z } from 'zod'
import { type Config, idField, modelField, nameField, Problem, requireThat } from './config.ts'
import { type Store, digest, id, random } from './store.ts'
import {
  accountById,
  accounts,
  allStoredLines,
  keyById,
  lineById,
  routedLine,
  storedLine,
  upstreamKey,
  type LineRow,
  type SavedAccount,
} from './repository.ts'
import { requireResourceSlot } from './resource-quotas.ts'
import { checkExit, queryModels, readUpstream, resolveProxySpec, through } from './transport.ts'
import type { EgressRuntime, ResolvedProxySpec } from './proxy/types.ts'
import { proxySummary } from '../src/lib/line.ts'
import { measure, textContent, type Trace } from './meter.ts'
import { checkIntervals, defaultChannelId, plans } from '../src/lib/workspace.ts'
import { limitsFrom, saveLimits, retryDelay } from './rates.ts'
import { Limiter } from './http.ts'
import { LineHealth } from './health.ts'
import { AlertService } from './alert-service.ts'
import type { MailSender } from './mail.ts'
import { AdminMonitor } from './admin-monitor.ts'
import { apiChannel, channelIdField, keyPermissions, validateGrants } from './channels.ts'
import type { ChannelTraffic } from './channel-routing.ts'
import { upstreamUrl, pausedUpstreams } from './upstreams.ts'
import { directories } from './model-directory.ts'
import { chatRequest, chatResult } from './chat-completions.ts'

const ref = z.object({ id: idField })
const interval = z.strictObject({ id: idField, minutes: z.literal(checkIntervals) })
const apiToken = z
  .string()
  .trim()
  .min(8)
  .max(4096)
  .regex(/^[!-~]+$/)
const discover = z.strictObject({
  token: apiToken,
  lineId: idField,
  channelId: channelIdField.optional(),
  replace: idField.optional(),
})
const confirm = z.object({ confirm: z.literal(true) })
type Exit = Awaited<ReturnType<typeof checkExit>>
type AccountTarget = {
  channelId: string
  channelName: string
  upstreamId: string
  protocol: 'responses' | 'chat_completions'
  url: string
}
type AccountProbe = {
  owner: string
  signal?: AbortSignal
  route: LineRow
  token: string
  model: string
  name: string
  target: AccountTarget
  validate: () => void
}
type Temporary = { owner: string; expires: number } & (
  | { kind: 'proxy'; line: ResolvedProxySpec; check: Exit }
  | {
      kind: 'account'
      models: string[]
      lineId: string
      token: string
      target: AccountTarget
      accountId?: string
      replace?: Pick<SavedAccount, 'id' | 'sealed'>
    }
)

export class Resources {
  db: Store
  config: Config
  egress: EgressRuntime
  tickets = new Map<string, Temporary>()
  limiter = new Limiter()
  private readonly traffic: ChannelTraffic
  private readonly inspections = new Set<{
    owner: string
    accountId?: string
    upstreamId: string
    model?: string
    controller: AbortController
  }>()
  readonly alerts: AlertService
  readonly monitor: AdminMonitor
  readonly health: LineHealth
  constructor(
    db: Store,
    config: Config,
    egress: EgressRuntime,
    traffic: ChannelTraffic,
    mailer: MailSender,
  ) {
    this.db = db
    this.config = config
    this.egress = egress
    this.traffic = traffic
    this.monitor = new AdminMonitor(db, config)
    this.alerts = new AlertService(db, config, traffic, this.monitor, mailer)
    this.health = new LineHealth(db, config, egress)
  }
  clean() {
    this.limiter.clean()
    for (const [key, t] of this.tickets) if (t.expires <= Date.now()) this.tickets.delete(key)
  }
  private lookup(owner: string, ticket: string) {
    const value = this.tickets.get(ticket)
    requireThat(
      value && value.owner === owner && value.expires > Date.now(),
      409,
      '检测结果已过期，请重新检测',
    )
    return value
  }
  async lines(owner: string, path: string, body: unknown) {
    const db = this.db
    if (path === '/api/lines/check') {
      this.limiter.allow('check:' + owner, 12)
      const line = await resolveProxySpec(this.config, body)
      this.egress.assertSupported(line)
      const check = await this.egress.withProbe(line, (lease) => checkExit(this.config, lease))
      const ticket = id()
      this.tickets.set(ticket, { kind: 'proxy', line, check, owner, expires: Date.now() + 300000 })
      return { ticket, ...check }
    }
    if (path === '/api/lines/create') {
      const input = z
        .object({ ticket: idField, name: nameField, note: z.string().trim().max(120) })
        .parse(body)
      const cached = this.lookup(owner, input.ticket)
      requireThat(cached.kind === 'proxy', 400, '线路检测无效')
      const { line, check } = cached
      const lineId = id()
      const protocol = line.protocol
      const backend = line.protocol === 'socks5' ? 'auto' : line.backend
      const summary = proxySummary(line)
      db.atomic(() => {
        const count = requireResourceSlot(db, owner, 'lines')
        db.run(
          'INSERT INTO lines(id,owner,name,host,port,protocol,backend,summary,note,sealed,exitIp,checkedAt,latency,healthy,priority,country) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
          lineId,
          owner,
          input.name,
          line.host,
          line.port,
          protocol,
          backend,
          summary,
          input.note,
          db.seal('line:' + owner + ':' + lineId, JSON.stringify(line)),
          check.exitIp,
          check.checkedAt,
          check.latency,
          1,
          count === 0 ? 1 : 0,
          check.country,
        )
      })
      if (protocol !== 'socks5' && this.egress.syncExternal) {
        try {
          await this.egress.syncExternal(allStoredLines(db))
        } catch (error) {
          db.run('DELETE FROM lines WHERE owner=? AND id=?', owner, lineId)
          throw error
        }
      }
      this.tickets.delete(input.ticket)
      return { id: lineId }
    }
    const input = ref.parse(body)
    if (path === '/api/lines/recheck') return this.recheck(owner, input.id)
    const line = lineById(db, owner, input.id, false)
    switch (path) {
      case '/api/lines/interval': {
        const { minutes } = interval.parse(body)
        this.health.setInterval(line, minutes)
        return {}
      }
      case '/api/lines/default':
        db.run('UPDATE lines SET priority=(id=?) WHERE owner=?', line.id, owner)
        return {}
      case '/api/lines/delete':
        requireThat(
          !db.one('SELECT 1 FROM accounts WHERE owner=? AND backupLineId=?', owner, line.id) &&
            !db.one('SELECT 1 FROM chatgpt_lines WHERE owner=? AND backupLineId=?', owner, line.id),
          409,
          '该线路正在用作备用线路，请先解除备用绑定',
        )
        requireThat(
          !db.one('SELECT 1 FROM accounts WHERE owner=? AND lineId=?', owner, line.id),
          409,
          '请先移除或重新绑定正在使用该线路的账号',
        )
        requireThat(
          !db.one('SELECT 1 FROM chatgpt_lines WHERE owner=? AND lineId=?', owner, line.id),
          409,
          '此线路已绑定 ChatGPT 账号，请先重新授权更换出口或移除连接',
        )
        this.health.cancel(line.id)
        await this.egress.invalidate(line.id)
        db.run('DELETE FROM lines WHERE owner=? AND id=?', owner, line.id)
        return {}
      default:
        throw new Problem(404, '未找到线路操作')
    }
  }

  async recheck(owner: string, lineId: string) {
    const line = lineById(this.db, owner, lineId, false)
    this.limiter.allow('check:' + owner, 12)
    return this.health.check(line)
  }

  private accountTarget(owner: string, channelId: string, previous?: AccountTarget): AccountTarget {
    const channel = apiChannel(this.db, owner, channelId)
    requireThat(channel.enabled, 409, '渠道已停用，请启用后重试')
    const { protocol } = channel
    requireThat(
      protocol === 'responses' || protocol === 'chat_completions',
      409,
      '该渠道不支持普通 API 账号',
    )
    const url = upstreamUrl(this.config, channel.upstreamId, this.db)
    if (previous)
      requireThat(
        previous.channelId === channel.id &&
          previous.upstreamId === channel.upstreamId &&
          previous.protocol === protocol &&
          previous.url === url,
        409,
        '账号渠道、上游或协议已变化，请重新授权',
      )
    return {
      channelId: channel.id,
      channelName: channel.name,
      upstreamId: channel.upstreamId,
      protocol,
      url,
    }
  }

  stopUpstream(upstreamId: string, names?: ReadonlySet<string>) {
    this.traffic.stopUpstream(upstreamId, names)
    for (const job of this.inspections)
      if (job.upstreamId === upstreamId && (!names || (job.model && names.has(job.model))))
        job.controller.abort('upstream')
    if (!names)
      for (const [ticket, item] of this.tickets)
        if (item.kind === 'account' && item.target.upstreamId === upstreamId)
          this.tickets.delete(ticket)
  }

  // 检测、读取目录、质检与重新授权不占用网关名额，停用上游时仍须取消。
  async inspect<T>(
    owner: string,
    accountId: string | undefined,
    upstreamId: string,
    run: (signal: AbortSignal) => Promise<T>,
    model?: string,
  ): Promise<T> {
    // 已知不可用的质检模型无需连接 ISP 或读取目录，也不计为一次上游质检。
    if (model)
      requireThat(
        directories(this.db)(upstreamId).native(model),
        409,
        '此模型已停用或为映射别名，请选择可用的上游原始模型',
      )
    const controller = new AbortController()
    const entry = { owner, accountId, upstreamId, model, controller }
    this.inspections.add(entry)
    try {
      const result = await run(controller.signal)
      controller.signal.throwIfAborted()
      return result
    } catch (error) {
      if (controller.signal.aborted)
        throw new Problem(
          409,
          controller.signal.reason === 'upstream'
            ? '上游或模型配置已变更，操作已中断'
            : '账号已移除，操作已中断',
        )
      throw error
    } finally {
      this.inspections.delete(entry)
    }
  }

  private async probe({
    owner,
    signal,
    route,
    token,
    model,
    name,
    target,
    validate,
  }: AccountProbe) {
    const chat = target.protocol === 'chat_completions'
    const path = chat ? '/chat/completions' : '/responses'
    const trace: Trace = {
      key: { owner, name: '接入质检', id: 'probe' },
      line: { id: route.id },
      accountName: name,
      channelId: target.channelId,
      channelName: target.channelName,
      upstreamId: target.upstreamId,
      model,
      task: '模型质检',
      endpoint: '/v1' + path,
      ip: '服务端',
      strength: '默认',
      variant: false,
      stream: false,
      start: Date.now(),
    }
    const code = 'ready-' + id().slice(0, 8)
    const payload = {
      model,
      input: 'Reply with exactly this string and no other text: ' + code,
      store: false,
      max_output_tokens: 256,
    }
    const body = Buffer.from(JSON.stringify(chat ? chatRequest(payload) : payload))
    let data: unknown
    let status = 502
    let lease
    try {
      lease = await this.egress.acquire(storedLine(this.db, route), { signal })
      validate()
      signal?.throwIfAborted()
      trace.line = { id: route.id }
      trace.start = Date.now()
      const up = await through(this.config, lease, target.url + path, {
        token,
        body,
        signal,
      })
      const reply = await readUpstream(up)
      data = chat ? chatResult(reply.data, model) : reply.data
      const complete = z.object({ status: z.literal('completed') }).safeParse(data).success
      requireThat(
        complete && textContent(data).includes(code),
        422,
        '模型未完成本次质检，请核对所选模型与额度',
      )
      status = 200
      return limitsFrom(up.headers, model)
    } catch (e) {
      status = signal?.aborted ? 499 : e instanceof Problem ? e.status : 502
      throw e
    } finally {
      lease?.release()
      measure(this.db, this.config, trace, status, data)
    }
  }

  private async refresh(account: SavedAccount, check: boolean, signal?: AbortSignal) {
    const { owner, id: accountId } = account
    const target = this.accountTarget(owner, account.channelId)
    const validate = () => {
      const current = accountById(this.db, owner, accountId)
      requireThat(current.sealed === account.sealed, 409, '授权已变化，请重新质检')
      this.accountTarget(owner, current.channelId, target)
      return current
    }
    const route = routedLine(this.db, owner, account)
    const token = upstreamKey(this.db, account)
    let traceStart = false
    let lease
    try {
      lease = await this.egress.acquire(storedLine(this.db, route), { signal })
      validate()
      traceStart = true
      const models = await queryModels(this.config, lease, token, target.url, signal)
      lease.release()
      lease = undefined
      const current = validate()
      if (check) {
        requireThat(
          models.includes(account.probeModel),
          422,
          '原质检模型已不可用，请重新授权并指定可用模型',
        )
        const sample = await this.probe({
          owner,
          signal,
          route: routedLine(this.db, owner, current),
          token,
          model: account.probeModel,
          name: current.name,
          target,
          validate,
        })
        validate()
        saveLimits(this.db, account, sample)
      }
      this.db.run(
        `UPDATE accounts SET models=?,status=?,reason='',cooldown=0,checkedAt=? WHERE owner=? AND id=? AND sealed=? AND status=? AND cooldown=? AND channelId=?`,
        JSON.stringify(models),
        check ? '正常' : account.status,
        check ? Date.now() : account.checkedAt,
        owner,
        accountId,
        account.sealed,
        account.status,
        account.cooldown,
        account.channelId,
      )
      return { models }
    } catch (e) {
      if (signal?.aborted) throw e
      const failure = e instanceof Problem ? e : new Problem(502, '上游连接失败')
      if (failure.status === 409) throw failure
      // 仅在真正连向上游后返回的 401/403 才标记为掉授权；代理策略 403/503 不误判。
      const lost = traceStart && [401, 403].includes(failure.status)
      const transient = !check && (failure.status === 429 || failure.status >= 500)
      this.db.run(
        'UPDATE accounts SET status=?,reason=?,cooldown=? WHERE owner=? AND id=? AND sealed=? AND status=? AND cooldown=? AND channelId=?',
        lost ? '掉授权' : transient ? account.status : '待处理',
        failure.message,
        transient ? Date.now() + retryDelay(undefined, failure.status) : 0,
        owner,
        accountId,
        account.sealed,
        account.status,
        account.cooldown,
        account.channelId,
      )
      throw failure
    } finally {
      lease?.release()
    }
  }

  private async createAccount(owner: string, body: unknown) {
    const input = z
      .strictObject({
        ...confirm.shape,
        ticket: idField,
        name: nameField,
        model: modelField,
        plan: z.enum(plans).default('API'),
        channelId: channelIdField.optional(),
        replace: idField.optional(),
      })
      .parse(body)
    const cached = this.lookup(owner, input.ticket)
    requireThat(cached.kind === 'account', 400, '授权结果无效')
    const { models, lineId, token } = cached
    const channelId = input.channelId ?? cached.target.channelId
    requireThat(channelId === cached.target.channelId, 409, '渠道与授权结果不一致，请重新授权')
    requireThat(
      !cached.replace || cached.replace.id === input.replace,
      409,
      '重授权账号与授权结果不一致',
    )
    requireThat(models.includes(input.model), 400, '请从授权账号的模型目录选择质检模型')
    const line = lineById(this.db, owner, lineId)
    const accountId = input.replace ?? id()
    const replace =
      cached.replace ?? (input.replace ? accountById(this.db, owner, accountId) : undefined)
    const fingerprint = digest(token)
    const validate = () => {
      lineById(this.db, owner, lineId)
      if (replace) {
        const current = accountById(this.db, owner, accountId)
        requireThat(current.channelId === channelId, 409, '重新授权不能更改账号渠道')
        requireThat(replace.sealed === current.sealed, 409, '账号授权已变化，请重新授权')
      } else requireResourceSlot(this.db, owner, 'accounts')
      requireThat(
        !this.db.one(
          'SELECT 1 FROM accounts WHERE owner=? AND id<>? AND (fingerprint=? OR name=?)',
          owner,
          accountId,
          fingerprint,
          input.name,
        ),
        409,
        '该凭据或账号名称已存在',
      )
      return this.accountTarget(owner, channelId, cached.target)
    }
    const target = validate()
    this.tickets.delete(input.ticket)
    const sample = await this.inspect(
      owner,
      replace?.id,
      target.upstreamId,
      (signal) =>
        this.probe({
          owner,
          signal,
          route: line,
          token,
          model: input.model,
          name: input.name,
          target,
          validate,
        }),
      input.model,
    )
    this.db.atomic(() => {
      validate()
      const secret = this.db.seal('account:' + owner + ':' + accountId, token)
      this.db.run(
        `INSERT INTO accounts(id,owner,name,lineId,plan,status,models,probeModel,checkedAt,sealed,fingerprint,channelId)
        VALUES(?,?,?,?,?,'正常',?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name,lineId=excluded.lineId,plan=excluded.plan,
        backupLineId=NULL,backupExitIp=NULL,policy='primary',
        status='正常',models=excluded.models,probeModel=excluded.probeModel,checkedAt=excluded.checkedAt,
        sealed=excluded.sealed,fingerprint=excluded.fingerprint,reason='',cooldown=0 WHERE owner=excluded.owner AND channelId=excluded.channelId`,
        accountId,
        owner,
        input.name,
        lineId,
        input.plan,
        JSON.stringify(models),
        input.model,
        Date.now(),
        secret,
        fingerprint,
        channelId,
      )
      if (input.replace) {
        this.db.run('DELETE FROM bindings WHERE owner=? AND accountId=?', owner, accountId)
        this.db.run('DELETE FROM rate_samples WHERE accountId=?', accountId)
      }
      saveLimits(this.db, { id: accountId, owner, sealed: secret }, sample)
      this.db.run('UPDATE users SET activated=1 WHERE id=?', owner)
    })
    return { id: accountId }
  }

  async account(owner: string, path: string, body: unknown) {
    const db = this.db
    if (path === '/api/accounts/discover') {
      this.limiter.allow('auth:' + owner, 12)
      const { lineId, token, channelId, replace } = discover.parse(body)
      const current = replace ? accountById(db, owner, replace) : undefined
      const target = this.accountTarget(
        owner,
        channelId ?? current?.channelId ?? defaultChannelId('api'),
      )
      requireThat(
        !current || current.channelId === target.channelId,
        409,
        '重新授权不能更改账号渠道',
      )
      const known = db.one<{ id: string; channelId: string }>(
        'SELECT id,channelId FROM accounts WHERE owner=? AND fingerprint=?',
        owner,
        digest(token),
      )
      requireThat(!known || known.channelId === target.channelId, 409, '该凭据已绑定其他渠道')
      const accountId = current?.id ?? known?.id
      const models = await this.inspect(owner, accountId, target.upstreamId, async (signal) => {
        const lease = await this.egress.acquire(storedLine(db, lineById(db, owner, lineId)), {
          signal,
        })
        try {
          this.accountTarget(owner, target.channelId, target)
          return await queryModels(this.config, lease, token, target.url, signal)
        } finally {
          lease.release()
        }
      })
      this.accountTarget(owner, target.channelId, target)
      const allowed = models.filter(directories(db)(target.upstreamId).native)
      requireThat(allowed.length, 422, '账号目录中的模型均已停用，请联系管理员')
      const ticket = id()
      this.tickets.set(ticket, {
        kind: 'account',
        owner,
        expires: Date.now() + 300000,
        lineId,
        token,
        models,
        target,
        accountId,
        replace: current && { id: current.id, sealed: current.sealed },
      })
      return { ticket, models: allowed }
    }
    if (path === '/api/accounts/create') return this.createAccount(owner, body)
    if (path === '/api/accounts/catalog') {
      this.limiter.allow('catalog:' + owner, 10)
      const paused = pausedUpstreams(db)
      const list = accounts(db, owner).flatMap((account) => {
        if (account.status !== '正常' || account.cooldown > Date.now()) return []
        const channel = apiChannel(db, owner, account.channelId)
        return channel.enabled && !paused.has(channel.upstreamId)
          ? [{ account, upstreamId: channel.upstreamId }]
          : []
      })
      const results = await Promise.allSettled(
        list.map(({ account, upstreamId }) =>
          this.inspect(owner, account.id, upstreamId, (signal) =>
            this.refresh(account, false, signal),
          ),
        ),
      )
      return { failed: results.filter((r) => r.status === 'rejected').length }
    }
    const input = ref.parse(body)
    const account = accountById(db, owner, input.id)
    if (path === '/api/accounts/edit') {
      const info = z
        .object({
          name: nameField,
          plan: z.enum(plans),
          expires: z.union([z.literal(''), z.iso.date()]),
        })
        .parse(body)
      db.atomic(() => {
        db.run(
          'UPDATE accounts SET name=?,plan=? WHERE owner=? AND id=?',
          info.name,
          info.plan,
          owner,
          account.id,
        )
        db.run('INSERT OR REPLACE INTO account_notes VALUES(?,?)', account.id, info.expires)
      })
      return {}
    }
    if (path === '/api/accounts/delete') {
      db.atomic(() => {
        db.run('DELETE FROM bindings WHERE owner=? AND accountId=?', owner, account.id)
        db.run('DELETE FROM accounts WHERE owner=? AND id=?', owner, account.id)
      })
      this.traffic.stopAccount(owner, 'api', account.id)
      for (const job of this.inspections)
        if (job.owner === owner && job.accountId === account.id) job.controller.abort()
      for (const [ticket, item] of this.tickets)
        if (item.kind === 'account' && item.owner === owner && item.accountId === account.id)
          this.tickets.delete(ticket)
      return {}
    }
    if (path === '/api/accounts/pause') {
      requireThat(account.status === '正常', 409, '当前账号未参与调度')
      db.run("UPDATE accounts SET status='已暂停' WHERE owner=? AND id=?", owner, account.id)
      return {}
    }
    if (path === '/api/accounts/resume') {
      requireThat(account.status === '已暂停', 409, '请重新质检或重新授权')
      routedLine(db, owner, account)
      db.run("UPDATE accounts SET status='正常' WHERE owner=? AND id=?", owner, account.id)
      return {}
    }
    if (path === '/api/accounts/check') {
      confirm.parse(body)
      requireThat(account.cooldown <= Date.now(), 429, '请等待冷却结束后再重新质检')
      this.limiter.allow('test:' + owner, 10)
      return this.inspect(
        owner,
        account.id,
        apiChannel(db, owner, account.channelId).upstreamId,
        (signal) => this.refresh(account, true, signal),
        account.probeModel,
      )
    }
    throw new Problem(404, '未找到账号操作')
  }

  keys(owner: string, path: string, body: unknown, local: boolean) {
    const db = this.db
    if (path === '/api/keys/create') {
      const {
        name,
        scope,
        confirm,
        channelIds: requested,
        models,
        maxConcurrency,
      } = z
        .strictObject({
          name: nameField,
          scope: z.enum(['api', 'chatgpt']).default('api'),
          confirm: z.literal(true).optional(),
          channelIds: keyPermissions.shape.channelIds.optional(),
          models: keyPermissions.shape.models.default([]),
          maxConcurrency: keyPermissions.shape.maxConcurrency.default(0),
        })
        .parse(body)
      if (scope === 'chatgpt') {
        requireThat(local, 403, '套餐密钥仅供本人在本机使用')
        requireThat(confirm, 400, '请明确确认使用 ChatGPT 套餐额度')
      }
      const channelIds = requested ?? [defaultChannelId(scope)]
      return db.atomic(() => {
        validateGrants(db, owner, scope, channelIds)
        requireResourceSlot(db, owner, 'keys')
        const keyId = id()
        const value = 'rp-' + random()
        db.run(
          'INSERT INTO keys(id,owner,name,active,createdAt,hint,hash,sealed,scope,channelIds,models,maxConcurrency) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
          keyId,
          owner,
          name,
          1,
          Date.now(),
          value.slice(-5),
          digest(value),
          db.seal('key:' + owner + ':' + keyId, value),
          scope,
          JSON.stringify(channelIds),
          JSON.stringify(models),
          maxConcurrency,
        )
        return { id: keyId, value }
      })
    }
    const { id: keyId } = ref.parse(body)
    const key = keyById(db, owner, keyId)
    if (
      key.scope === 'chatgpt' &&
      ['/api/keys/reveal', '/api/keys/enable', '/api/keys/permissions'].includes(path)
    )
      requireThat(local, 403, '套餐密钥仅供本人在本机使用')
    if (path === '/api/keys/permissions') {
      const { channelIds, models, maxConcurrency } = keyPermissions
        .extend({ id: idField, confirm: z.literal(true) })
        .parse(body)
      validateGrants(db, owner, key.scope, channelIds, key.channelIds)
      db.run(
        'UPDATE keys SET channelIds=?,models=?,maxConcurrency=? WHERE owner=? AND id=?',
        JSON.stringify(channelIds),
        JSON.stringify(models),
        maxConcurrency,
        owner,
        keyId,
      )
      this.traffic.stopKey(keyId)
      return {}
    }
    if (path === '/api/keys/reveal') {
      this.limiter.allow('reveal:' + owner, 30)
      requireThat(key.active, 409, '已停用的密钥不可导出')
      return { value: db.open('key:' + owner + ':' + keyId, key.sealed) }
    }
    if (path === '/api/keys/enable') {
      db.run('UPDATE keys SET active=1 WHERE owner=? AND id=?', owner, keyId)
    } else {
      requireThat(['/api/keys/disable', '/api/keys/delete'].includes(path), 404, '未找到密钥操作')
      db.atomic(() => {
        db.run('DELETE FROM jobs WHERE owner=? AND keyId=?', owner, keyId)
        if (path === '/api/keys/delete')
          db.run('DELETE FROM keys WHERE owner=? AND id=?', owner, keyId)
        else db.run('UPDATE keys SET active=0 WHERE owner=? AND id=?', owner, keyId)
      })
      this.traffic.stopKey(keyId)
    }
    return {}
  }
}
