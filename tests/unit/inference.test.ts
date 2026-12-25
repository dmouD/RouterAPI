import { expect, test } from 'vitest'
import { PlanError, respond, responses, type PlanEvent } from '../../server/chatgpt/inference'
import type { PlanFetch } from '../../server/chatgpt/oauth'

const chatPayload = {
  model: 'gpt-6.3-astra',
  input: [{ role: 'user' as const, content: 'ping' }],
  confirm: true as const,
}

test('上游返回完整 application/json completed 响应时兼容提取文本与用量，并触发 completed 事件', async () => {
  const completed = {
    id: 'resp_json_ok',
    object: 'response',
    status: 'completed',
    output: [
      {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: 'ready-1234567890ab' }],
      },
    ],
    usage: { input_tokens: 12, output_tokens: 4 },
  }
  const network: PlanFetch = async () =>
    new Response(JSON.stringify(completed), {
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    })

  const frames: PlanEvent[] = []
  const result = await responses(
    network,
    'test-token',
    AbortSignal.timeout(5000),
    { model: chatPayload.model, input: chatPayload.input },
    async (frame) => {
      frames.push(frame)
    },
  )
  expect(result).toEqual(completed)
  expect(frames).toEqual([{ type: 'response.completed', response: completed }])

  let text = ''
  const out = await respond(
    network,
    'test-token',
    AbortSignal.timeout(5000),
    chatPayload,
    async (d) => {
      text += d
    },
  )
  expect(text).toBe('ready-1234567890ab')
  expect(out).toEqual(completed)
})

test('上游返回 HTTP 200 的 JSON 错误或未完成状态时映射为白名单错误，不透出原始详情', async () => {
  const limitNet: PlanFetch = async () =>
    new Response(
      JSON.stringify({
        error: {
          code: 'subscription_sharing_usage_limit_exceeded',
          message: 'private-raw-upstream-message',
        },
      }),
      {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'x-request-id': 'req_0123456789abcdef',
        },
      },
    )
  await expect(
    respond(limitNet, 'test-token', AbortSignal.timeout(5000), chatPayload, async () => {}),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PlanError)
    const err = error as PlanError
    expect(err.status).toBe(429)
    expect(err.code).toBe('subscription_sharing_usage_limit_exceeded')
    expect(err.message).toContain('req_0123456789abcdef')
    expect(err.message).not.toContain('private-raw-upstream-message')
    return true
  })

  const incompleteNet: PlanFetch = async () =>
    new Response(JSON.stringify({ status: 'incomplete' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  await expect(
    respond(incompleteNet, 'test-token', AbortSignal.timeout(5000), chatPayload, async () => {}),
  ).rejects.toMatchObject({ status: 502, message: '回答未完成，已停止接收。' })
})

test('上游返回非 SSE 且非有效 JSON 响应时只暴露脱敏状态码、MIME 与合法请求编号', async () => {
  const htmlNet: PlanFetch = async () =>
    new Response('<html>private-html-body</html>', {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'x-request-id': 'req_safe_123',
      },
    })
  await expect(
    respond(htmlNet, 'test-token', AbortSignal.timeout(5000), chatPayload, async () => {}),
  ).rejects.toSatisfy((error: unknown) => {
    const err = error as Error & { status?: number }
    expect(err.status).toBe(502)
    expect(err.message).toBe('OpenAI 没有返回流式响应（HTTP 200 · text/html · req_safe_123）')
    expect(err.message).not.toContain('private-html-body')
    return true
  })

  const emptyNet: PlanFetch = async () =>
    new Response(null, {
      status: 204,
      headers: { 'x-request-id': 'bad request id!' },
    })
  await expect(
    respond(emptyNet, 'test-token', AbortSignal.timeout(5000), chatPayload, async () => {}),
  ).rejects.toMatchObject({
    status: 502,
    message: 'OpenAI 没有返回流式响应（HTTP 204 · 无 Content-Type · 空响应体）',
  })

  const empty200Net: PlanFetch = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.close()
        },
      }),
      { status: 200 },
    )
  await expect(
    respond(empty200Net, 'test-token', AbortSignal.timeout(5000), chatPayload, async () => {}),
  ).rejects.toMatchObject({
    status: 502,
    message: 'OpenAI 没有返回流式响应（HTTP 200 · 无 Content-Type · 空响应体）',
  })

  const plainNoCtNet: PlanFetch = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('<html>private</html>'))
          controller.close()
        },
      }),
      { status: 200 },
    )
  await expect(
    respond(plainNoCtNet, 'test-token', AbortSignal.timeout(5000), chatPayload, async () => {}),
  ).rejects.toSatisfy((error: unknown) => {
    const err = error as Error & { status?: number }
    expect(err.status).toBe(502)
    expect(err.message).toBe('OpenAI 没有返回流式响应（HTTP 200 · 无 Content-Type · 非 SSE 正文）')
    expect(err.message).not.toContain('private')
    return true
  })
})

test('上游返回 HTTP 200 但省略 Content-Type 时，兼容合法 SSE 流与 JSON 完成响应', async () => {
  const sseBytes = new TextEncoder().encode(
    'event: response.output_text.delta\ndata: ' +
      JSON.stringify({ type: 'response.output_text.delta', delta: 'ready-' }) +
      '\n\n' +
      'event: response.output_text.delta\ndata: ' +
      JSON.stringify({ type: 'response.output_text.delta', delta: 'noct12345678' }) +
      '\n\n' +
      'event: response.completed\ndata: ' +
      JSON.stringify({
        type: 'response.completed',
        response: {
          id: 'resp_no_ct_sse',
          status: 'completed',
          usage: { input_tokens: 9, output_tokens: 3 },
        },
      }) +
      '\n\n',
  )
  const sseNoCtNet: PlanFetch = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(sseBytes.slice(0, 40))
          controller.enqueue(sseBytes.slice(40))
          controller.close()
        },
      }),
      { status: 200 },
    )
  let sseText = ''
  const sseResult = await respond(
    sseNoCtNet,
    'test-token',
    AbortSignal.timeout(5000),
    chatPayload,
    async (delta) => {
      sseText += delta
    },
  )
  expect(sseText).toBe('ready-noct12345678')
  expect(sseResult).toMatchObject({ id: 'resp_no_ct_sse', status: 'completed' })

  const jsonNoCtNet: PlanFetch = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              '  {"id":"resp_no_ct_json","status":"completed","output":[{"content":[{"type":"output_text","text":"ready-json"}]}]}',
            ),
          )
          controller.close()
        },
      }),
      { status: 200 },
    )
  let jsonText = ''
  const jsonResult = await respond(
    jsonNoCtNet,
    'test-token',
    AbortSignal.timeout(5000),
    chatPayload,
    async (delta) => {
      jsonText += delta
    },
  )
  expect(jsonText).toBe('ready-json')
  expect(jsonResult).toMatchObject({ id: 'resp_no_ct_json', status: 'completed' })
})
