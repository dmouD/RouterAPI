import { job, benchmarkNames, type Job } from '../src/lib/workspace.ts'
import { benchmarks } from '../src/lib/benchmarks.ts'
import { hour, Problem, requireThat } from './config.ts'
import { keyById, ready, schedule, type JobRow } from './repository.ts'
import { textContent } from './meter.ts'
import type { Gateway } from './gateway.ts'
import { id } from './store.ts'

export function configure(gateway: Gateway, owner: string, input: Job) {
  const key = keyById(gateway.db, owner, input.keyId)
  requireThat(key.scope === 'api', 403, '套餐密钥不能用于手动或定时测试')
  requireThat(
    key.active && ready(gateway.db, owner).some((a) => a.models.includes(input.model)),
    409,
    '请检查密钥与上游模型是否可用',
  )
  return key
}

export async function generate(gateway: Gateway, owner: string, task: Job) {
  const key = configure(gateway, owner, task)
  const prompt = benchmarks[benchmarkNames.indexOf(task.task)].prompts[+task.variant]
  const result = await gateway.invoke(
    key,
    {
      model: task.model,
      input: prompt,
      store: false,
      ...(task.strength === 'default' ? {} : { reasoning: { effort: task.strength } }),
      max_output_tokens: 8192,
    },
    { endpoint: '/v1/responses', ip: '服务端', job: task },
  )
  const content = textContent(result)
  requireThat(content, 502, '上游未返回可展示的文本')
  gateway.db.run(
    'INSERT INTO results VALUES(?,?,?,?,?,?,?,?)',
    id(),
    owner,
    task.task,
    +task.variant,
    task.model,
    task.strength,
    Date.now(),
    content.slice(0, 100000),
  )
  gateway.db.run(
    'DELETE FROM results WHERE owner=? AND task=? AND id NOT IN (SELECT id FROM results WHERE owner=? AND task=? ORDER BY time DESC LIMIT 24)',
    owner,
    task.task,
    owner,
    task.task,
  )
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

export async function testAction(gateway: Gateway, owner: string, path: string, body: unknown) {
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
    configure(gateway, owner, parsed.data)
    gateway.db.run(
      "INSERT OR REPLACE INTO jobs VALUES(?,?,?,?,'')",
      owner,
      parsed.data.keyId,
      JSON.stringify(parsed.data),
      Date.now() + hour,
    )
  } else {
    requireThat(path === '/api/tests/run', 404, '未知的测试操作')
    await generate(gateway, owner, parsed.data)
  }
  return {}
}
