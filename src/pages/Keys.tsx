import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { ArrowRight, Key, Plus, SquareTerminal, Trash2 } from 'lucide-react'
import { message, post, secretValue } from '../lib/api'
import { usePlans } from '../components/usePlans'
import { poolModels } from '../lib/chatgpt'
import { type ApiKey } from '../lib/workspace'
import { useWorkspace } from '../components/Workspace'
import {
  Confirm,
  CopyButton,
  Empty,
  LoadError,
  Modal,
  PageTitle,
  Refresh,
  type Confirmation,
} from '../components/ui'
import '../styles/resources.css'

const perPage = 10
function CreateKey({
  close,
  created,
  initialPlan,
}: {
  close: () => void
  created: () => void
  initialPlan: boolean
}) {
  const { workspace: w, refresh } = useWorkspace()
  const [plan, setPlan] = useState(initialPlan)
  const [consent, setConsent] = useState(false)
  const { personal: state, issue, retry } = usePlans()
  const models = poolModels(state?.profiles ?? [], w.lines)
  const [name, setName] = useState('')
  const [result, setResult] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const duplicate = w.keys.some((key) => key.name === name.trim())
  async function create() {
    if (!name.trim() || duplicate || busy || (plan && (!consent || !state?.local))) return
    setBusy(true)
    setError('')
    try {
      const data = await post(
        'keys/create',
        { name: name.trim(), scope: plan ? 'chatgpt' : 'api', confirm: plan ? true : undefined },
        secretValue,
      )
      setResult(data.value)
      await refresh(true)
      created()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  if (result)
    return (
      <Modal
        title="API 密钥已创建"
        onClose={close}
        description={
          plan
            ? '仅限本人在本机调用 ChatGPT 套餐号池。请勿分享密钥或放入公开代码。'
            : '此密钥可调用你的 API Key 账号并消耗上游额度。请妥善保管。'
        }
      >
        <div className="stack">
          <div className="note">
            <code className="secret-text">{result}</code>
          </div>
          <div className="dialog-actions">
            <CopyButton value={result}>复制密钥</CopyButton>
            <Link to={plan ? '/guide?scope=chatgpt' : '/guide'} className="btn primary">
              打开接入指南
              <ArrowRight />
            </Link>
          </div>
        </div>
      </Modal>
    )
  return (
    <Modal
      title="创建 API 密钥"
      onClose={close}
      description="为不同设备或工具分配独立的密钥名称以便审计管理"
    >
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          create()
        }}
      >
        <label className="field">
          密钥名称
          <input
            maxLength={64}
            required
            data-focus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="例如：工作电脑 Codex"
          />
        </label>
        {duplicate && (
          <div className="warning" role="alert">
            已有同名密钥，请更换名称。
          </div>
        )}
        <div className="row wrap muted">
          快捷命名：
          {['主力开发机 Codex', '办公室终端', '笔记本 CLI'].map((s) => (
            <button key={s} className="chip" type="button" onClick={() => setName(s)}>
              {s}
            </button>
          ))}
        </div>
        {error && (
          <p role="alert" className="warning">
            {error}
          </p>
        )}
        <label className="field">
          号池类型
          <select
            value={plan ? 'chatgpt' : 'api'}
            onChange={(e) => {
              setPlan(e.target.value === 'chatgpt')
              setConsent(false)
            }}
            disabled={busy}
          >
            <option value="api">API Key 账号</option>
            <option value="chatgpt" disabled={state?.local === false}>
              ChatGPT 套餐号池 · 本机
            </option>
          </select>
        </label>
        {plan ? (
          issue ? (
            <LoadError issue={issue} retry={retry} />
          ) : state?.local === false ? (
            <p role="alert" className="warning">
              套餐密钥只能在本机工作空间创建。
            </p>
          ) : (
            <>
              <div className="note">
                {state
                  ? models.length
                    ? '当前有 ' + models.length + ' 个通过质检的模型。'
                    : '暂无可用模型，请在「我的号池」核对线路、质检和入池状态。'
                  : '正在读取套餐号池…'}
                此密钥只支持本机 Models 和 Responses 接口。
              </div>
              <label className="consent">
                <input
                  type="checkbox"
                  checked={consent}
                  disabled={busy}
                  onChange={(e) => setConsent(e.target.checked)}
                />
                我确认仅供本人使用，允许此密钥消耗已加入号池的 ChatGPT 套餐额度或点数。
              </label>
            </>
          )
        ) : (
          <p>只调用已授权的 API Key 账号，不会使用 ChatGPT 套餐。</p>
        )}
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={close}>
            取消
          </button>
          <button
            disabled={busy || !name.trim() || duplicate || (plan && (!consent || !state?.local))}
            className="btn primary"
          >
            <Plus />
            创建密钥
          </button>
        </div>
      </form>
    </Modal>
  )
}

