import { randomInt } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type ServerResponse } from 'node:http'
import { Problem, requireThat } from '../config.ts'
import { id } from '../store.ts'
import { prepare, readCallback, type Credentials } from './oauth.ts'

const sensitiveHeaders = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
}
export function redirect(res: ServerResponse, location: string) {
  res.writeHead(303, { ...sensitiveHeaders, Location: location }).end()
}
function reject(res: ServerResponse) {
  res
    .writeHead(400, { ...sensitiveHeaders, 'Content-Type': 'text/plain; charset=utf-8' })
    .end('此授权回调无效或已过期。请返回 RouterAPI 重新连接。')
}

// 代理浏览器可以和工作空间使用不同的会话。只返回固定说明，不将授权结果带回地址栏。
export function received(res: ServerResponse) {
  const nonce = id()
  res.writeHead(200, {
    ...sensitiveHeaders,
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy':
      sensitiveHeaders['Content-Security-Policy'] + "; style-src 'nonce-" + nonce + "'",
  }).end(`<!doctype html>
    <html lang="zh-CN">
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <title>返回 RouterAPI</title>
      <style nonce="${nonce}">
        :root {color-scheme:light dark;font:14px/1.7 system-ui,sans-serif}
        body {margin:0;display:grid;place-items:center;min-height:100dvh;background:light-dark(#f8fafc,#090e16);color:light-dark(#475569,#a0afc3)}
        main {width:min(420px,82%);padding:clamp(20px,5vw,36px);box-sizing:border-box;border:1px solid light-dark(#dfe7f1,#27344b);border-radius:20px;background:light-dark(white,#111827);box-shadow:0 12px 45px #0f172a0a}
        strong {color:light-dark(#047857,#34d399);font-weight:700}
        h1 {margin:16px 0 8px;font-size:22px;color:light-dark(#0f172a,#f8fafc)}
        p {margin:0}
        small {display:block;margin-top:20px;padding-top:16px;border-top:1px solid light-dark(#edf2f7,#27344b);font-size:13px}
      </style>
      <main>
        <strong>RouterAPI</strong>
        <h1>已收到回调，请返回 RouterAPI</h1>
        <p>主授权需要单独核验。请在发起连接的窗口查看结果，必要时点击「刷新进度」。核验通过后，请核对账号再保存。</p>
        <small>可以关闭此标签页，无需复制地址栏、验证码或令牌。</small>
      </main>
    </html>`)
}

type Options = {
  origin: string
  hostId: string
  saved?: Credentials
  retryId?: string
  onResult?: (result: CallbackResult) => void
  consent: boolean
  active: () => boolean
  onError: () => void
}
export type CallbackResult = ReturnType<typeof readCallback> | 'invalid'
export type Loopback = Awaited<ReturnType<typeof listen>>
export type ManualOptions = {
  hostId: string
  saved?: Credentials
  retryId?: string
  consent: boolean
  stripSavedTokens?: boolean
}
export function prepareManual(options: ManualOptions) {
  const port = 49152 + randomInt(16384)
  const redirectUri = 'http://127.0.0.1:' + port + '/auth/callback'
  const saved =
    options.stripSavedTokens && options.saved ? { ...options.saved, tokens: null } : options.saved
  const attempt = prepare(options.hostId, redirectUri, saved, options.retryId)
  if (options.consent) attempt.url.searchParams.set('prompt', 'consent')
  let handled = false
  return {
    url: attempt.url.href,
    attempt,
    parse(rawUrl: string): CallbackResult {
      requireThat(!handled, 409, '该授权链接已处理，请重新生成')
      const parsed = URL.parse(rawUrl.trim())
      requireThat(
        parsed &&
          !parsed.username &&
          !parsed.password &&
          !parsed.hash &&
          parsed.origin + parsed.pathname === attempt.redirectUri &&
          parsed.search.length > 1,
        400,
        '回调地址格式不匹配，请完整复制浏览器跳转后的 http://127.0.0.1 回调链接',
      )
      const result = readCallback(parsed.searchParams, attempt)
      handled = true
      return result
    },
  }
}
export type ManualFlow = ReturnType<typeof prepareManual>

export async function listen(options: Options) {
  const { active, onResult, origin, saved } = options
  const ticket = id()
  let started = false
  let handled = false
  let finish: { ticket: string; result: CallbackResult } | undefined
  const server = createServer({ requestTimeout: 10000, headersTimeout: 10000 })
  const close = () => {
    server.close()
    server.closeAllConnections()
  }
  server.maxConnections = 10
  server.listen(0, '127.0.0.1')
  try {
    await once(server, 'listening')
    const address = server.address()
    requireThat(address && typeof address !== 'string', 503, '无法监听本机回调端口')
    requireThat(active(), 409, '登录状态已变更，请重试')
    const base = 'http://127.0.0.1:' + address.port
    const start = '/auth/start?ticket=' + ticket
    const attempt = prepare(
      options.hostId,
      base + '/auth/callback',
      // 不把旧身份令牌带到另一个浏览器。已签发的客户端 ID 仍绑定原工作区。
      onResult && saved ? { ...saved, tokens: null } : saved,
      options.retryId,
    )
    if (options.consent) attempt.url.searchParams.set('prompt', 'consent')
    function launch(res: ServerResponse) {
      started = true
      redirect(res, attempt.url.href)
    }
    server.on('error', options.onError)
    server.on('request', (req, res) => {
      if (
        !active() ||
        handled ||
        req.method !== 'GET' ||
        req.socket.remoteAddress !== '127.0.0.1' ||
        req.headers.host !== '127.0.0.1:' + address.port
      )
        return reject(res)
      if (onResult && !started && req.url === start) return launch(res)
      if (!started || !req.url?.startsWith('/auth/callback?')) return reject(res)
      const params = new URLSearchParams(req.url.slice(req.url.indexOf('?') + 1))
      if (params.getAll('state').length !== 1 || params.get('state') !== attempt.state)
        return reject(res)
      handled = true
      let result: CallbackResult
      try {
        result = readCallback(params, attempt)
      } catch {
        result = 'invalid'
      }
      server.close()
      if (onResult) {
        redirect(res, origin + '/api/chatgpt/received')
        onResult(result)
      } else {
        finish = { ticket: id(), result }
        redirect(res, origin + '/api/chatgpt/finish?ticket=' + finish.ticket)
      }
    })
    return {
      ticket,
      url: base + start,
      attempt,
      close,
      started: () => started,
      open(value: string, res: ServerResponse) {
        if (onResult || !active() || started || value !== ticket) return false
        launch(res)
        return true
      },
      take(value: string) {
        if (!finish || value !== finish.ticket) return undefined
        const { result } = finish
        finish = undefined
        return result
      },
    }
  } catch (error) {
    close()
    if (error instanceof Problem) throw error
    throw new Problem(503, '无法启动本机回调，请检查端口权限后重试')
  }
}
