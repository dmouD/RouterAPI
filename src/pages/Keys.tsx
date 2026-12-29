import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { ArrowRight, Copy, KeyRound, Plus, Trash2 } from 'lucide-react'
import { message, post, secretValue } from '../lib/api'
import { usePlans } from '../components/usePlans'
import { EditKey, PermissionFields } from '../components/KeyPermissions'
import { limitsSummary, newKeyDraft, planCatalog, readPermissions } from '../lib/key-permissions'
import { resourceFull } from '../lib/quota-form'
import { type ApiKey } from '../lib/workspace'
import { clients, planClients } from '../lib/examples'
import { useWorkspace } from '../components/Workspace'
import {
  Choices,
  Confirm,
  CopyButton,
  Empty,
  LoadError,
  Modal,
  PageTitle,
  Refresh,
  Select,
  type Confirmation,
} from '../components/ui'
import '../styles/resources.css'
import '../styles/keys.css'

const perPage = 10
function CreateKey({
  close,
  created,
  initialPlan,
  initialChannelId,
}: {
  close: () => void
  created: () => void
  initialPlan: boolean
  initialChannelId?: string
}) {
  const { workspace: w, refresh } = useWorkspace()
  const [plan, setPlan] = useState(initialPlan)
  const scope = plan ? 'chatgpt' : 'api'
  const [draft, setDraft] = useState(() => newKeyDraft(w.channels, scope, initialChannelId))
  const { permissions, issue: permissionIssue } = readPermissions(draft, w.channels, scope)
  const [consent, setConsent] = useState(false)
  const full = resourceFull(w.user, 'keys')
  const { personal: state, issue, retry } = usePlans({ enabled: !full })
  const models =
    plan && state?.local
      ? planCatalog(w, state.profiles, state.poolPolicy ?? w.user.planPolicy, {
          scope,
          ...permissions,
        }).models
      : []
  const [name, setName] = useState('')
  const [result, setResult] = useState<{ value: string; remote: boolean }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const duplicate = w.keys.some((key) => key.name === name.trim())
  const invalid =
    full ||
    busy ||
    !name.trim() ||
    duplicate ||
    !!permissionIssue ||
    (plan && (!consent || !state?.local))
  async function create() {
    if (invalid) return
    setBusy(true)
    setError('')
    try {
      const data = await post(
        'keys/create',
        { name: name.trim(), scope, ...permissions, confirm: plan ? true : undefined },
        secretValue,
      )
      // 签发后可能已用完最后一个名额，此时不再请求套餐状态，回执仍要保留正确的部署说明。
      setResult({ value: data.value, remote: !!state?.remote })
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
            ? result.remote
              ? '仅限本人调用当前部署的 ChatGPT 套餐号池。请勿分享密钥或放入公开代码。'
              : '仅限本人在本机调用 ChatGPT 套餐号池。请勿分享密钥或放入公开代码。'
            : '此密钥可通过授权渠道调用 API Key 账号并消耗上游额度。请妥善保管。'
        }
      >
        <div className="stack">
          <div className="note">
            <code className="secret-text">{result.value}</code>
          </div>
          <div className="dialog-actions">
            <CopyButton value={result.value}>复制密钥</CopyButton>
            <Link to={plan ? '/guide?scope=chatgpt' : '/guide'} className="btn primary">
              打开接入指南
              <ArrowRight />
            </Link>
          </div>
        </div>
      </Modal>
    )
  if (full) return null
  return (
    <Modal
      title="创建 API 密钥"
      onClose={() => {
        if (!busy) close()
      }}
      description="建议为每台设备或每个工具单独创建密钥，方便查看用量和停用。"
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
            disabled={busy}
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
          快捷命名
          {['主力开发机 Codex', '办公室终端', '笔记本 CLI'].map((s) => (
            <button
              key={s}
              className="chip"
              type="button"
              disabled={busy}
              onClick={() => setName(s)}
            >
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
          <Select
            label="号池类型"
            value={scope}
            onChange={(v) => {
              if (v === scope) return
              setPlan(v === 'chatgpt')
              setDraft(newKeyDraft(w.channels, v === 'chatgpt' ? 'chatgpt' : 'api'))
              setConsent(false)
              setError('')
            }}
            disabled={busy}
            options={[
              { value: 'api', label: 'API Key 账号' },
              {
                value: 'chatgpt',
                label: state?.remote ? 'ChatGPT 套餐号池 · 远程' : 'ChatGPT 套餐号池 · 本机',
                disabled: state?.local === false,
              },
            ]}
          />
        </label>
        {(!plan || state?.local) && (
          <PermissionFields
            draft={draft}
            scope={scope}
            issue={permissionIssue}
            disabled={busy}
            change={(next) => {
              setDraft(next)
              setConsent(false)
              setError('')
            }}
          />
        )}
        {plan ? (
          issue ? (
            <LoadError issue={issue} retry={retry} />
          ) : state?.local === false ? (
            <p role="alert" className="warning">
              当前部署未开启远程 ChatGPT 套餐，请在本机工作空间创建或联系管理员启用{' '}
              <code>ROUTER_ALLOW_REMOTE_PLAN=1</code>。
            </p>
          ) : (
            <>
              <div className="note">
                {state
                  ? models.length
                    ? '当前有 ' + models.length + ' 个通过质检的模型。'
                    : '暂无可用模型，请核对渠道、模型白名单和账号入池状态。'
                  : '正在读取套餐号池…'}
                此密钥只支持{state?.remote ? '当前部署的' : '本机'} Models 和 Responses 接口。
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
          <p>仅调用所选渠道内的 API Key 账号，不会使用 ChatGPT 套餐。</p>
        )}
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={close} disabled={busy}>
            取消
          </button>
          <button disabled={invalid} className="btn primary">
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
  const full = resourceFull(w.user, 'keys')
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
  const initialChannelId = params.get('channel') ?? undefined
  const openFromLink = initialPlan || initialChannelId !== undefined
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState('')
  const editKey = w.keys.find((k) => k.id === editing)
  const channelNames = new Map(w.channels.map((c) => [c.id, c.name]))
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
    <button className="btn primary" disabled={full} onClick={() => setCreating(true)}>
      <Plus />
      创建密钥
    </button>
  )
  const [clientScope, setClientScope] = useState('API Key')
  const activeCount = w.keys.filter((k) => k.active).length
  const clientRows =
    clientScope === 'API Key'
      ? clients.map((t, i) => ({
          name: t,
          desc: ['配置模型提供方并在终端启动', '一键导入或手动导入 JSON', '发送流式请求'][i] ?? '',
        }))
      : planClients.map((t, i) => ({
          name: t,
          desc: ['流式调用示例', 'OpenAI Python SDK', 'OpenAI Node.js SDK'][i] ?? '',
        }))
  return (
    <div className="keys-page">
      <PageTitle title="API 密钥">
        <div data-tour="create">{createButton}</div>
      </PageTitle>
      {full && (
        <div className="warning" role="status">
          工作空间密钥已达到 {w.user.quotas.keys}{' '}
          把上限。普通和套餐密钥共用名额，已停用的密钥也占用名额。
        </div>
      )}
      <section className="key-block">
        <div className="sub">
          <h2>工作空间密钥</h2>
          <div className="row wrap key-sub-actions">
            <small>{activeCount} 把已启用</small>
            <Refresh />
          </div>
        </div>
        <section className="list key-list" data-tour="keylist" aria-label="工作空间密钥列表">
          {!list.length ? (
            <Empty icon={KeyRound} title={full ? '暂无工作空间密钥' : '创建你的第一把 API 密钥'}>
              {full
                ? '如需增加名额，请联系管理员。'
                : '为每台设备或每个工具单独创建密钥，便于查看用量和停用。'}
            </Empty>
          ) : (
            list.map((k) => (
              <div className="record keyrow" key={k.id}>
                <div className="identity">
                  <KeyRound size={20} aria-hidden="true" />
                  <div>
                    <b>{k.name}</b>
                    <small>
                      <time dateTime={new Date(k.createdAt).toISOString()}>
                        {new Date(k.createdAt).toLocaleString('zh-CN')}
                      </time>
                    </small>
                    <small>
                      {k.channelIds.length === 1
                        ? (channelNames.get(k.channelIds[0]) ?? '渠道不可用')
                        : k.channelIds.length + ' 个渠道'}
                      {' · '}
                      {limitsSummary(k)}
                    </small>
                  </div>
                </div>
                <span className="key-code">
                  <code>rp-••••{k.hint}</code>
                  <small>{k.scope === 'chatgpt' ? 'ChatGPT 套餐' : 'API Key 账号'}</small>
                </span>
                <span className={'status' + (k.active ? '' : ' off')}>
                  <i />
                  {k.active ? '已启用' : '已停用'}
                </span>
                <div className="row wrap key-actions">
                  {k.active && (
                    <Link
                      className="text-link"
                      aria-label={k.name + ' 接入指南'}
                      to={'/guide?scope=' + k.scope + '&keyId=' + encodeURIComponent(k.id)}
                    >
                      接入指南
                    </Link>
                  )}
                  <button
                    className="btn small"
                    aria-label={'编辑密钥权限 ' + k.name}
                    disabled={!w.channels.some((c) => c.scope === k.scope)}
                    onClick={() => setEditing(k.id)}
                  >
                    权限
                  </button>
                  <button className="btn small" disabled={!k.active} onClick={() => void reveal(k)}>
                    <Copy /> 查看并复制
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
                              : `停用「${k.name}」将中断此密钥正在进行的网关请求，拒绝后续请求并取消相关定时测试。`,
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
                            : `永久删除「${k.name}」？将中断此密钥正在进行的网关请求并取消相关定时测试。已有使用记录将保留。`,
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
        </section>
        {last > 1 && (
          <div className="between key-pager">
            <small>共 {w.keys.length} 把密钥</small>
            <div className="row pager">
              <button
                className="btn small"
                disabled={current <= 1}
                onClick={() => setPage(current - 1)}
              >
                上一页
              </button>
              <small>
                {current} / {last}
              </small>
              <button
                className="btn small"
                disabled={current >= last}
                onClick={() => setPage(current + 1)}
              >
                下一页
              </button>
            </div>
          </div>
        )}
      </section>
      <section className="key-block key-clients">
        <div className="sub">
          <h2>配置客户端</h2>
          <div className="row wrap">
            <Choices
              items={['API Key', '套餐 API']}
              value={clientScope}
              change={setClientScope}
              label="客户端密钥类型"
              variant="seg"
            />
            <Link
              className="text-link"
              to={clientScope === '套餐 API' ? '/guide?scope=chatgpt' : '/guide'}
            >
              打开接入指南
            </Link>
          </div>
        </div>
        <div className="list">
          {clientRows.map((row, i) => (
            <div className="record pref" key={row.name}>
              <div>
                <b>{row.name}</b>
                <small>{row.desc}</small>
              </div>
              <Link
                className="text-link"
                aria-label={'打开' + row.name + '接入指南'}
                to={
                  clientScope === '套餐 API'
                    ? `/guide?scope=chatgpt&client=${i}`
                    : `/guide?scope=api&client=${i}`
                }
              >
                打开接入指南
                <ArrowRight size={14} aria-hidden="true" />
              </Link>
            </div>
          ))}
        </div>
      </section>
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
      {editKey && <EditKey apiKey={editKey} close={() => setEditing('')} />}
      {(creating || openFromLink) && (
        <CreateKey
          key={params.toString()}
          initialPlan={initialPlan}
          initialChannelId={initialChannelId}
          close={() => {
            setCreating(false)
            if (openFromLink) setParams({}, { replace: true })
          }}
          created={() => setPage(1)}
        />
      )}
      <Confirm value={pending} close={() => setPending(null)} />
    </div>
  )
}
