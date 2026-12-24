import { createInterface } from 'node:readline'
import { setTimeout as pause } from 'node:timers/promises'
import { z } from 'zod'
import { ApiError } from '../src/lib/api.ts'
import { catalog, readPlanStream, usageUrl, type Turn } from '../src/lib/chatgpt.ts'

const help = [
  'RouterAPI · 本机 ChatGPT 终端',
  '在项目目录运行 npm run chatgpt。先启动同一台电脑上的 RouterAPI。',
  '在 /chatgpt 页面点击「本机终端」，输入此终端显示的配对码。',
  '命令有 /models、/model 序号、/clear、/exit。每次发送都会使用所选 ChatGPT 套餐。',
  '可用 npm run chatgpt -- --port 5180 指定其他本机端口。',
].join('\n')
const approved = z.object({ ready: z.boolean() })
const pending = z.object({
  token: z.string().regex(/^[\w-]{43}$/),
  code: z.string().regex(/^\d{8}$/),
  expires: z.number(),
})
// 不让模型输出、上游名称或异常信息向终端注入控制序列。
const plain = (value: string) =>
  value.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '')
function write(text: string) {
  process.stdout.write(plain(text))
}

async function run() {
  const args = process.argv.slice(2)
  if (args.length && (args.length !== 2 || args[0] !== '--port')) throw new ApiError(400, help)
  const port = Number(args[1] ?? (process.env.PORT || 5173))
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new ApiError(400, '请检查 PORT 端口')
  const origin = 'http://127.0.0.1:' + port
  const controller = new AbortController()
  const stop = () => controller.abort()
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  let token = ''
  async function request(action: string, body: object = {}) {
    const res = await fetch(origin + '/api/chatgpt/terminal/' + action, {
      method: 'POST',
      body: JSON.stringify(body),
      redirect: 'error',
      cache: 'no-store',
      signal:
        action === 'close'
          ? AbortSignal.timeout(3000)
          : AbortSignal.any([
              controller.signal,
              AbortSignal.timeout(action === 'chat' ? 910000 : 30000),
            ]),
      headers: {
        'Content-Type': 'application/json',
        'X-RouterAPI': '1',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
    })
    if (!res.ok) {
      const failure = z
        .object({ error: z.object({ message: z.string() }) })
        .safeParse(await res.json().catch(() => null))
      throw new ApiError(
        res.status,
        failure.data?.error.message ?? '本机请求失败，HTTP ' + res.status,
      )
    }
    return res
  }
  let terminal: ReturnType<typeof createInterface> | undefined
  try {
    const pairing = pending.parse(await (await request('open')).json())
    token = pairing.token
    write(
      'RouterAPI · 本机 ChatGPT 终端\n在浏览器打开 ' +
        origin +
        '/chatgpt\n连接个人套餐后，点击「本机终端」并输入以下配对码。窄屏先展开「管理账号」。\n',
    )
    write('配对码 ' + pairing.code + '（5 分钟内有效，仅限本机，请勿分享）\n')
    while (!approved.parse(await (await request('status')).json()).ready) {
      if (Date.now() >= pairing.expires) throw new ApiError(401, '配对已过期，请重新运行命令')
      await pause(1200, undefined, { signal: controller.signal })
    }
    const loadModels = async () => catalog.parse(await (await request('models')).json()).models
    let list = await loadModels()
    let model = list[0]
    let turns: Turn[] = []
    let limited = false
    write('已配对。每条消息使用 ChatGPT 套餐。管理用量 ' + usageUrl + '\n')
    write('/models 查看模型   /model 序号 切换   /clear 清空对话   /exit 退出\n')
    terminal = createInterface({
      input: process.stdin,
      output: process.stdout,
      historySize: 0,
      terminal: !!process.stdin.isTTY,
    })
    terminal.on('SIGINT', stop)
    controller.signal.addEventListener('abort', () => terminal?.close(), { once: true })
    write('[' + model.name + '] > ')
    for await (const raw of terminal) {
      if (controller.signal.aborted) break
      const text = raw.trim()
      if (text === '/exit') break
      if (text === '/clear') {
        turns = []
        write('对话已清空。\n')
      } else if (text === '/models') {
        list = await loadModels()
        model = list.find((item) => item.slug === model.slug) ?? list[0]
        limited = false
        for (const [i, item] of list.entries())
          write(i + 1 + '. ' + item.name + (item.slug === model.slug ? '（当前）' : '') + '\n')
      } else if (text.startsWith('/model ')) {
        const selected = list[Number(text.slice(7)) - 1]
        if (selected) model = selected
        else write('请先用 /models 查看有效序号。\n')
      } else if (text.startsWith('/')) write(help + '\n')
      else if (text && limited) write('请先管理用量，再用 /models 重新检查。\n')
      else if (text && (turns.length >= 82 || text.length > 24000))
        write('消息或对话太长，请缩短消息或使用 /clear。\n')
      else if (text) {
        const input: Turn[] = [...turns, { role: 'user', content: text }]
        let answer = ''
        try {
          const res = await request('chat', { model: model.slug, input, confirm: true })
          await readPlanStream(res, controller.signal, (delta) => {
            answer += delta
            write(delta)
          })
          turns = [...input, { role: 'assistant', content: answer }]
          write('\n')
        } catch (e) {
          if (!(e instanceof ApiError) || e.status === 401) throw e
          limited = e.status === 429
          write('\n' + e.message + (limited ? ' ' + usageUrl : '') + '\n')
        }
      }
      write('[' + model.name + '] > ')
    }
  } catch (e) {
    if (!controller.signal.aborted) throw e
  } finally {
    terminal?.close()
    if (token) await request('close').catch(() => {})
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
  }
}

if (process.argv.includes('--help')) write(help + '\n')
else
  await run().catch((e) => {
    process.exitCode = 1
    process.stderr.write(
      plain(
        e instanceof ApiError ? e.message : '无法连接本机 RouterAPI。请先启动服务并检查端口。',
      ) + '\n',
    )
  })
