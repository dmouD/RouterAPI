import { afterEach, beforeEach, expect, it } from 'vitest'
import { measure, type Trace } from '../../server/meter'
import { Store } from '../../server/store'
import { client } from './client'
import { fixture } from './fixture'

let app: Awaited<ReturnType<typeof fixture>>
let member: ReturnType<typeof client>
let db: Store
let trace: Trace

beforeEach(async () => {
  app = await fixture()
  member = client(app.base)
  await member.call('/api/register', { email: 'meter@example.org', password: 'test-meter' })
  db = new Store(app.config)
  trace = {
    key: { owner: (await member.state()).user.id, id: 'key', name: 'test' },
    accountName: 'test',
    model: 'test-model',
    endpoint: '/v1/responses',
    stream: true,
    strength: '默认',
    ip: '127.0.0.1',
    task: 'API 调用',
    variant: false,
    start: Date.now(),
  }
})
afterEach(async () => {
  db.close()
  await app.close()
})

function record(details?: unknown, task: Trace['task'] = 'API 调用') {
  measure(db, app.config, { ...trace, task }, 200, {
    usage: { input_tokens: 12, output_tokens: 5, input_tokens_details: details },
  })
}

it('区分上游明确返回的零命中和缺失或无效的缓存明细，保留计费与数量上限', async () => {
  const invalid = [
    undefined,
    null,
    {},
    ...[null, '0', -1, 0.5].map((cached_tokens) => ({ cached_tokens })),
  ]
  for (const details of invalid) record(details)
  record({ cached_tokens: 13 })
  record({ cached_tokens: 0 })
  record({ cached_tokens: 3 })
  record({ cached_tokens: 2 }, 'ChatGPT API')
  await app.restart()
  expect((await member.state()).history).toMatchObject([
    { cached: 2, cacheReported: true, cost: null },
    { cached: 3, cacheReported: true, cost: 0.000061 },
    { cached: 0, cacheReported: true, cost: 0.000064 },
    { cached: 12, cacheReported: false, cost: 0.000052 },
    ...invalid.map(() => ({ cached: 0, cacheReported: false, cost: 0.000064 })),
  ])
})

it('旧库只能确认非零缓存记录，升级后的零命中可在重启后识别', async () => {
  record({ cached_tokens: 3 })
  record({ cached_tokens: 0 })
  db.run('ALTER TABLE usage DROP COLUMN cacheReported')
  await app.restart()
  record({ cached_tokens: 0 })
  await app.restart()
  expect((await member.state()).history).toMatchObject([
    { cached: 0, cacheReported: true },
    { cached: 0, cacheReported: false },
    { cached: 3, cacheReported: true },
  ])
})
