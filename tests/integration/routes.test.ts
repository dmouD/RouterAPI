import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { client, provision } from './client'
import { fixture } from './fixture'

let app: Awaited<ReturnType<typeof fixture>>
let member: Awaited<ReturnType<typeof provision>>
let backupLineId: string
const path = '/api/accounts/route'
const detach = { backupLineId: null, backupExitIp: null, policy: 'primary' }

async function addLine(who: ReturnType<typeof client>) {
  const { ticket } = await who.call('/api/lines/check', { ...member.line, username: 'test-second' })
  return String((await who.call('/api/lines/create', { name: 'backup', ticket, note: '' })).id)
}
beforeEach(async () => {
  app = await fixture()
  member = await provision(app)
  backupLineId = await addLine(member)
})
afterEach(async () => {
  await app.close()
})

const settings = () => ({
  id: member.accountId,
  lineId: member.lineId,
  backupLineId,
  backupExitIp: app.exit.ip,
  policy: 'auto',
  confirm: true,
})
const update = (changes: object = {}, code = 200) =>
  member.call(path, { ...settings(), ...changes }, code)
async function invoke(body: object = {}, status = 200) {
  const response = await fetch(app.base + '/v1/responses', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + member.key.value, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'test-model', input: 'hello', ...body }),
  })
  expect(response.status).toBe(status)
  return response.text()
}

it('渠道筛选当前 ISP 出口，不能强制绕过账号自己的线路选择或备用 IP 核对', async () => {
  const bind = async (outletPolicy: string) =>
    member.call('/api/channels/edit', { id: 'default-api', name: '有线路约束', outletPolicy })
  await update()
  await bind('backup')
  expect((await member.state()).channels[0].availableModels).toEqual([])
  const before = app.apiRoutes.length
  await invoke({}, 503)
  expect(app.apiRoutes).toHaveLength(before)
  await update({ policy: 'backup' })
  expect((await member.state()).channels[0].availableModels).toContain('test-model')
  await invoke()
  expect(app.apiRoutes.at(-1)).toBe(2)
  await bind('primary')
  const { items } = await member.call('/api/admin/diagnostics', { status: 'success' })
  const detail = await member.call('/api/admin/diagnostic', { requestId: items[0].id })
  expect(detail.attempts[0].outlet).toBe('backup')
  await invoke({}, 503)
  await bind('bound')
  app.exit.ip = '203.0.113.100'
  await member.call('/api/lines/recheck', { id: backupLineId })
  await invoke({}, 503)
  expect(app.apiRoutes).toHaveLength(before + 1)
})

it('仅本人能确认主备线路，保存前复检备用出口，换绑和解除后更新删除保护', async () => {
  const guest = client(app.base)
  await guest.call('/api/register', {
    email: 'guest@example.org',
    password: 'test-guest',
    invite: (await member.state()).invite,
  })
  const foreign = await addLine(guest)
  const before = app.calls.length
  await client(app.base).call(path, settings(), 401)
  await guest.call(path, settings(), 404)
  await update({ lineId: foreign }, 404)
  await update({ backupLineId: foreign }, 404)
  await update({ confirm: false }, 400)
  await update({ backupLineId: member.lineId }, 400)
  await update({ backupExitIp: null }, 400)
  await update({ ...detach, policy: 'auto' }, 400)
  await update({ policy: 'unknown' }, 400)
  expect(app.calls).toHaveLength(before)
  const old = settings()
  app.exit.ip = '203.0.113.55'
  await member.call(path, old, 409)
  expect((await member.state()).accounts[0].backupLineId).toBeUndefined()
  await update()
  expect(app.calls.slice(before)).toEqual(Array(2).fill({ url: '/ip', identity: '' }))
  await app.restart()
  const saved = await member.state()
  expect(saved.accounts[0]).toMatchObject({
    backupLineId,
    backupExitIp: app.exit.ip,
    policy: 'auto',
  })
  expect(saved.lines[1].backupBindings).toBe(1)
  await member.call('/api/lines/delete', { id: backupLineId }, 409)
  await update(detach)
  expect((await member.state()).lines[1].backupBindings).toBe(0)
  await update({ ...detach, lineId: backupLineId })
  expect((await member.state()).accounts[0].lineId).toBe(backupLineId)
  await member.call('/api/lines/delete', { id: member.lineId })
  await invoke()
  expect(app.apiRoutes.at(-1)).toBe(2)
})

