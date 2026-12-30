import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { AdminMonitor } from '../../server/admin-monitor'
import { id, Store } from '../../server/store'
import {
  adminMonitorSchema,
  monitorRanges,
  monitorSnapshotMs,
  monitorWindowMs,
  type MonitorRange,
} from '../../src/lib/admin-monitor'
import type { DiagnosticReason } from '../../src/lib/diagnostic-events'
import { client } from './client'
import { fixture } from './fixture'

let app: Awaited<ReturnType<typeof fixture>>
let db: Store
let reader: AdminMonitor
const now = Date.now()

beforeAll(async () => {
  app = await fixture(0, { secondUpstream: true })
}, 20_000)
beforeEach(() => {
  db = new Store(app.config)
  reader = new AdminMonitor(db, app.config)
  db.run('DELETE FROM gateway_requests')
  db.run('DELETE FROM managed_upstreams')
  vi.spyOn(Date, 'now').mockReturnValue(now)
})
afterEach(async () => {
  vi.restoreAllMocks()
  await reader?.close()
  db?.close()
})
afterAll(async () => app?.close())

function monitor(range: MonitorRange, upstreamId?: string, active = 3) {
  return reader.read({ range, upstreamId }, () => ({
    inFlight: active + 1,
    upstreams: new Map([
      ['default', active],
      ['chatgpt', 1],
    ]),
  }))
}

type Sample = {
  time?: number
  reason?: DiagnosticReason
  status?: number
  duration?: number
  ttft?: number
  input?: number
  cached?: number
}

function fields({
  time = now,
  reason = 'ok',
  status = 200,
  duration = 250,
  ttft,
  input,
  cached,
}: Sample) {
  return [
    time,
    duration,
    ttft ?? null,
    status,
    reason,
    +(input !== undefined),
    input ?? 0,
    cached ?? 0,
    cached === undefined ? 0 : (input ?? 0),
  ]
}
function request(sample: Sample = {}, endpoint = '/v1/responses') {
  const key = id()
  db.run(
    `INSERT INTO gateway_requests(id,endpoint,model,time,duration,ttft,status,reason,metered,input,cached,cacheInput,output,stream)
       VALUES(?,?,'alias-name',?,?,?,?,?,?,?,?,?,?,1)`,
    key,
    endpoint,
    ...fields(sample),
    sample.input === undefined ? 0 : 5,
  )
  return key
}
function attempt(
  key: string,
  sample: Sample & { seq?: number; upstream?: string; model?: string; exclude?: boolean } = {},
) {
  db.run(
    `INSERT INTO gateway_attempts(requestId,seq,accountPrefix,upstreamId,model,time,duration,ttft,status,reason,metered,input,cached,cacheInput,output,stream,health)
     VALUES(?,?,'abcdef01',?,?,?,?,?,?,?,?,?,?,?,?,1,?)`,
    key,
    sample.seq ?? 1,
    sample.upstream ?? 'default',
    sample.model ?? 'actual-model',
    ...fields(sample),
    sample.input === undefined ? 0 : 5,
    +!sample.exclude,
  )
}

it('全站按推理请求开始时刻分桶，包含调度前拒绝，过滤非推理路径，缺值不补零', async () => {
  const start = now - monitorWindowMs['5m']
  const initial = await monitor('5m')
  expect(initial).toMatchObject({
    now,
    inFlight: 4,
    upstreamId: null,
    totals: { requests: 0, metered: 0, averageMs: null, p95Ms: null, ttftMs: null },
    errors: [],
    models: [],
  })
  expect(initial.upstreams.map((s) => s.health)).toEqual(['none', 'none', 'none'])
  request({ time: start - 1 })
  request({ time: now + 1 })
  request({}, '/v1/models')
  request({}, 'other')
  request({ time: start, reason: 'key_limit', status: 429, duration: 0 })
  request({ time: start + 10_000, input: 150, ttft: 0, cached: 30 })
  request({ time: start + 11_000, input: 50, ttft: 120, cached: 50 })
  request({ input: 40, reason: 'stream_interrupted', status: 502 }, '/v1/responses/compact')
  db.run(
    "UPDATE gateway_requests SET stream=0,source='benchmark' WHERE id=?",
    request({ input: 40, cached: 0, duration: 100 }),
  )
  const data = await monitor('5m')
  expect(data.totals).toMatchObject({
    requests: 5,
    successes: 3,
    metered: 4,
    tokens: 300,
    cached: 80,
    cacheInput: 240,
    streams: 4,
    interrupted: 1,
    rateLimited: 1,
    ttftMs: 60,
    averageMs: 170,
    p95Ms: 250,
    rpm: 1,
    tpm: 60,
  })
  expect(data.errors).toEqual([
    { reason: 'key_limit', count: 1 },
    { reason: 'stream_interrupted', count: 1 },
  ])
  expect(data.trend).toHaveLength(30)
  expect(data.trend[0]).toMatchObject({ time: start, requests: 1, successes: 0, ttftMs: null })
  expect(data.trend[1]).toMatchObject({
    time: start + 10_000,
    requests: 2,
    successes: 2,
    ttftMs: 60,
  })
  expect(data.trend[2]).toMatchObject({ requests: 0, averageMs: null })
  expect(data.trend.at(-1)).toMatchObject({ requests: 2, metered: 2, successes: 1, tokens: 90 })
  expect(data.upstreams.every((item) => item.requests === 0)).toBe(true)
})

