import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import { react, watch } from './community.ts'
import { ChatGPT } from './chatgpt/router.ts'
import type { CodexProvider } from './chatgpt/codex.ts'
import type { PlanFetch } from './chatgpt/oauth.ts'
import { getSid, Auth } from './auth.ts'
import { createMailer, type MailSender } from './mail.ts'
import { due, testAction } from './benchmark.ts'
import { type Config, Problem, requireThat, hour } from './config.ts'
import { Gateway } from './gateway.ts'
import { pruneDiagnostics } from './gateway-diagnostics.ts'
import { json, readJson, validateHost, planAccess, secureCookie } from './http.ts'
import { allStoredLines, publicState } from './repository.ts'
import { createEgressRuntime } from './proxy/runtime.ts'
import { Resources } from './resources.ts'
import { setRoute } from './routes.ts'
import { Store } from './store.ts'
import { channelAction } from './channels.ts'
import { ChannelTraffic } from './channel-routing.ts'
import { channelState } from './channel-catalog.ts'
import { adminQuery } from './admin.ts'

type Next = () => void
export function router(
  config: Config,
  planNetwork?: PlanFetch,
  codex?: CodexProvider,
  mailer: MailSender = createMailer(config.smtp),
) {
  const db = new Store(config)
  const egress = createEgressRuntime(config)
  const caps = egress.capabilities()
  if (config.proxyCore?.external?.mode === 'config') {
    void egress.syncExternal?.(allStoredLines(db)).catch(() => {
      console.error('外置代理配置同步未完成，请检查代理配置目录权限或核心状态')
    })
  }
  const auth = new Auth(db, config, mailer)
  const traffic = new ChannelTraffic()
  const resources = new Resources(db, config, egress, traffic, mailer)
  const chatgpt = new ChatGPT(db, config, auth, resources, egress, traffic, planNetwork, codex)
  const gateway = new Gateway(db, config, chatgpt.pool, egress, traffic)
  const provider = new URL(config.upstream).host
  let jobs: Promise<void> | undefined
  const tick = () => {
    const now = Date.now()
    try {
      db.run('DELETE FROM sessions WHERE expires<=?', now)
      db.run('DELETE FROM results WHERE time<?', now - 24 * hour)
      db.run('DELETE FROM bindings WHERE time<?', now - 30 * 24 * hour)
      pruneDiagnostics(db, now)
      db.run(
        'DELETE FROM email_codes WHERE expires<=? OR (used=1 AND createdAt<=?)',
        now,
        now - 60000,
      )
    } catch {
      // 磁盘或数据库异常时仍需继续观测、清理内存中的授权状态。
      db.lastWriteFailure = now
      console.error('定时清理未完成，请检查磁盘和数据库状态')
    }
    resources.clean()
    egress.clean()
    chatgpt.authorization.clean()
    chatgpt.terminals.clean()
    auth.limiter.clean()
    for (const [key, item] of auth.pending) if (item.expires <= now) auth.pending.delete(key)
    for (const [key, at] of auth.resetCooldown)
      if (now - at >= 60000) auth.resetCooldown.delete(key)
    if (!jobs)
      jobs = due(gateway, now)
        .catch(() => console.error('定时测试未完成，请检查数据库状态'))
        .finally(() => {
          jobs = undefined
        })
    const health = resources.health
      .tick(now)
      .catch(() => console.error('线路健康检测未完成，请检查数据库状态'))
    return Promise.all([
      jobs,
      health,
      resources.alerts.tick(now),
      config.origin && !config.allowRemotePlan
        ? undefined
        : chatgpt.management
            .tick()
            .catch(() => console.error('管理额度同步未完成，请检查数据库状态')),
    ])
  }
  const timer = setInterval(tick, 30000)
  timer.unref()

  async function handle(req: IncomingMessage, res: ServerResponse, next: Next) {
    const path = req.url?.split('?')[0] ?? ''
    let decoded: string
    try {
      decoded = decodeURIComponent(path)
    } catch {
      res.writeHead(400).end()
      return
    }
    if (
      /\.md\/?$|\/(?:\.env(?:\.[^/]*)?|\.routerapi|\.git|master\.key|codex-sessions|auth\.json|workspace\.db(?:-wal|-shm)?)(\/|$)/i.test(
        decoded,
      ) ||
      decoded.startsWith('/__demo')
    ) {
      res.writeHead(404).end()
      return
    }
    if (!/^\/(?:api|v1)(?:\/|$)/.test(path)) {
      next()
      return
    }
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    try {
      const api = path.startsWith('/api/')
      const external = validateHost(config, req, api)
      const secure = secureCookie(config, external)
      if (!api) {
        await gateway.handle(req, res, path)
        return
      }
      if (path.startsWith('/api/chatgpt/')) {
        return await chatgpt.handle(auth.current(req)?.id, path, req, res, external)
      }
      if (req.method === 'GET' && path === '/api/session') {
        const user = auth.current(req)
        const params = new URL(req.url ?? path, 'http://localhost').searchParams
        const view = params.get('view')
        return json(
          res,
          user
            ? publicState(
                db,
                user,
                provider,
                {
                  history:
                    view === 'usage' || params.get('history') === 'all'
                      ? 'all'
                      : view
                        ? 'none'
                        : 'recent',
                  results: !view || view === 'tests',
                },
                channelState(
                  db,
                  config,
                  traffic,
                  user.id,
                  planAccess(config, req),
                  user.planPolicy,
                ),
                caps,
                mailer.enabled,
              )
            : { first: auth.first(), provider, smtp: mailer.enabled, workspace: null },
        )
      }
      requireThat(req.method === 'POST', 405, '请使用 POST')
      const hasModels = [
        '/api/channels/create',
        '/api/channels/edit',
        '/api/keys/create',
        '/api/keys/permissions',
      ].includes(path)
      const input = await readJson(req, hasModels ? 64 * 1024 : undefined)
      if (path === '/api/auth/send-code') {
        return json(res, await auth.sendEmailCode(input, req))
      }
      if (path === '/api/password/reset') {
        return json(res, await auth.resetPassword(input, req))
      }
      if (['/api/login', '/api/register'].includes(path)) {
        return json(res, await auth.signIn(path, input, req, res, external, secure))
      }
      // 请求体可能分段到达，按完整读入后的会话校验资源和渠道权限。
      const user = auth.current(req)
      requireThat(user, 401, '登录已过期，请重新登录')
      const owner = user.id
      if (path.startsWith('/api/admin/')) {
        auth.limiter.allow('admin:' + owner, 120)
        return json(
          res,
          await adminQuery(db, user, path, input, traffic, resources, (password, code) =>
            auth.verifyAdmin(user, req, password, code),
          ),
        )
      }
      if (path === '/api/logout') {
        chatgpt.authorization.logout(getSid(req))
        chatgpt.management.cancel(getSid(req))
        chatgpt.terminals.disconnect(owner, getSid(req))
      }
      if (path === '/api/tutorial/watch') return json(res, watch(db, owner))
      if (path === '/api/releases/react') {
        auth.limiter.allow('reactions:' + owner, 60)
        return json(res, react(db, owner, input))
      }
      if (path.startsWith('/api/lines/'))
        return json(res, await resources.lines(owner, path, input))
      if (path === '/api/accounts/route')
        return json(
          res,
          await setRoute(
            db,
            owner,
            'api',
            input,
            (id) => resources.recheck(owner, id),
            () => !res.destroyed && auth.current(req)?.id === owner,
          ),
        )
      if (path.startsWith('/api/accounts/'))
        return json(res, await resources.account(owner, path, input))
      if (path.startsWith('/api/channels/')) {
        return json(
          res,
          channelAction(db, config, traffic, owner, path, input, planAccess(config, req)),
        )
      }
      if (path.startsWith('/api/keys/'))
        return json(res, resources.keys(owner, path, input, planAccess(config, req)))
      if (path.startsWith('/api/tests/')) {
        if (path !== '/api/tests/stop') auth.limiter.allow('tests:' + owner, 12)
        return json(
          res,
          await testAction(gateway, owner, path, input, (key, task) =>
            chatgpt.pool.benchmark(key, req, res, task),
          ),
        )
      }
      return json(res, await auth.manage(path, input, user, req, res, secure))
    } catch (e) {
      if (res.destroyed || res.writableEnded) return
      if (res.headersSent) {
        res.destroy()
        return
      }
      if (!req.complete) res.setHeader('Connection', 'close')
      const problem =
        e instanceof Problem
          ? e
          : e instanceof z.ZodError
            ? new Problem(400, '输入信息格式不正确，请检查必填项和字段长度')
            : e instanceof Error && e.message.includes('UNIQUE constraint')
              ? new Problem(409, '已有同名资源，请更换名称')
              : new Problem(500, '服务内部错误')
      json(
        res,
        {
          error: {
            type: problem.status === 401 ? 'authentication_error' : 'request_error',
            message: problem.message,
          },
        },
        problem.status,
      )
    }
  }
  return {
    handle,
    tick,
    close: async () => {
      clearInterval(timer)
      traffic.close()
      await resources.alerts.close()
      await Promise.all([
        resources.health.close(),
        resources.monitor.close(),
        chatgpt.close(),
        jobs,
      ])
      await egress.close()
      db.close()
    },
  }
}