it('仅主不切换，自动模式下目录、质检与调用按健康状态选路并回切，仅备拒绝变化的出口', async () => {
  const { call, lineId, accountId } = member
  await update({ policy: 'primary' })
  const ip = app.exit.ip
  app.exit.ip = 'invalid'
  await call('/api/lines/recheck', { id: lineId }, 502)
  app.exit.ip = ip
  await invoke({}, 503)
  expect(app.apiRoutes).toEqual([1, 1])
  await update()
  await call('/api/accounts/catalog', {})
  await call('/api/accounts/check', { id: accountId, confirm: true })
  const previous = JSON.parse(await invoke())
  expect(app.apiRoutes.slice(2)).toEqual([2, 2, 2, 2])
  expect((await member.state()).history.slice(0, 2)).toMatchObject([
    { task: 'API 调用', lineId: backupLineId },
    { task: '模型质检', lineId: backupLineId },
  ])
  await call('/api/lines/recheck', { id: lineId })
  await invoke({ previous_response_id: previous.id })
  expect(app.apiRoutes.at(-1)).toBe(1)
  await update({ policy: 'backup' })
  await invoke()
  expect(app.apiRoutes.at(-1)).toBe(2)
  const sent = app.apiRoutes.length
  app.exit.ip = '203.0.113.77'
  await call('/api/lines/recheck', { id: backupLineId })
  await invoke({}, 503)
  expect(app.apiRoutes).toHaveLength(sent)
  await update(detach)
  await call('/api/lines/delete', { id: backupLineId })
  await invoke()
  expect(app.apiRoutes.at(-1)).toBe(1)
})

it('中断和异常响应不在同账号其他线路重放，成功、失败和平均耗时按实际出口统计', async () => {
  const { lineId, state } = member
  await update()
  expect((await state()).lines[1].metrics).toEqual({
    requests: 0,
    successes: 0,
    failures: 0,
    averageMs: null,
  })
  const before = app.apiRoutes.length
  expect(await invoke({ input: 'cut', stream: true })).toContain('incomplete_stream')
  await invoke({ input: 'invalid' }, 502)
  await update({ policy: 'backup' })
  await invoke()
  app.failures.set('fixture-main', 429)
  await invoke({}, 429)
  expect(app.apiRoutes.slice(before)).toEqual([1, 1, 2, 2])
  await app.restart()
  const { lines, history } = await state()
  expect(history.map((h) => [h.lineId, h.status])).toEqual([
    [backupLineId, 429],
    [backupLineId, 200],
    [lineId, 502],
    [lineId, 502],
    [lineId, 200],
  ])
  for (const line of lines) {
    const rows = history.filter((h) => h.lineId === line.id)
    expect(line.metrics).toEqual({
      requests: rows.length,
      successes: 1,
      failures: rows.length - 1,
      averageMs: Math.round(rows.reduce((sum, h) => sum + h.duration, 0) / rows.length),
    })
  }
})

it('复检期间解除绑定后，迟到的策略更新无法恢复原配置', async () => {
  await update()
  const before = app.calls.length
  let release!: () => void
  app.exit.wait = new Promise((resolve) => {
    release = resolve
  })
  const pending = update({ policy: 'backup' }, 409)
  try {
    await vi.waitFor(() => expect(app.calls).toHaveLength(before + 1), { timeout: 3000 })
    await update(detach)
  } finally {
    release()
    await pending
  }
  expect((await member.state()).accounts[0].backupLineId).toBeUndefined()
})
