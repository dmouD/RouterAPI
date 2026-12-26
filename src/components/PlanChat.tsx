import { useEffect, useRef, useState } from 'react'
import { ArrowUp, ExternalLink, RefreshCw, Square, Trash2 } from 'lucide-react'
import { ApiError, message } from '../lib/api'
import { planModels, sendChat, usageUrl, type Model, type Turn } from '../lib/chatgpt'
import { Select } from './ui'
import { useWorkspace } from './Workspace'

export function ManageUsage({ primary = false }: { primary?: boolean }) {
  return (
    <a
      className={primary ? 'btn primary' : 'text-link'}
      href={usageUrl}
      target="_blank"
      rel="noreferrer"
    >
      管理用量 <ExternalLink />
    </a>
  )
}

type Failure = { reason: string; limit: boolean }
function failure(error: unknown): Failure {
  return { reason: message(error), limit: error instanceof ApiError && error.status === 429 }
}

export function PlanChat({ id, checkAccount }: { id: string; checkAccount: () => void }) {
  const [models, setModels] = useState<Model[]>([])
  const [chosen, setChosen] = useState('')
  const [reload, setReload] = useState(0)
  const [loading, setLoading] = useState(true)
  const [problem, setProblem] = useState<Failure>()
  const [turns, setTurns] = useState<Turn[]>([])
  const [draft, setDraft] = useState('')
  const [pending, setPending] = useState('')
  const [reply, setReply] = useState('')
  const [stopped, setStopped] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const log = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const { refresh } = useWorkspace()
  const model = models.some((m) => m.slug === chosen) ? chosen : models[0]?.slug
  const maxTurns = turns.length >= 82
  const busy = !!pending
  const canSend = !busy && !loading && !!model && !!draft.trim() && !problem?.limit && !maxTurns

  useEffect(() => {
    let current = true
    setLoading(true)
    setProblem(undefined)
    void planModels(id)
      .then(({ models }) => {
        if (current) setModels(models)
      })
      .catch((error) => {
        if (!current) return
        setModels([])
        setProblem(failure(error))
        checkAccount()
      })
      .finally(() => {
        if (current) setLoading(false)
      })
    return () => {
      current = false
    }
  }, [id, reload, checkAccount])
  useEffect(() => () => controller.current?.abort(), [])
  useEffect(() => {
    if (log.current && pinned.current) log.current.scrollTop = log.current.scrollHeight
  }, [turns, pending, reply])
  async function send() {
    if (!canSend || controller.current) return
    const text = draft.trim()
    const input: Turn[] = [...turns, { role: 'user', content: text }]
    const current = new AbortController()
    controller.current = current
    pinned.current = true
    setProblem(undefined)
    setStopped(false)
    setReply('')
    setPending(text)
    setDraft('')
    let answer = ''
    try {
      await sendChat(id, model, input, current.signal, (delta) => {
        answer += delta
        setReply(answer)
      })
      setTurns([...input, { role: 'assistant', content: answer }])
      setReply('')
    } catch (error) {
      setDraft(text)
      if (current.signal.aborted) setStopped(true)
      else {
        setProblem(failure(error))
        checkAccount()
      }
    } finally {
      controller.current = null
      setPending('')
      void refresh()
    }
  }
  function clear() {
    setTurns([])
    setReply('')
    setStopped(false)
    if (!problem?.limit && models.length) setProblem(undefined)
  }
  return (
    <section className="plan-chat-section">
      <div className="between sub">
        <h2>本机对话</h2>
        <div className="row plan-controls">
          <Select
            aria-label="套餐模型"
            value={model ?? ''}
            disabled={loading || busy || !models.length}
            onChange={setChosen}
            options={
              models.length
                ? models.map((m) => ({ value: m.slug, label: m.name }))
                : [{ value: '', label: loading ? '读取中…' : '暂无可用模型' }]
            }
          />
          <button
            className="icon-button"
            aria-label="刷新套餐模型"
            title="刷新套餐模型"
            disabled={loading || busy}
            onClick={() => setReload((n) => n + 1)}
          >
            <RefreshCw className={loading ? 'spin' : ''} />
          </button>
          <button
            className="icon-button"
            aria-label="清空对话"
            title="清空对话"
            disabled={busy || (!turns.length && !reply && !stopped)}
            onClick={clear}
          >
            <Trash2 />
          </button>
        </div>
      </div>
      <div className="chat plan-chat">
        <div
          className={'plan-log' + (!turns.length && !busy && !reply ? ' blank' : '')}
          role="log"
          aria-label="对话内容"
          ref={log}
          onScroll={(e) => {
            const el = e.currentTarget
            pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 64
          }}
        >
          {!turns.length && !busy && !reply && (
            <div className="plan-log-empty">
              <p aria-busy={loading}>
                {loading ? '正在读取可用模型' : models.length ? '从一条消息开始' : '等待可用模型'}
              </p>
              <small>本页保留当前对话，刷新或切换账号会清空内容。</small>
            </div>
          )}
          {turns.map((turn, i) => (
            <p className={'plan-bubble ' + turn.role} key={i}>
              {turn.content}
            </p>
          ))}
          {pending && <p className="plan-bubble user pending">{pending}</p>}
          {(reply || pending) && (
            <p className="plan-bubble assistant">
              {reply || (
                <span role="status" className="loading-label">
                  正在回答…
                </span>
              )}
              {!busy && reply && <small>未完成 · 不计入后续上下文</small>}
            </p>
          )}
        </div>
        <form
          className="plan-form"
          onSubmit={(e) => {
            e.preventDefault()
            void send()
          }}
        >
          {problem && (
            <div className="stack-sm warning" role="alert">
              {problem.reason}
              {problem.limit && (
                <div className="row wrap">
                  <ManageUsage primary />
                  <button type="button" className="btn" onClick={() => setReload((n) => n + 1)}>
                    重新检查
                  </button>
                </div>
              )}
              {!problem.limit && !models.length && (
                <button className="text-link" type="button" onClick={() => setReload((n) => n + 1)}>
                  重新读取模型
                </button>
              )}
            </div>
          )}
          {stopped && <p role="status">已停止回答。已生成的内容仍可能计入套餐用量。</p>}
          {maxTurns && <p className="warning">请先清空对话，再开始新的会话。</p>}
          <div className="row plan-compose">
            <textarea
              aria-label="发送给 ChatGPT 的消息"
              rows={2}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              maxLength={24000}
              disabled={busy || maxTurns}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void send()
                }
              }}
              placeholder="输入消息，Shift + Enter 换行"
            />
            {busy ? (
              <button
                key="stop"
                type="button"
                className="btn primary"
                onClick={(e) => {
                  e.preventDefault()
                  controller.current?.abort()
                }}
              >
                <Square />
                停止
              </button>
            ) : (
              <button key="send" type="submit" className="btn primary" disabled={!canSend}>
                <ArrowUp />
                发送
              </button>
            )}
          </div>
          <div className="row wrap between plan-chat-foot">
            <small>正在使用 ChatGPT 套餐 · 发送会消耗额度</small>
            <ManageUsage />
          </div>
        </form>
      </div>
    </section>
  )
}