it('上游按有效尝试统计，重选账号不重复计全站请求，不将出口和账号级问题归因于供应商', async () => {
  const key = request({ input: 10, cached: 5, ttft: 100 })
  attempt(key, { reason: 'upstream_limit', status: 429, time: now - 500 })
  attempt(key, { seq: 2, input: 10, cached: 5, ttft: 40 })
  for (const reason of [
    'outlet',
    'upstream_auth',
    'plan_limit',
    'network',
    'client_closed',
    'cancelled',
  ] as const) {
    const sample = { reason, status: reason === 'plan_limit' ? 429 : 403 }
    attempt(request(sample), { ...sample, exclude: true })
  }
  attempt(request(), { upstream: 'chatgpt' })
  const all = await monitor('1h')
  expect(all.totals).toMatchObject({
    requests: 8,
    successes: 2,
    rateLimited: 1,
    tokens: 15,
    ttftMs: 100,
  })
  const data = await monitor('1h', 'default')
  expect(data.inFlight).toBe(3)
  expect(data.upstreams[0]).toMatchObject({
    id: 'default',
    health: 'low',
    inFlight: 3,
    lastSuccess: now,
    lastFailure: now - 500,
    requests: 2,
    successes: 1,
    metered: 1,
    tokens: 15,
    ttftMs: 40,
    cached: 5,
    cacheInput: 10,
    rateLimited: 1,
  })
  expect(data.upstreams[0]).toMatchObject(data.totals)
  expect(data.upstreams).toEqual(all.upstreams)
  expect(data.models).toMatchObject([{ model: 'actual-model', requests: 2, successes: 1 }])
  expect(data.errors).toEqual([{ reason: 'upstream_limit', count: 1 }])
  expect(data.trend.at(-1)?.requests).toBe(2)
  expect((await monitor('1h', 'chatgpt')).inFlight).toBe(1)
  expect((await monitor('1h', 'new-api')).totals).toMatchObject({
    requests: 0,
    ttftMs: null,
    p95Ms: null,
  })
})

it('按真实样本和成功率分级，逐上游计算最近秩 P95，实际模型排行最多十项', async () => {
  for (const [upstream, count, successes] of [
    ['default', 50, 49],
    ['new-api', 20, 18],
    ['chatgpt', 20, 17],
  ] as const) {
    for (let i = 1; i <= count; i++) {
      const reason = i <= successes ? 'ok' : 'upstream_error'
      const sample = {
        reason,
        status: i <= successes ? 200 : 502,
        duration: i === count ? 9000 : i,
      } as const
      attempt(request(sample), { ...sample, upstream, model: 'model-' + (i % 12) })
    }
  }
  const data = await monitor('24h', 'default')
  expect(data.upstreams).toMatchObject([
    { id: 'default', health: 'healthy', p95Ms: 48 },
    { id: 'new-api', health: 'degraded', p95Ms: 19 },
    { id: 'chatgpt', health: 'unhealthy', p95Ms: 19 },
  ])
  expect(data.models).toHaveLength(10)
  expect(data.models.slice(0, 2)).toMatchObject([
    { model: 'model-1', requests: 5 },
    { model: 'model-2', requests: 5 },
  ])
  expect(data.trend).toHaveLength(48)
})

