import { job, benchmarkNames, type Job } from '../src/lib/workspace.ts'
import { benchmarks } from '../src/lib/benchmarks.ts'
import { hour, Problem, requireThat } from './config.ts'
import { keyById, schedule, type APIKey, type JobRow } from './repository.ts'
import { textContent } from './meter.ts'
import type { Gateway } from './gateway.ts'
import { id } from './store.ts'
import { observeGateway, type GatewayDiagnostic } from './gateway-diagnostics.ts'
import { permittedChannels } from './channels.ts'

type RunPlan = (key: APIKey, task: Job) => Promise<string | undefined>
export const benchmarkTextLimit = 100000

function checkApi(gateway: Gateway, key: APIKey, input: Job, diagnostic?: GatewayDiagnostic) {
  const message = '请检查密钥与上游模型是否可用'
  requireThat(key.scope === 'api', 403, '套餐密钥不能用于定时测试')
  requireThat(key.active, 409, message, 'invalid_key')
  diagnostic?.authenticated(key)
  if (gateway.apiModels(key).includes(input.model)) return
  // 保留测试入口原有的 409，仅在确实执行测试时细分渠道或模型拒绝原因。
  if (diagnostic) {
    try {
      permittedChannels(gateway.db, key, input.model)
    } catch (error) {
      if (error instanceof Problem && error.diagnosticReason)
        throw new Problem(409, message, error.diagnosticReason)
      throw error
    }
  }
  throw new Problem(409, message, 'model_missing')
}

export function benchmarkRequest(task: Job) {
  return {
    model: task.model,
    input: benchmarks[benchmarkNames.indexOf(task.task)].prompts[+task.variant],
    store: false,
    ...(task.strength === 'default' ? {} : { reasoning: { effort: task.strength } }),
  }
}

async function generate(gateway: Gateway, owner: string, task: Job, runPlan?: RunPlan) {
  const key = keyById(gateway.db, owner, task.keyId)
  let content: string | undefined
  // 只有已确认的手动请求持有套餐调用入口，定时执行时再次检查密钥类型。
  if (key.scope === 'chatgpt' && runPlan) {
    requireThat(key.active, 409, '套餐密钥已停用')
    content = await runPlan(key, task)
  } else {
    const result = await observeGateway(
      gateway.db,
      '/v1/responses',
      undefined,
      async (diagnostic) => {
        checkApi(gateway, key, task, diagnostic)
        return gateway.invoke(
          key,
          { ...benchmarkRequest(task), max_output_tokens: 8192 },
          diagnostic,
          { endpoint: '/v1/responses', ip: '服务端', job: task },
        )
      },
    )
    content = textContent(result)
  }
  requireThat(content, 502, '上游未返回可展示的文本')
  const resultId = id()
  gateway.db.run(
    'INSERT INTO results(id,owner,scope,task,variant,model,strength,time,content) VALUES(?,?,?,?,?,?,?,?,?)',
    resultId,
    owner,
    key.scope,
    task.task,
    +task.variant,
    task.model,
    task.strength,
    Date.now(),
    content.slice(0, benchmarkTextLimit),
  )
  gateway.db.run(
    'DELETE FROM results WHERE owner=? AND task=? AND id NOT IN (SELECT id FROM results WHERE owner=? AND task=? ORDER BY time DESC,rowid DESC LIMIT 24)',
    owner,
    task.task,
    owner,
    task.task,
  )
  return resultId
}

// 任务由工作空间用户显式开启。先领取本次执行权，多进程和重启都不重复补跑。
export async function due(gateway: Gateway, now = Date.now()) {
  const db = gateway.db
  const rows = db.all<JobRow>('SELECT * FROM jobs WHERE next<=? ORDER BY next LIMIT 20', now)
  for (const row of rows) {
    const next = now + hour
    if (
      !db.run(
        "UPDATE jobs SET next=?,error='' WHERE owner=? AND next=? AND config=?",
        next,
        row.owner,
        row.next,
        row.config,
      )
    )
      continue
    try {
      await generate(gateway, row.owner, job.parse(schedule(row)))
    } catch (e) {
      db.run(
        'UPDATE jobs SET error=? WHERE owner=? AND next=?',
        e instanceof Problem ? e.message : '本次生成失败',
        row.owner,
        next,
      )
    }
  }
}

export async function testAction(
  gateway: Gateway,
  owner: string,
  path: string,
  body: unknown,
  runPlan: RunPlan,
) {
  if (path === '/api/tests/stop') {
    gateway.db.run('DELETE FROM jobs WHERE owner=?', owner)
    return {}
  }
  const parsed = job.safeParse(body)
  requireThat(
    parsed.success &&
      typeof body === 'object' &&
      body &&
      'confirm' in body &&
      body.confirm === true,
    400,
    '请选择有效的测试参数并确认调用',
  )
  if (path === '/api/tests/start') {
    checkApi(gateway, keyById(gateway.db, owner, parsed.data.keyId), parsed.data)
    gateway.db.run(
      "INSERT OR REPLACE INTO jobs VALUES(?,?,?,?,'')",
      owner,
      parsed.data.keyId,
      JSON.stringify(parsed.data),
      Date.now() + hour,
    )
  } else {
    requireThat(path === '/api/tests/run', 404, '未知的测试操作')
    return { id: await generate(gateway, owner, parsed.data, runPlan) }
  }
  return {}
}
