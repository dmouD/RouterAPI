import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { adminDiagnostic, adminDiagnostics } from '../../server/admin-diagnostics'
import { adminRequests } from '../../server/admin-analytics'
import { id, Store } from '../../server/store'
import { diagnosticRetentionMs, type DiagnosticReason } from '../../src/lib/diagnostic-events'
import { client } from './client'
import { fixture } from './fixture'

const list = '/api/admin/diagnostics'
const detail = '/api/admin/diagnostic'
const ownerLogin = { email: 'owner@example.org', password: id() }
const memberLogin = { email: 'member@example.org', password: id() }
let app: Awaited<ReturnType<typeof fixture>>
let db: Store
let owner: ReturnType<typeof client>
let member: ReturnType<typeof client>
let ownerId: string
let userId: string

beforeAll(async () => {
  app = await fixture()
  db = new Store(app.config)
  owner = client(app.base)
  member = client(app.base)
  await owner.call('/api/register', ownerLogin)
  const { user, invite } = await owner.state()
  ownerId = user.id
  await member.call('/api/register', { ...memberLogin, invite })
  userId = (await member.state()).user.id
}, 30_000)

beforeEach(() => {
  db.run('DELETE FROM gateway_requests')
})

afterAll(async () => {
  db?.close()
  await app?.close()
})

function sample({
  target = userId,
  time = Date.now(),
  status = 200,
  reason = 'ok',
  steps = '[]',
  source = 'gateway',
}: {
  target?: string | null
  time?: number
  status?: number
  reason?: DiagnosticReason
  steps?: string
  source?: 'gateway' | 'benchmark'
} = {}) {
  const requestId = id()
  db.run(
    `INSERT INTO gateway_requests(id,owner,keyPrefix,scope,endpoint,channelId,source,upstreamId,model,
       targetModel,time,duration,status,reason,steps)
     VALUES (?,?,? ,?,'/v1/responses',?,?,?, ?,?,?,80,?,?,?)`,
    requestId,
    target,
    target && '01234567',
    target && 'api',
    target && 'default-api',
    source,
    target && 'first',
    target && 'alias-v1',
    target && 'vendor/model_v2',
    time,
    status,
    reason,
    steps,
  )
  return requestId
}

function attempt(requestId: string, seq: number, usageId: string | null = null) {
  db.run(
    `INSERT INTO gateway_attempts(requestId,seq,accountPrefix,upstreamId,model,time,duration,
      status,reason,health,usageId,metered,input,output)
     VALUES (?,?,'0123abcd','first','vendor/model_v2',?,45,200,'ok',1,?,1,36,5)`,
    requestId,
    seq,
    Date.now(),
    usageId,
  )
}

it('按最终结果、状态、上游及两种模型名称筛选，稳定分页，拒绝的请求不依赖用量记录', () => {
  const time = Date.now()
  const local = sample({ status: 429, reason: 'key_limit', time })
  const interrupted = sample({ status: 200, reason: 'stream_interrupted', time })
  sample({ target: ownerId, time, status: 429, reason: 'upstream_limit' })
  const anon = sample({ target: null, status: 401, reason: 'invalid_key', time })
  const earlier = sample({ time: time - 48 * 3600_000 })
  for (let i = 0; i < 20; i++) sample({ time, source: 'benchmark' })
  expect(adminDiagnostics(db, { userId, scope: 'api', page: 500 })).toMatchObject({
    page: 2,
    total: 22,
    pageSize: 20,
    items: [{ id: interrupted }, { id: local }],
  })
  expect(
    adminDiagnostics(db, { model: 'VENDOR/model_', upstreamId: 'first', status: 429 }).total,
  ).toBe(2)
  expect(
    adminDiagnostics(db, { model: 'Alias', reason: 'key_limit', status: 'failed' }),
  ).toMatchObject({
    total: 1,
    items: [{ id: local, email: 'm***@example.org', attemptCount: 0 }],
  })
  expect(adminDiagnostics(db, { requestId: interrupted, status: 'failed' }).total).toBe(1)
  expect(adminDiagnostics(db, { requestId: interrupted, status: 'success' }).total).toBe(0)
  expect(adminDiagnostics(db, { source: 'benchmark', range: '5m', status: 'success' }).total).toBe(
    20,
  )
  expect(adminDiagnostics(db, { userId, requestId: earlier }).total).toBe(0)
  expect(adminDiagnostics(db, { userId, requestId: earlier, range: '7d' }).total).toBe(1)
  expect(adminDiagnostic(db, { requestId: anon })).toMatchObject({
    userId: null,
    email: null,
    keyPrefix: null,
    model: null,
    attempts: [],
    ttft: null,
    input: null,
    output: null,
    cacheInput: null,
    cached: null,
  })
})

