import OpenAI from 'openai'
import { expect, it } from 'vitest'
import { fixture } from './fixture'
import { provision } from './client'

it('OpenAI 官方 SDK 通过本地网关查询目录、生成文本、解析 SSE 和压缩上下文', async () => {
  const app = await fixture()
  try {
    const { key, state } = await provision(app)
    const sdk = new OpenAI({
      baseURL: app.base + '/v1',
      apiKey: key.value,
      maxRetries: 0,
      timeout: 5000,
    })
    const models = await sdk.models.list()
    const model = models.data[0].id
    expect(model).toBe('test-model')
    const result = await sdk.responses.create({ model, input: 'SDK hello', store: false })
    expect(result.output_text).toBe('test output: SDK hello')
    const stream = await sdk.responses.create({ model, input: 'stream', stream: true })
    const types = []
    for await (const event of stream) types.push(event.type)
    expect(types).toEqual(['response.output_text.delta', 'response.completed'])
    const compacted = await sdk.responses.compact({
      model,
      input: [{ role: 'user', content: 'compact' }],
    })
    expect(compacted.output.length).toBeGreaterThan(0)
    expect(app.calls.at(-1)?.url).toBe('/v1/responses/compact')
    expect((await state()).history[0].endpoint).toBe('/v1/responses/compact')
    app.failures.set('fixture-main', 429)
    await expect(sdk.responses.create({ model, input: 'busy' })).rejects.toMatchObject({
      status: 429,
    })
    const account = (await state()).accounts[0]
    expect(account.status).toBe('待处理')
    expect(account.cooldown - Date.now()).toBeGreaterThan(110000)
    expect((await sdk.models.list()).data).toHaveLength(0)
  } finally {
    await app.close()
  }
}, 15000)
