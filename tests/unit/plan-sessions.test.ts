import { afterEach, expect, it, vi } from 'vitest'
import { PlanSessions } from '../../server/chatgpt/plan-sessions'
import { AFFINITY_TTL_MS } from '../../src/lib/plan-scheduler'

afterEach(() => vi.restoreAllMocks())

it('会话按用户、模型和标识隔离，不为缺少标识的请求共享状态', () => {
  const sessions = new PlanSessions()
  const first = sessions.get('alice', 'model', 'session')!
  first.begin('a', false).finish(true, 'state')
  expect(sessions.get('alice', 'model', '  ')).toBeUndefined()
  expect(sessions.get('alice', 'model', null)).toBeUndefined()
  for (const other of [
    sessions.get('bob', 'model', 'session')!,
    sessions.get('alice', 'other', 'session')!,
    sessions.get('alice', 'model', 'other')!,
  ]) {
    expect(other.membership).toBeUndefined()
    const attempt = other.begin('a', false, 'state')
    expect(attempt.turnState).toBeUndefined()
    attempt.finish(true)
  }
  sessions.clear('alice')
  expect(sessions.get('alice', 'model', 'session')?.membership).toBeUndefined()
  expect(sessions.get('bob', 'model', 'session')?.membership).toBe('a')
})

it('并发请求全部失败后释放首次预留，失败响应的轮内状态不可复用', () => {
  const session = new PlanSessions().get('alice', 'model', 'same')!
  const first = session.begin('a', false)
  const second = session.begin('a', false)
  first.finish(false, 'failed')
  expect(session.membership).toBe('a')
  second.finish(false)
  expect(session.membership).toBeUndefined()
  const retry = session.begin('a', false, 'failed')
  expect(retry.turnState).toBeUndefined()
  retry.finish(true)
  session.begin('a', false).finish(false)
  expect(session.membership).toBe('a')
})

it('空闲到期前已开始的同会话请求续期，换号后迟到的响应不会覆盖新状态', () => {
  const sessions = new PlanSessions()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(0)
  const get = () => sessions.get('alice', 'model', 'session')!
  get().begin('a', false).finish(true, 'state-a')
  clock.mockReturnValue(AFFINITY_TTL_MS - 1)
  const pending = get().begin('a', false, 'state-a')
  expect(pending.turnState).toBe('state-a')
  clock.mockReturnValue(AFFINITY_TTL_MS + 1)
  expect(get().membership).toBe('a')
  get().begin('b', false).finish(true, 'state-b')
  pending.finish(true, 'late-a')
  expect(get().membership).toBe('b')
  expect(get().begin('b', false, 'late-a').turnState).toBeUndefined()
  expect(get().begin('b', false, 'state-b').turnState).toBe('state-b')
})
