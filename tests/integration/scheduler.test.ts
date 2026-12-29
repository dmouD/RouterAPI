import { expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { fixture } from './fixture'
import { provision } from './client'

it('定时测试需要明确同意，重启后只领取一次，停用密钥撤销任务', async () => {
  const app = await fixture()
  try {
    const { call, key, state, accountId } = await provision(app)
    const task = {
      model: 'test-model',
      keyId: key.id,
      task: '字符测试',
      strength: 'medium',
      variant: false,
    }
    const calls = app.calls.length
    await call('/api/tests/run', task, 400)
    await call('/api/tests/start', { ...task, confirm: false }, 400)
    expect(app.calls).toHaveLength(calls)
    await call('/api/tests/start', { ...task, confirm: true })
    const scheduled = (await state()).schedule!
    expect(scheduled.next - Date.now()).toBeGreaterThan(3500000)
    const change = () => {
      const db = new DatabaseSync(join(app.dir, 'workspace.db'))
      db.exec('UPDATE jobs SET next=0')
      db.close()
    }
    await app.restart()
    expect((await state()).schedule).toEqual(scheduled)
    await app.tick()
    expect(app.calls).toHaveLength(calls)
    change()
    await Promise.all([app.tick(), app.tick()])
    expect(app.calls).toHaveLength(calls + 1)
    const w = await state()
    expect(w.results).toHaveLength(1)
    expect(w.results[0].scope).toBe('api')
    expect(w.results[0].content).toContain('strawberry')
    expect(w.history[0]).toMatchObject({ task: '字符测试', status: 200, keyId: key.id })
    const legacy = new DatabaseSync(join(app.dir, 'workspace.db'))
    try {
      legacy.exec('ALTER TABLE results DROP COLUMN scope')
    } finally {
      legacy.close()
    }
    await app.restart()
    expect((await state()).results).toEqual(w.results)
    await call('/api/accounts/pause', { id: accountId })
    change()
    await app.tick()
    expect((await state()).schedule?.error).toContain('可用')
    expect(app.calls).toHaveLength(calls + 1)
    await call('/api/keys/disable', { id: key.id })
    expect((await state()).schedule).toBeNull()
    await call('/api/tests/run', { ...task, confirm: true }, 409)
  } finally {
    await app.close()
  }
}, 10000)
