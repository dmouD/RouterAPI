import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { createServer as createTLS } from 'node:https'
import { createServer, type RequestListener, type ServerResponse } from 'node:http'
import { connect, createServer as proxy, type Server, type Socket } from 'node:net'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { codexFixture } from './codex-fixture.ts'
import { planFixture, planHosts } from './plan-fixture.ts'
import { router } from '../../server/app.ts'
import { settings } from '../../server/config.ts'
import type { MailSender } from '../../server/mail.ts'
import { staticFiles } from '../../server/static.ts'

const connections = new WeakMap<Server, Set<Socket>>()
async function listen(server: Server, port = 0) {
  const sockets = new Set<Socket>()
  connections.set(server, sockets)
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('测试服务未启动')
  return address.port
}
async function stop(server: Server) {
  const closed = once(server, 'close')
  server.close()
  for (const socket of connections.get(server) ?? []) socket.destroy()
  await closed
}

const chatBody = z.object({
  model: z.string(),
  messages: z.array(z.object({ role: z.string(), content: z.string() })).min(1),
  max_tokens: z.number().int().positive().optional(),
  stream: z.boolean().optional(),
  stream_options: z.object({ include_usage: z.literal(true) }).optional(),
  input: z.never().optional(),
  max_output_tokens: z.never().optional(),
})

function serveChat(res: ServerResponse, raw: unknown, wrong: boolean) {
  const request = chatBody.safeParse(raw)
  const input = request.data
  const last = input?.messages.at(-1)
  const code = last?.content.match(/ready-\w+/)?.[0]
  if (
    !input ||
    last?.role !== 'user' ||
    (code && input.max_tokens !== 256) ||
    (input.stream && !input.stream_options?.include_usage)
  ) {
    res.writeHead(400, { 'Content-Type': 'application/json' })
    res.end('{}')
    return
  }
  if (last.content === 'fixture-auth-envelope') {
    const raw = JSON.stringify({
      error: { code: 'invalid_api_key', message: 'fixture-sensitive-detail' },
    })
    res.writeHead(200, { 'Content-Type': input.stream ? 'text/event-stream' : 'application/json' })
    res.end(input.stream ? 'data: ' + raw + '\n\n' : raw)
    return
  }
  const finish =
    last.content === 'fixture-length'
      ? 'length'
      : last.content === 'fixture-filter'
        ? 'content_filter'
        : 'stop'
  const meta = {
    id: 'chatcmpl-' + randomUUID(),
    model: input.model,
    created: Math.floor(Date.now() / 1000),
  }
  const usage = {
    prompt_tokens: 13,
    completion_tokens: 7,
    total_tokens: 20,
    prompt_tokens_details: { cached_tokens: 5 },
  }
  if (!input.stream) {
    const message = { role: 'assistant', content: wrong ? 'wrong' : (code ?? '兼容协议测试输出') }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify({
        ...meta,
        object: 'chat.completion',
        choices: [{ index: 0, message, finish_reason: finish }],
        usage,
      }),
    )
    return
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  const chunk = (delta?: object, finishReason: string | null = null, includeUsage = !delta) =>
    'data: ' +
    JSON.stringify({
      ...meta,
      object: 'chat.completion.chunk',
      choices: delta ? [{ index: 0, delta, finish_reason: finishReason }] : [],
      usage: includeUsage ? usage : null,
    }) +
    '\r\n\r\n'
  if (last.content === 'stall-after-usage') {
    res.write(chunk({ role: 'assistant', content: '已返回用量' }, 'stop', true))
    return
  }
  if (last.content === 'tool-null-delta') {
    res.write(
      chunk({
        role: 'assistant',
        tool_calls: [
          {
            index: 0,
            id: 'demo',
            type: 'function',
            function: { name: 'lookup', arguments: '{"n":' },
          },
        ],
      }),
    )
    res.write(
      chunk({
        role: null,
        tool_calls: [{ index: 0, id: null, type: null, function: { name: null, arguments: '1}' } }],
      }),
    )
    res.end(chunk({}, 'tool_calls') + chunk() + 'data: [DONE]\n\n')
    return
  }
  res.write(chunk({ role: 'assistant', content: '你' }))
  if (last.content === 'cut') {
    res.end()
    return
  }
  const end =
    chunk({ content: '好' }) +
    chunk({}, finish) +
    chunk() +
    (last.content === 'cut-after-usage' ? '' : 'data: [DONE]\n\n')
  res.write(end.slice(0, 29))
  setTimeout(() => res.end(end.slice(29)), 20)
}