it('上游健康筛选用尝试发生时间和原因，去重后仍按最终状态筛选，排除本地问题和过期记录', () => {
  const now = Date.now()
  const recovered = sample({ time: now - 320000 })
  const outdated = sample({ time: now - 8 * 86400000 })
  const local = sample({ status: 429, reason: 'key_limit' })
  for (const key of [recovered, outdated, local]) attempt(key, 1)
  attempt(recovered, 2)
  db.run("UPDATE gateway_attempts SET reason='upstream_error',status=503")
  db.run('UPDATE gateway_attempts SET health=0 WHERE requestId=?', local)
  attempt(recovered, 3)
  const query = { view: 'health', range: '5m', upstreamId: 'first', reason: 'upstream_error' }
  expect(adminDiagnostics(db, query)).toMatchObject({
    total: 1,
    items: [{ id: recovered, status: 200, reason: 'ok', attemptCount: 3 }],
  })
  expect(adminDiagnostics(db, { ...query, status: 'failed' }).total).toBe(0)
  expect(adminDiagnostics(db, { ...query, upstreamId: 'second' }).total).toBe(0)
  expect(adminDiagnostics(db, { ...query, reason: 'upstream_limit' }).total).toBe(0)
  expect(adminDiagnostics(db, { view: 'health' }).total).toBe(1)
})

it('详情只返回允许的步骤和最近 50 次尝试，区分未报告和零缓存命中', async () => {
  const steps = [
    { stage: 'accepted', ms: 0, unknown: 'hidden-message' },
    { stage: 'skipped', accountPrefix: '0000aaaa', reason: 'outlet', ms: 5 },
  ]
  const requestId = sample({ steps: JSON.stringify(steps) })
  db.run(
    'UPDATE gateway_requests SET metered=1, input=36, output=5, cacheInput=36, cached=0 WHERE id=?',
    requestId,
  )
  for (let i = 1; i <= 52; i++) attempt(requestId, i)
  await app.restart()
  const result = await owner.call(detail, { requestId })
  expect(result).toMatchObject({
    id: requestId,
    userId,
    email: 'm***@example.org',
    keyPrefix: '01234567',
    targetModel: 'vendor/model_v2',
    attemptCount: 52,
    input: 36,
    cached: 0,
    cacheInput: 36,
  })
  expect(result.steps).toEqual([{ stage: 'accepted', ms: 0 }, steps[1]])
  expect(result.attempts).toHaveLength(50)
  expect(result.attempts[0]).toMatchObject({
    seq: 3,
    accountPrefix: '0123abcd',
    health: true,
    input: 36,
    cached: null,
    cacheInput: null,
  })
  expect(result.attempts[49].seq).toBe(52)
  expect(JSON.stringify(result)).not.toMatch(
    /hidden-message|member@example|usageId|accountName|keyName/,
  )
  for (const steps of ['bad-json', '[{"stage":"unknown","ms":0}]']) {
    expect(adminDiagnostic(db, { requestId: sample({ steps }) }).steps).toEqual([])
  }
})