export function Keys() {
  const { workspace: w, perform, notify } = useWorkspace()
  const [exported, setExported] = useState<{ id: string; value: string }>()
  useEffect(() => {
    if (exported && !w.keys.some((k) => k.active && k.id === exported.id)) setExported(undefined)
  }, [w.keys, exported])
  async function reveal(key: ApiKey) {
    try {
      const data = await post('keys/reveal', { id: key.id }, secretValue)
      setExported({ id: key.id, value: data.value })
    } catch (e) {
      notify(message(e), true)
    }
  }
  const [params, setParams] = useSearchParams()
  const initialPlan = params.get('scope') === 'chatgpt'
  const [creating, setCreating] = useState(false)
  const [pending, setPending] = useState<Confirmation | null>(null)
  const [page, setPage] = useState(1)
  const last = Math.max(1, Math.ceil(w.keys.length / perPage))
  const current = Math.min(page, last)
  const list = w.keys.slice((current - 1) * perPage, current * perPage)
  function toggle(k: ApiKey) {
    void perform(
      k.active ? 'keys/disable' : 'keys/enable',
      { id: k.id },
      k.active ? '密钥已停用' : '密钥已启用',
    )
  }
  const createButton = (
    <button className="btn primary" onClick={() => setCreating(true)}>
      <Plus />
      创建密钥
    </button>
  )
  return (
    <>
      <PageTitle
        icon={Key}
        eyebrow="PRIVATE CREDENTIALS"
        title="API 密钥"
        description="为每个客户端选择一个号池。API Key 账号与本机 ChatGPT 套餐使用不同的密钥。"
      >
        <div data-tour="create">{createButton}</div>
      </PageTitle>
      <section className="panel" data-tour="keylist">
        <div className="panel-head">
          <h2>
            我的密钥 <span className="badge count">{w.keys.length}</span>
          </h2>
          <Refresh />
        </div>
        {!list.length ? (
          <Empty icon={Key} title="创建你的第一把 API 密钥" action={createButton}>
            完成账号授权与模型质检后，即可使用此处创建的密钥连接 Codex 或 Responses API。
          </Empty>
        ) : (
          list.map((k) => (
            <div className="resource-row" key={k.id}>
              <div>
                <div className="row wrap">
                  <b>{k.name}</b>
                  <span className="badge">
                    {k.scope === 'chatgpt' ? 'ChatGPT 套餐 · 本机' : 'API Key 账号'}
                  </span>
                  <span className={'badge ' + (k.active ? 'green' : '')}>
                    {k.active ? '已启用' : '已停用'}
                  </span>
                </div>
                <small>
                  rp-••••{k.hint} · {new Date(k.createdAt).toLocaleString('zh-CN')}
                </small>
              </div>
              <div className="row wrap">
                {k.scope === 'chatgpt' && (
                  <Link className="btn small" to="/guide?scope=chatgpt">
                    接入指南
                  </Link>
                )}
                <button className="btn small" disabled={!k.active} onClick={() => void reveal(k)}>
                  查看并复制
                </button>
                {k.active ? (
                  <button
                    className="btn small"
                    onClick={() =>
                      setPending({
                        title: '停用密钥',
                        description:
                          k.scope === 'chatgpt'
                            ? '停用将中断此密钥正在进行的套餐 API 调用，并拒绝后续请求。'
                            : `「${k.name}」停用后，新的 API 请求将被拒绝，相关定时测试也将取消。`,
                        confirm: '停用',
                        action: () => toggle(k),
                      })
                    }
                  >
                    停用
                  </button>
                ) : (
                  <button className="btn small" onClick={() => toggle(k)}>
                    启用
                  </button>
                )}
                <button
                  className="icon-button"
                  aria-label={'删除密钥 ' + k.name}
                  onClick={() =>
                    setPending({
                      title: '删除密钥',
                      description:
                        k.scope === 'chatgpt'
                          ? '删除后会中断当前套餐 API 调用，已有使用记录将保留。'
                          : `永久删除「${k.name}」？已有使用记录将保留，相关定时测试将取消。`,
                      confirm: '删除',
                      action: () => void perform('keys/delete', { id: k.id }, '已删除密钥'),
                    })
                  }
                >
                  <Trash2 />
                </button>
              </div>
            </div>
          ))
        )}
        <div className="panel-foot">
          共 {w.keys.length} 把密钥
          <div className="row">
            <button
              className="btn small"
              disabled={current <= 1}
              onClick={() => setPage(current - 1)}
            >
              上一页
            </button>
            <b className="page-number">{current}</b>
            <button
              className="btn small"
              disabled={current >= last}
              onClick={() => setPage(current + 1)}
            >
              下一页
            </button>
          </div>
        </div>
      </section>
      <div className="panel key-hint">
        <span className="symbol">
          <SquareTerminal />
        </span>
        <div>
          <h3>准备好配置客户端了吗？</h3>
          <p>前往接入指南一键复制当前站点的 Codex CLI 配置文件与 Responses API 示例。</p>
        </div>
        <Link to="/guide" className="btn">
          打开接入指南
          <ArrowRight />
        </Link>
      </div>
      {exported && w.keys.some((k) => k.id === exported.id && k.active) && (
        <Modal
          title="查看 API 密钥"
          description="仅在可信客户端中使用这把密钥。"
          onClose={() => setExported(undefined)}
        >
          <div className="stack">
            <code className="secret-text">{exported.value}</code>
            <CopyButton value={exported.value} className="primary">
              复制密钥
            </CopyButton>
          </div>
        </Modal>
      )}
      {(creating || initialPlan) && (
        <CreateKey
          initialPlan={initialPlan}
          close={() => {
            setCreating(false)
            if (initialPlan) setParams({}, { replace: true })
          }}
          created={() => setPage(1)}
        />
      )}
      <Confirm value={pending} close={() => setPending(null)} />
    </>
  )
}