export async function fixture(
  port = 0,
  {
    secondUpstream = false,
    secondaryBasePath = '/gateway/v1',
    mailer,
    serveUI = false,
  }: {
    secondUpstream?: boolean
    secondaryBasePath?: string
    mailer?: MailSender
    serveUI?: boolean
  } = {},
) {
  const hosts = ['upstream.test', 'exit.test', ...planHosts]
  if (secondUpstream) hosts.push('new-api.test')
  const dir = mkdtempSync(join(tmpdir(), 'routerapi-test-'))
  const cert = join(dir, 'test.crt')
  const key = join(dir, 'test.key')
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      key,
      '-out',
      cert,
      '-days',
      '1',
      '-subj',
      '/CN=upstream.test',
      '-addext',
      'subjectAltName=' + hosts.map((host) => 'DNS:' + host).join(','),
    ],
    { stdio: 'ignore' },
  )
  const tls = { key: readFileSync(key), cert: readFileSync(cert) }
  const calls: { url: string; identity: string }[] = []
  const secondaryCalls: typeof calls = []
  const targets: string[] = []
  const planRoutes: number[] = []
  const apiRoutes: number[] = []
  const requestedModels: string[] = []
  const failures = new Map<string, number>()
  // 由测试显式放行响应，或等待网关主动断开。无需依赖机器速度模拟并发操作。
  const holds = new Map<string, Set<() => void>>()
  function hold(path: string) {
    const waiting = new Set<() => void>()
    holds.set(path, waiting)
    return {
      waiting,
      release() {
        holds.delete(path)
        for (const resume of waiting) resume()
      },
    }
  }
  async function waitForRelease(path: string, res: ServerResponse) {
    const waiting = holds.get(path)
    if (!waiting || res.destroyed) return
    await new Promise<void>((resolve) => {
      const resume = () => {
        waiting.delete(resume)
        res.off('close', resume)
        resolve()
      }
      waiting.add(resume)
      res.once('close', resume)
    })
  }
  const exit = {
    ip: '203.0.113.37',
    country_code: 'us',
    wait: undefined as Promise<void> | undefined,
  }
  const plan = planFixture()
  const serve: RequestListener = async (req, res) => {
    if (planHosts.includes(req.headers.host?.replace(/:443$/, '') ?? '')) {
      await plan.serve(req, res).catch(() => res.destroy())
      return
    }
    const identity = req.headers.authorization?.slice(7) ?? ''
    const isSecondary = req.headers.host?.replace(/:443$/, '') === 'new-api.test'
    const log = isSecondary ? secondaryCalls : calls
    log.push({ url: req.url ?? '', identity })
    const reply = (data: unknown, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(data))
    }
    if (req.url === '/ip') {
      const { ip, country_code, wait } = exit
      await wait
      return reply({ ip, country_code })
    }
    if (!identity && req.url === '/public/models') {
      await waitForRelease(req.url, res)
      if (!res.destroyed)
        return reply({ data: [{ id: 'shown' }, { id: 'shown' }, { id: 'bad id' }] })
      return
    }
    if (!identity && req.url === '/redirect/models') {
      res.writeHead(302, { Location: 'https://upstream.test/public/models' })
      return res.end()
    }
    if (!identity.startsWith('fixture-')) return reply({ error: 'denied' }, 401)
    if (failures.get(identity) === 429) res.setHeader('Retry-After', '120')
    if (failures.has(identity))
      return reply({ error: 'provider-private-detail' }, failures.get(identity))
    if (isSecondary && !req.url?.startsWith(secondaryBasePath + '/')) return reply({}, 404)
    const url = isSecondary ? '/v1' + req.url?.slice(secondaryBasePath.length) : (req.url ?? '')
    if (url === '/v1/models') {
      await waitForRelease(url, res)
      if (res.destroyed) return
      return reply({
        data: [{ id: 'test-model' }, { id: isSecondary ? 'new-model' : 'other-model' }],
      })
    }
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    const input = JSON.parse(Buffer.concat(chunks).toString())
    if (typeof input.model === 'string') requestedModels.push(input.model)
    res.setHeader('x-ratelimit-limit-requests', '60')
    res.setHeader('x-ratelimit-remaining-requests', '38')
    res.setHeader('x-ratelimit-limit-tokens', '12000')
    res.setHeader('x-ratelimit-remaining-tokens', '9500')
    res.setHeader('x-ratelimit-reset-tokens', '31s')
    if (url === '/v1/chat/completions') return serveChat(res, input, identity.endsWith('bad'))
    const text = String(input.input)
    const message = identity.endsWith('bad')
      ? 'wrong'
      : (text.match(/ready-\w+/)?.[0] ?? 'test output: ' + text)
    const response = {
      id: text === 'same-response-id' ? 'resp_collision' : 'resp_' + randomUUID(),
      object: url === '/v1/responses/compact' ? 'response.compaction' : 'response',
      model: input.model,
      status: 'completed',
      created_at: Math.floor(Date.now() / 1000),
      output: [
        {
          type: 'message',
          id: 'msg_' + randomUUID(),
          role: 'assistant',
          status: 'completed',
          content: [
            { type: 'output_text', text: input.stream ? '你好' : message, annotations: [] },
          ],
        },
      ],
      usage: {
        input_tokens: 12,
        output_tokens: 5,
        total_tokens: 17,
        input_tokens_details: { cached_tokens: 3 },
      },
    }
    if (text === 'invalid') return reply({ error: 'incorrect' })
    if (text === 'fixture-auth-envelope')
      return reply({ error: { code: 'invalid_api_key', message: 'fixture-sensitive-detail' } })
    if (text === 'fixture-quota-envelope') return reply({ error: { code: 'insufficient_quota' } })
    if (text === 'fixture-failed-json')
      return reply({ ...response, status: 'failed', error: { status: 403 } })
    if (text === 'fixture-length')
      return reply({
        ...response,
        status: 'incomplete',
        incomplete_details: { reason: 'max_output_tokens' },
      })
    if (text === 'missing-tokens') return reply({ ...response, usage: {} })
    if (text === 'zero-tokens')
      return reply({ ...response, usage: { input_tokens: 0, output_tokens: 0 } })
    if (!input.stream) {
      await waitForRelease(url, res)
      if (res.destroyed) return
      return reply(response)
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    if (
      text === 'fixture-denied-frame' ||
      text === 'fixture-failed-frame' ||
      text === 'fixture-text-only'
    ) {
      const frame =
        text === 'fixture-denied-frame'
          ? { type: 'error', status: 401, message: 'fixture-sensitive-detail' }
          : {
              type: 'response.failed',
              response: {
                status: 'failed',
                error:
                  text === 'fixture-failed-frame'
                    ? { code: 'invalid_api_key' }
                    : { message: 'invalid_api_key' },
              },
            }
      res.end('data: ' + JSON.stringify(frame) + '\n\n')
      return
    }
    if (text === 'metadata-only' || text === 'completed-only') {
      res.write(
        'data: {"type":"response.created"}\n\ndata: {"type":"response.output_text.delta","delta":""}\n\n',
      )
      res.end(
        'data: ' +
          JSON.stringify({
            type: 'response.completed',
            response: text === 'metadata-only' ? { ...response, output: [] } : response,
          }) +
          '\n\n',
      )
      return
    }
    if (text === 'alias-events') {
      res.write(
        ': heartbeat\r\nretry: 1000\r\n\r\nid: 14\r\nevent: response.created\r\ndata: ' +
          JSON.stringify({
            type: 'response.created',
            response: { model: input.model, metadata: { model: input.model } },
          }) +
          '\r\n\r\n',
      )
    }
    res.write(
      'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"你好"}\n\n',
    )
    if (text === 'stall') return
    await waitForRelease(url, res)
    if (res.destroyed) return
    if (text === 'incomplete') {
      res.end(
        'event: response.incomplete\ndata: ' +
          JSON.stringify({
            type: 'response.incomplete',
            response: { ...response, status: 'incomplete' },
          }) +
          '\n\n',
      )
      return
    }
    if (text === 'cut') {
      res.end()
      return
    }
    const end =
      'event: response.completed\r\ndata: ' +
      JSON.stringify({ type: 'response.completed', response }) +
      '\r\n\r\n'
    if (text === 'keep-open') {
      res.write(end)
      return
    }
    res.write(end.slice(0, 39))
    setTimeout(() => res.end(end.slice(39)), 20)
  }
  const upstream = createTLS(tls, serve)
  const upstreamPort = await listen(upstream)
  const secondary = secondUpstream ? createTLS(tls, serve) : undefined
  const secondaryPort = secondary ? await listen(secondary) : undefined

  // 只接受测试域名且只转到上面的本机 TLS 端口。校验 SOCKS5 用户认证和远端 DNS。
  const socks = proxy((socket) => {
    socket.on('error', () => socket.destroy())
    socket.once('data', (hello: Buffer) => {
      if (hello[0] !== 5 || !hello.subarray(2).includes(2)) {
        socket.destroy()
        return
      }
      socket.write(Buffer.from([5, 2]))
      socket.once('data', (auth: Buffer) => {
        const user = auth.subarray(2, 2 + auth[1]).toString()
        const password = auth.subarray(3 + auth[1]).toString()
        const route = ['test-user', 'test-second'].indexOf(user)
        if (route < 0 || password !== 'test-proxy') {
          socket.end(Buffer.from([1, 1]))
          return
        }
        socket.write(Buffer.from([1, 0]))
        socket.once('data', (request: Buffer) => {
          const target = request.subarray(5, 5 + request[4]).toString()
          if (
            request[3] !== 3 ||
            !hosts.includes(target) ||
            request.readUInt16BE(5 + request[4]) !== 443
          ) {
            socket.destroy()
            return
          }
          targets.push(target)
          if (planHosts.includes(target)) planRoutes.push(route + 1)
          if (target === 'upstream.test' || target === 'new-api.test') apiRoutes.push(route + 1)
          const targetPort = target === 'new-api.test' ? secondaryPort : upstreamPort
          if (!targetPort) return socket.destroy()
          const dest = connect(targetPort, '127.0.0.1', () => {
            socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]))
            socket.pipe(dest).pipe(socket)
          })
          dest.on('error', () => socket.destroy())
          socket.on('close', () => dest.destroy())
        })
      })
    })
  })
  const proxyPort = await listen(socks, port ? port + 1 : 0)
  const config = {
    ...settings({
      ROUTER_DATA_DIR: dir,
      ROUTER_UPSTREAM_BASE_URL: 'https://upstream.test/v1',
      ROUTER_UPSTREAMS: secondUpstream
        ? JSON.stringify([
            { id: 'new-api', name: 'New API', url: 'https://new-api.test' + secondaryBasePath },
          ])
        : undefined,
      ROUTER_CHECK_URL: 'https://exit.test/ip',
      ROUTER_TRUSTED_PROXIES: '127.0.0.1:' + proxyPort,
    }),
    ca: tls.cert.toString(),
    rates: { 'test-model': { input: 2, cached: 1, output: 8 } },
  }
  const codex = codexFixture()
  let app = router(config, plan.direct, codex.provider, mailer)
  const files = port || serveUI ? staticFiles() : undefined
  const server = createServer((req, res) => {
    // 浏览器测试会在本机拦截跳转，不与真实身份服务通信。
    if (port && req.url?.startsWith('/api/chatgpt/management/open?'))
      res.once('finish', () => {
        if (res.statusCode === 303) codex.stats.finish()
      })
    void app.handle(req, res, () => (files ? files(req, res) : res.writeHead(404).end()))
  })
  const base = 'http://127.0.0.1:' + (await listen(server, port))
  return {
    dir,
    base,
    config,
    calls,
    secondaryCalls,
    exit,
    failures,
    hold,
    targets,
    planRoutes,
    apiRoutes,
    requestedModels,
    proxyPort,
    plan: plan.stats,
    codex: codex.stats,
    tick: () => app.tick(),
    restart: async () => {
      await app.close()
      app = router(config, plan.direct, codex.provider, mailer)
    },
    close: async () => {
      await stop(server)
      await app.close()
      await stop(socks)
      await stop(upstream)
      if (secondary) await stop(secondary)
      rmSync(dir, { force: true, recursive: true })
    },
  }
}