it('编号和查询均有权限、时间与白名单边界，成功查询按实际用户记审计', async () => {
  const expired = sample({ time: Date.now() - diagnosticRetentionMs - 1000 })
  const future = sample({ time: Date.now() + 3600_000 })
  const current = sample()
  for (const path of [list, detail]) {
    await member.call(path, { requestId: current }, 403)
    await client(app.base).call(path, { requestId: current }, 401)
    await owner.call(path, { requestId: current, owner: ownerId }, 400)
    await owner.call(path, { requestId: 'bad' }, 400)
  }
  for (const filter of [
    { model: '%' },
    { userId: '' },
    { upstreamId: 'https://test.invalid' },
    { status: '429' },
    { status: 600 },
    { page: 0 },
    { source: 'all' },
    { scope: 'all' },
    { range: '30d' },
    { reason: 'unknown' },
  ])
    await owner.call(list, filter, 400)
  await owner.call(list, { userId: id() }, 404)
  for (const requestId of [expired, future, id()]) await owner.call(detail, { requestId }, 404)
  expect(await owner.call(list, { range: '7d', userId })).toMatchObject({
    total: 1,
    items: [{ id: current }],
  })
  expect(await owner.call(detail, { requestId: current })).toMatchObject({ id: current })
  expect(
    db.all(`SELECT action,actor,target FROM admin_audit
      WHERE action IN ('diagnostics','diagnostic') ORDER BY id DESC LIMIT 2`),
  ).toEqual([
    { action: 'diagnostic', actor: ownerId, target: userId },
    { action: 'diagnostics', actor: ownerId, target: userId },
  ])
})

it('请求日志权限与诊断权限单独授予，历史日志或其他账号的错误关联不提供详情链接', async () => {
  const requestId = sample()
  const usageId = id()
  db.run(
    `INSERT INTO usage(id,owner,keyId,keyName,accountName,model,stream,task,strength,variant,time,
       duration,input,output,cached,status,endpoint,ip,cost)
     VALUES(?,?,'test','hidden-key','hidden-account','alias-v1',1,'API 调用','默认',0,?,80,2,3,0,200,
       '/v1/responses','192.0.2.1',null)`,
    usageId,
    userId,
    Date.now(),
  )
  const link = () => adminRequests(db, { userId }, true).items[0].diagnosticId
  expect(link()).toBeNull()
  attempt(sample({ target: ownerId }), 1, usageId)
  expect(link()).toBeNull()
  db.run('DELETE FROM gateway_attempts WHERE usageId=?', usageId)
  attempt(requestId, 1, usageId)
  expect(link()).toBe(requestId)
  async function grant(version: number, permission: string) {
    await owner.call('/api/admin/save-administrator', {
      userId,
      version,
      permissions: [permission],
      expires: null,
      password: ownerLogin.password,
      reason: '测试最小管理权限',
    })
    await member.call('/api/login', memberLogin)
  }
  await grant(0, 'requests')
  await member.call(list, {}, 403)
  await member.call(detail, { requestId }, 403)
  expect((await member.call('/api/admin/requests', { userId })).items[0]).not.toHaveProperty(
    'diagnosticId',
  )
  await grant(1, 'diagnostics')
  await member.call('/api/admin/requests', {}, 403)
  await member.call('/api/admin/monitor', {}, 403)
  expect(await member.call(detail, { requestId })).toMatchObject({ id: requestId })
  await owner.call('/api/admin/revoke-administrator', {
    userId,
    version: 2,
    password: ownerLogin.password,
    reason: '撤销诊断权限',
  })
  await member.call(detail, { requestId }, 401)
  db.run(
    'UPDATE gateway_requests SET time=? WHERE id=?',
    Date.now() - diagnosticRetentionMs - 1000,
    requestId,
  )
  expect(link()).toBeNull()
}, 20_000)