it('同范围并发查询共享进行中的读取，当前并发分别获取，关闭后停止处理新请求', async () => {
  request()
  const first = monitor('15m')
  vi.mocked(Date.now).mockReturnValue(now + 10)
  const second = monitor('15m', undefined, 6)
  const [a, b] = await Promise.all([first, second])
  expect(a).toMatchObject({ now, inFlight: 4, totals: { requests: 1 } })
  expect(b).toMatchObject({ now, inFlight: 7, totals: { requests: 1 } })
  expect((await monitor('15m')).now).toBe(now + 10)
  await reader.close()
  await expect(monitor('15m')).rejects.toMatchObject({ status: 503 })
})

it('大窗口快照按实例及筛选隔离，最多八组，缓存时仍更新在途数和上游配置，过期或时间回拨重算', async () => {
  db.run(`INSERT INTO managed_upstreams(id,name,url,protocol,enabled,version)
    VALUES('test-service','临时入口','https://service.example.org/v1','responses',1,1)`)
  db.run(
    `WITH RECURSIVE indices(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM indices WHERE i<1000)
    INSERT INTO gateway_requests(id,endpoint,time,duration,status,reason)
      SELECT 'sample-'||i,'/v1/responses',?,i,200,'ok' FROM indices`,
    now,
  )
  db.run(`INSERT INTO gateway_attempts(requestId,seq,accountPrefix,upstreamId,model,time,duration,status,reason,health)
    SELECT id,1,'abcdef01','default','first-model',time,duration,status,reason,1 FROM gateway_requests`)
  expect((await monitor('7d')).totals.requests).toBe(1000)
  db.run('UPDATE managed_upstreams SET enabled=0')
  request()
  vi.mocked(Date.now).mockReturnValue(now + 1000)
  const cached = await monitor('7d', undefined, 7)
  expect(cached).toMatchObject({ now, inFlight: 8, totals: { requests: 1000 } })
  expect(cached.upstreams.find((u) => u.id === 'test-service')?.enabled).toBe(false)
  expect(cached.upstreams[0].inFlight).toBe(7)
  const independent = new AdminMonitor(db, app.config)
  try {
    const fresh = await independent.read({ range: '7d' }, () => ({
      inFlight: 0,
      upstreams: new Map(),
    }))
    expect(fresh.totals.requests).toBe(1001)
  } finally {
    await independent.close()
  }
  for (const range of monitorRanges.filter((range) => range !== '7d')) {
    expect((await monitor(range)).totals.requests).toBe(1001)
    expect((await monitor(range, 'default')).totals.requests).toBe(1000)
  }
  expect((await monitor('7d')).totals.requests).toBe(1001)
  vi.mocked(Date.now).mockReturnValue(now + 1000 + monitorSnapshotMs['7d'])
  expect((await monitor('7d')).now).toBe(Date.now())
  vi.mocked(Date.now).mockReturnValue(now - 1)
  expect((await monitor('7d')).totals.requests).toBe(0)
})

it('监控接口仅返回汇总，权限与查询严格校验，刷新及重启不调用上游或写入轮询审计', async () => {
  const path = '/api/admin/monitor'
  const owner = client(app.base)
  const guest = client(app.base)
  await owner.call('/api/register', { email: 'monitor-owner@example.org', password: id() })
  const { invite } = await owner.state()
  await guest.call('/api/register', { email: 'monitor-guest@example.org', password: id(), invite })
  const key = request()
  attempt(key)
  await guest.call(path, {}, 403)
  await client(app.base).call(path, {}, 401)
  for (const body of [{ range: 'all' }, { userId: id() }, { upstreamId: 'bad/id' }])
    await owner.call(path, body, 400)
  await owner.call(path, { upstreamId: 'removed' }, 404)
  const audits = () => db.one<{ n: number }>('SELECT count(*) AS n FROM admin_audit')?.n
  const before = audits()
  for (let i = 0; i < 2; i++) {
    if (i) await app.restart()
    const raw = await owner.call(path, {})
    expect(adminMonitorSchema.parse(raw)).toMatchObject({ range: '15m', totals: { requests: 1 } })
    for (const privateField of [
      key,
      'abcdef01',
      'actual-model',
      'alias-name',
      '@example.org',
      'upstream.test',
      'new-api.test',
    ]) {
      expect(JSON.stringify(raw)).not.toContain(privateField)
    }
  }
  expect(audits()).toBe(before)
  expect(app.targets).toEqual([])
})
