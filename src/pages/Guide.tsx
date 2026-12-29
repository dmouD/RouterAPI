import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import * as z from 'zod/mini'
import { message, post, secretValue } from '../lib/api'
import { Link, useSearchParams } from 'react-router'
import { ArrowUpRight, Check, CirclePlay, Globe, RefreshCw } from 'lucide-react'
import { usePlans } from '../components/usePlans'
import {
  apiProtocols,
  chatCompatibility,
  guideAccounts,
  planCatalog,
  protocolNames,
} from '../lib/key-permissions'
import { useWorkspace } from '../components/Workspace'
import { resourceFull } from '../lib/quota-form'
import {
  Choices,
  CopyButton,
  LoadingBlock,
  LoadError,
  Modal,
  PageTitle,
  Select,
  TextLink,
} from '../components/ui'
import {
  availableAccounts,
  catalog,
  readySteps,
  type ApiKey,
  type Channel,
  type KeyScope,
} from '../lib/workspace'
import {
  baseUrl,
  planClientFor,
  planClientInfo,
  planClients,
  planExample,
  planSwitchConfig,
  clients,
  codexConfig,
  importConfig,
  importLink,
  launchCommand,
  requestCommand,
  terminals,
  type Client,
  type Terminal,
  type Tool,
} from '../lib/examples'
import '../styles/guide.css'

const base = baseUrl(window.location.origin)
const scopeOptions = ['API Key', '套餐 API'] as const

function Endpoint({ address }: { address: string }) {
  return (
    <div className="endpoint address" data-tour="base">
      <span>
        <Globe size={15} aria-hidden="true" />
        接口地址
      </span>
      <code>{address}</code>
      {address === base && (
        <CopyButton value={base} className="small" label="复制接口地址">
          复制地址
        </CopyButton>
      )}
    </div>
  )
}

function CodeBlock({
  title,
  code,
  label,
  copy = '复制',
  disabled = false,
}: {
  title: string
  code: string
  label?: string
  copy?: string
  disabled?: boolean
}) {
  return (
    <div className="code code-block">
      <div className="between">
        <b>{title}</b>
        <CopyButton className="bare small" label={label} value={code} disabled={disabled}>
          {copy}
        </CopyButton>
      </div>
      <pre tabIndex={0} aria-label={title}>
        <code key={code}>{code}</code>
      </pre>
    </div>
  )
}

function useGuideKey(scope: KeyScope) {
  const { workspace } = useWorkspace()
  const [params, setParams] = useSearchParams()
  const keys = workspace.keys.filter((k) => k.active && k.scope === scope)
  const requested = params.get('keyId')
  const active = requested ? keys.find((k) => k.id === requested) : keys[0]
  function change(id: string) {
    if (requested === id) return
    const next = new URLSearchParams(params)
    next.set('keyId', id)
    setParams(next, { replace: true })
  }
  return { keys, active, change, missing: !!requested && !active }
}

function GuideKey({ keys, active, change, missing }: ReturnType<typeof useGuideKey>) {
  if (!keys.length && !missing) return null
  return (
    <div className="field">
      示例密钥
      <Select
        label="示例密钥"
        value={active?.id ?? ''}
        disabled={!keys.length}
        onChange={change}
        options={[
          ...(missing ? [{ value: '', label: '密钥不可用', disabled: true }] : []),
          ...keys.map((k) => ({ value: k.id, label: k.name })),
        ]}
      />
      <small>
        {missing
          ? '所选密钥已不可用，请重新选择。'
          : '仅展示此密钥获准使用的模型，示例使用占位密钥。'}
      </small>
    </div>
  )
}

function UpstreamProtocols({ protocols }: { protocols: Channel['protocol'][] }) {
  if (!protocols.length) return null
  const chat = protocols.includes('chat_completions')
  return (
    <div className={chat ? 'warning' : 'guide-note'} aria-live="polite">
      上游协议 · {protocols.map((protocol) => protocolNames[protocol]).join('、')}
      {chat && <p>{chatCompatibility}</p>}
    </div>
  )
}

function ImportCard({
  tool,
  keys,
  active,
  change,
  model,
  models,
  protocols,
}: {
  tool: Tool
  keys: ApiKey[]
  active?: ApiKey
  change: (id: string) => void
  model: string
  models: string[]
  protocols: Channel['protocol'][]
}) {
  const { workspace } = useWorkspace()
  const [open, setOpen] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [busy, setBusy] = useState(false)
  const config = importConfig(tool, base, model, models)
  async function send(copy: boolean) {
    if (!active || !model || busy || !open) return
    setBusy(true)
    setFeedback('')
    try {
      const { value } = await post('keys/reveal', { id: active.id }, secretValue)
      if (copy) {
        await navigator.clipboard.writeText(importConfig(tool, base, model, models, value))
        setFeedback('已复制含密钥的 JSON，使用后请及时清空剪贴板。')
      } else {
        const url = importLink(tool, base, model, models, value)
        if (url.length > 8000) {
          setFeedback('模型目录较长，请使用下方的 JSON 手动导入。')
          return
        }
        window.location.assign(url)
        setFeedback(
          '已请求打开客户端，请在客户端确认结果。若无反应，请检查是否已安装或改用手动导入。',
        )
      }
    } catch (e) {
      setFeedback(
        e instanceof DOMException ? '浏览器阻止了操作，请检查剪贴板或外部协议权限。' : message(e),
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="import-entry">
      {active ? (
        <button
          type="button"
          className="btn importBtn"
          aria-label={'导入 ' + tool}
          onClick={() => {
            // 导入期间固定用户看到的密钥，防止刷新后使用另一把新密钥。
            change(active.id)
            setFeedback('')
            setOpen(true)
          }}
        >
          <span>{tool}</span>
          <ArrowUpRight size={15} aria-hidden="true" />
        </button>
      ) : keys.length ? (
        <button className="btn importBtn" type="button" disabled>
          导入 {tool}
        </button>
      ) : (
        <TextLink to="/keys">
          {resourceFull(workspace.user, 'keys') ? '管理 API 密钥' : '前往创建 API 密钥'}
        </TextLink>
      )}
      {active && open && (
        <Modal
          title={'导入 ' + tool}
          description={
            '你选择了「' +
            active.name +
            '」。下方仅预览占位配置，确认打开客户端或复制时会包含此工作空间密钥。请仅在本机信任的应用中操作。'
          }
          onClose={() => {
            if (!busy) setOpen(false)
          }}
          size="wide"
        >
          <div className="field">
            使用我的 API 密钥
            <Select
              label="使用我的 API 密钥"
              value={active.id}
              disabled={busy}
              onChange={(next) => {
                change(next)
                setFeedback('')
              }}
              options={keys.map((k) => ({ value: k.id, label: k.name }))}
            />
          </div>
          <UpstreamProtocols protocols={protocols} />
          <CodeBlock
            title={tool + ' · 脱敏预览'}
            code={config}
            label="复制模板"
            copy="复制模板"
            disabled={!model}
          />
          {!model && (
            <p role="status" className="warning">
              此密钥暂无可用模型，请核对渠道和密钥权限。
            </p>
          )}
          <p className="guide-note">
            外部协议链接可能被系统或客户端记录。建议为此客户端单独创建密钥。
          </p>
          {feedback && (
            <p className="note" role="status">
              {feedback}
            </p>
          )}
          <div className="dialog-actions">
            <button className="btn" disabled={busy || !model} onClick={() => void send(true)}>
              复制含密钥的 JSON
            </button>
            <button
              className="btn primary"
              disabled={busy || !model}
              onClick={() => void send(false)}
            >
              打开 {tool}
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}

function Tabs({ value, change }: { value: Client; change: (next: Client) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  function onKey(e: KeyboardEvent) {
    const i = clients.indexOf(value)
    const next = (
      { ArrowLeft: (i + 2) % 3, ArrowRight: (i + 1) % 3, Home: 0, End: 2 } as Record<string, number>
    )[e.key]
    if (next === undefined) return
    e.preventDefault()
    change(clients[next])
    ref.current?.querySelectorAll('button')[next].focus()
  }
  return (
    <div
      className="guide-tabs railTabs under"
      role="tablist"
      aria-label="客户端"
      ref={ref}
      onKeyDown={onKey}
    >
      {clients.map((item, i) => (
        <button
          key={item}
          type="button"
          role="tab"
          id={'tab-' + i}
          aria-controls="client-panel"
          aria-selected={item === value}
          tabIndex={item === value ? 0 : -1}
          onClick={() => change(item)}
        >
          {item}
        </button>
      ))}
    </div>
  )
}

function Example({ step, title, children }: { step: number; title: string; children: ReactNode }) {
  return (
    <section className="stepBlock">
      <h2>
        <i>{step}</i>
        {title}
      </h2>
      <div className="guide-step-body">{children}</div>
    </section>
  )
}

function Examples({
  model,
  models,
  setModel,
  protocols,
}: {
  model: string
  models: string[]
  setModel: (model: string) => void
  protocols: Channel['protocol'][]
}) {
  const [tab, setTab] = useState<Client>('Codex CLI')
  const [terminal, setTerminal] = useState<Terminal>('PowerShell')
  const win = terminal === 'PowerShell'
  const modelLabel = (tab === 'HTTP Responses API' ? '普通目录' : 'Codex ') + '可见模型'
  return (
    <div className="stack guide-main" data-tour="examples">
      <Tabs value={tab} change={setTab} />
      <div className="row wrap guide-controls">
        <div className="field guide-model-field">
          {modelLabel}
          <Select
            label={modelLabel}
            disabled={!models.length}
            value={model}
            onChange={setModel}
            options={
              models.length
                ? models.map((m) => ({ value: m, label: m }))
                : [{ value: '', label: '暂无可见模型', disabled: true }]
            }
          />
        </div>
        {tab !== 'Cockpit Tools' && (
          <div className="field guide-terminal-field">
            终端环境
            <Choices label="终端环境" items={terminals} value={terminal} change={setTerminal} />
          </div>
        )}
      </div>
      <UpstreamProtocols protocols={protocols} />
      <div
        className="guide-detail stack"
        key={tab}
        role="tabpanel"
        id="client-panel"
        aria-labelledby={'tab-' + clients.indexOf(tab)}
      >
        {tab === 'Codex CLI' && (
          <>
            <Example step={1} title="配置模型提供方">
              <p>
                合并到{' '}
                <code>{win ? '%USERPROFILE%\\.codex\\config.toml' : '~/.codex/config.toml'}</code>
                ，保留原有设置。
              </p>
              <CodeBlock
                title="config.toml"
                label="复制 Codex 配置"
                copy="复制配置"
                code={codexConfig(base, model)}
                disabled={!model}
              />
            </Example>
            <Example step={2} title="设置密钥并启动 Codex">
              <p>
                把 <code>YOUR_API_KEY</code> 换成工作空间签发的密钥，再在本机终端运行。
              </p>
              <CodeBlock
                title={win ? 'PowerShell' : 'Bash / Zsh'}
                label="复制启动命令"
                copy="复制命令"
                code={launchCommand(terminal)}
              />
              <p className="guide-note">
                请仅在你信任的本地开发环境中配置密钥，切勿将真实密钥提交至 Git 仓库。
              </p>
            </Example>
          </>
        )}
        {tab === 'Cockpit Tools' && (
          <>
            <Example step={1} title="通过链接导入">
              <p>
                在本机运行 Cockpit Tools，在右侧「一键导入」中选择已启用的 API 密钥。客户端可通过{' '}
                <code>cockpit-tools://import?provider=codex</code> 接收接口地址、Responses
                协议和当前 Codex 模型目录。请在确认窗口中核对密钥名称和目标客户端。
              </p>
            </Example>
            <Example step={2} title="无法唤起客户端时，手动导入 JSON">
              <p>
                在 Cockpit Tools 中选择 <strong>Codex → 添加账号 → JSON 导入</strong>
                。模板使用占位密钥，粘贴后请替换。
              </p>
              <CodeBlock
                title="Cockpit Tools · Codex API Key JSON（脱敏预览）"
                code={importConfig('Cockpit Tools', base, model, models)}
                label="复制 JSON"
                copy="复制 JSON"
                disabled={!model}
              />
            </Example>
          </>
        )}
        {tab === 'HTTP Responses API' && (
          <Example step={1} title="发起流式 Responses 请求">
            <p>
              先在当前终端设置环境变量 <code>OPENAI_API_KEY</code>
              ，填入工作空间密钥。下面的请求将通过绑定的 ISP 调用上游，可能会消耗额度。
            </p>
            <CodeBlock
              title={win ? 'PowerShell (curl.exe)' : 'Bash / Zsh (curl)'}
              label="复制请求代码"
              code={requestCommand(terminal, base, model)}
              disabled={!model}
            />
            <p className="guide-note">
              流式客户端应监听并等待完整的 <code>response.completed</code> 事件，仅收到 HTTP 200
              状态头并不代表完整推理已结束。
            </p>
          </Example>
        )}
      </div>
    </div>
  )
}

function Checklist() {
  const { workspace } = useWorkspace()
  const done = readySteps(workspace)
  const steps = [
    ['检测并保存 ISP 出口', '/proxy'],
    ['验证上游 API Key', '/accounts'],
    ['通过质检并启用账号', '/accounts'],
    ['启用工作空间密钥', '/keys'],
  ]
  const complete = done.filter(Boolean).length
  const next = done.indexOf(false)
  return (
    <section className="progress guide-ready" aria-label="接入进度">
      <div className="between">
        <h2>
          接入进度{' '}
          <small>
            {complete} / {steps.length}
          </small>
        </h2>
      </div>
      <ol className="flowsteps guide-steps">
        {steps.map(([label, path], i) => (
          <li key={label}>
            <Link
              to={path}
              className={done[i] ? 'complete' : ''}
              aria-current={next === i ? 'step' : undefined}
            >
              {done[i] ? (
                <i>
                  <Check size={13} aria-label="已就绪" />
                </i>
              ) : (
                <i className="unchecked">{i + 1}</i>
              )}
              <span>{label}</span>
            </Link>
          </li>
        ))}
      </ol>
    </section>
  )
}

function Protocols({ plan = false, compact = false }: { plan?: boolean; compact?: boolean }) {
  return (
    <section className="guide-protocols">
      <div className="sub">
        <h2>支持的接口</h2>
      </div>
      <code className="endpointname">GET /v1/models</code>
      <code className="endpointname">POST /v1/responses</code>
      {compact && <code className="endpointname">POST /v1/responses/compact</code>}
      <p className="guide-note">
        {plan
          ? '套餐渠道使用 OpenAI 官方接口。网关不保存对话，多轮请求请在 input 中提供必要历史。'
          : '客户端使用 Responses 接口，支持 JSON 和 SSE。工具与输入类型取决于上游。'}
        {compact && '仅原生 Responses 渠道支持 Compact。'}
      </p>
    </section>
  )
}

export function Guide() {
  const { workspace, refresh, notify } = useWorkspace()
  const [busy, setBusy] = useState(false)
  const [scope, setScope] = useState('')
  const [selected, setSelected] = useState('')
  const [params, setSearchParams] = useSearchParams()
  const selection = useGuideKey('api')
  const accounts = selection.missing ? [] : guideAccounts(workspace, selection.active)
  function changeKey(id: string) {
    selection.change(id)
    if (id !== selection.active?.id) setScope('')
  }
  async function reload() {
    setBusy(true)
    try {
      const { failed } = await post('accounts/catalog', {}, z.object({ failed: z.number() }))
      if (await refresh(true))
        notify(
          failed
            ? failed + ' 个账号刷新失败，请检查账号状态'
            : availableAccounts(workspace).length
              ? '已从上游刷新模型目录'
              : '当前没有可用账号，暂无模型',
          !!failed,
        )
    } catch (e) {
      notify(message(e), true)
    } finally {
      setBusy(false)
    }
  }
  if (params.get('scope') === 'chatgpt') return <PlanGuide />
  const activeScope = accounts.some((a) => a.id === scope) ? scope : ''
  const models = catalog(accounts, activeScope)
  const model = models.some((m) => m === selected) ? selected : (models[0] ?? '')
  const protocols = selection.missing
    ? []
    : apiProtocols(workspace.channels, selection.active, model || undefined)
  return (
    <>
      <PageTitle title="接入指南">
        <Choices
          label="接入范围"
          items={scopeOptions}
          value="API Key"
          change={(next) => {
            if (next === '套餐 API') void setSearchParams({ scope: 'chatgpt' })
          }}
        />
      </PageTitle>
      <Endpoint address={base} />
      <Checklist />
      <div className="guidelayout">
        <Examples model={model} setModel={setSelected} models={models} protocols={protocols} />
        <aside className="stack guide-aside">
          <section className="stack guide-scope">
            <div className="sub">
              <h2>账号范围</h2>
            </div>
            <GuideKey {...selection} change={changeKey} />
            <div className="field">
              模型目录
              <Select
                label="模型目录"
                disabled={!accounts.length}
                value={activeScope}
                onChange={setScope}
                options={[
                  {
                    value: '',
                    label: selection.active ? '密钥允许的所有账号' : '全池目录 · 所有可用账号',
                  },
                  ...accounts.map((a) => ({
                    value: a.id,
                    label: a.name + ' · ' + a.plan,
                  })),
                ]}
              />
            </div>
            <div>
              <button className="btn small" disabled={busy} onClick={() => void reload()}>
                <RefreshCw size={14} className={busy ? 'spin' : ''} aria-hidden="true" />
                {busy ? '刷新中…' : '刷新目录'}
              </button>
            </div>
            <small className="guide-note">
              {models.length
                ? `${models.length} 个可见模型。筛选仅影响示例和导入，实际调用取决于授权与额度。`
                : workspace.accounts.length
                  ? '暂无可用模型，请检查密钥权限、渠道、账号、线路和质检状态。'
                  : '账号池为空，请先配置 ISP 并添加账号。'}
            </small>
          </section>
          <section className="guide-imports">
            <div className="sub">
              <h2>一键导入</h2>
            </div>
            {(['Cockpit Tools', 'CC Switch'] as const).map((tool) => (
              <ImportCard
                key={selection.active ? tool : tool + '-inactive'}
                tool={tool}
                keys={selection.keys}
                active={selection.active}
                change={changeKey}
                model={model}
                models={models}
                protocols={protocols}
              />
            ))}
          </section>
          <Protocols compact={protocols.includes('responses')} />
          <div className="stack-sm guide-aside-links">
            <TextLink to="/keys">管理工作空间密钥</TextLink>
            <TextLink to="/chatgpt">ChatGPT 套餐号池</TextLink>
          </div>
        </aside>
      </div>
    </>
  )
}

function PlanSwitchGuide({ active, model, pin }: { active?: ApiKey; model: string; pin: string }) {
  const ready = !!active && !!model
  return (
    <div className="guide-detail stack switch-guide">
      <Example step={1} title="在 CC Switch 添加 Codex 供应商">
        <p>
          打开 CC Switch，选择 <strong>Codex → 直连 → 添加供应商 → 自定义配置</strong>。 Codex
          直接连接 RouterAPI，套餐账号由 RouterAPI 调度。
        </p>
        <a className="text-link switch-select" href="#plan-options">
          选择密钥、账号和模型
        </a>
        {!ready && (
          <div className="warning" role="status">
            {active
              ? '暂无可用模型。请检查密钥权限、账号入池和模型质检状态，再复制配置。'
              : '请先选择已启用的 ChatGPT 套餐密钥。普通 API Key 无法调用套餐号池。'}
            <div>
              在
              <Link className="text-link" to="/accounts">
                我的号池
              </Link>
              完成主授权、模型质检和入池， 再到
              <Link className="text-link" to="/keys">
                API 密钥
              </Link>
              创建或检查套餐密钥。
            </div>
          </div>
        )}
        <dl className="switch-fields" aria-label="CC Switch 供应商参数">
          <div>
            <dt>供应商名称</dt>
            <dd>RouterAPI Plan</dd>
          </div>
          <div>
            <dt>请求地址</dt>
            <dd>
              <code>{base}</code>
              <CopyButton label="复制供应商地址" value={base} className="small bare">
                复制
              </CopyButton>
            </dd>
          </div>
          <div>
            <dt>API Key</dt>
            <dd>
              <span>{active ? '套餐密钥「' + active.name + '」' : '请选择套餐密钥'}</span>
              <Link className="text-link" to="/keys" target="_blank" rel="noopener noreferrer">
                前往密钥页 <ArrowUpRight size={14} aria-hidden="true" />
              </Link>
            </dd>
          </div>
          <div>
            <dt>上游格式</dt>
            <dd>Responses（原生）</dd>
          </div>
          <div>
            <dt>默认模型</dt>
            <dd>
              <code>{ready ? model : '待选择'}</code>
              <CopyButton
                label="复制套餐模型"
                value={model}
                disabled={!ready}
                className="small bare"
              >
                复制
              </CopyButton>
            </dd>
          </div>
        </dl>
        <p>
          地址保留一个 <code>/v1</code>，无需追加 <code>/responses</code>
          。在密钥页找到同名的「ChatGPT 套餐」密钥，点击「查看并复制」，粘贴到 CC Switch 的 API Key
          栏。如果有模型列表，将所选模型排在第一行。
        </p>
      </Example>
      <Example step={2} title="核对 Codex 配置">
        <p>
          在 CC Switch 的 <code>config.toml</code> 编辑区核对或合并同名项，保留其他设置。 模板关闭了
          WebSocket 和自动重试。CC Switch 会在本机保存密钥，请勿分享实际配置。
        </p>
        <CodeBlock
          title="config.toml · 套餐号池"
          code={planSwitchConfig(base, ready ? model : '', ready ? pin : '')}
          disabled={!ready}
          label="复制 CC Switch 套餐配置"
          copy="复制配置"
        />
        <p className="guide-note">
          {pin
            ? ready
              ? '已用 X-RouterAPI-Profile 固定所选账号。改回按渠道分配时，请同步删除该请求头。'
              : '指定账号或密钥不可用。请重新选择，或改为「按渠道策略分配」。'
            : '默认按渠道策略分配。若要固定账号，在「选择账号」中指定后重新复制配置。'}
        </p>
      </Example>
      <Example step={3} title="切换供应商并验证">
        <p>
          保存后，在 RouterAPI Plan 卡片上点击「切换」，确认显示「使用中」。重启 Codex，打开新会话。
          确认愿意消耗套餐额度后，发送一条简短消息。
        </p>
        <p>
          在{' '}
          <Link className="text-link" to="/usage">
            使用记录
          </Link>{' '}
          中将请求类别选为「ChatGPT
          API」，核对密钥名称、模型和状态。遇到限额时先检查号池，避免重复发送。
        </p>
      </Example>
    </div>
  )
}

function PlanGuide() {
  const { workspace } = useWorkspace()
  const { profiles, personal, issue, retry } = usePlans()
  const selection = useGuideKey('chatgpt')
  const keysFull = resourceFull(workspace.user, 'keys')
  const { keys } = selection
  const [selected, setSelected] = useState('')
  const [pin, setPin] = useState('')
  const [params, setSearchParams] = useSearchParams()
  const client = planClientFor(params.get('client'))
  const policy = personal?.poolPolicy ?? workspace.user.planPolicy
  const directory = planCatalog(
    workspace,
    selection.missing ? [] : profiles,
    policy,
    selection.active,
  )
  const { paused, entries } = directory
  const pinned = entries.find((entry) => entry.profile.id === pin)
  const missingPin = !!pin && !pinned
  // 没有选中套餐密钥时，不能把全池目录误作 CC Switch 可用的模型。
  const needsKey = client === 'CC Switch' && !selection.active
  const models = needsKey ? [] : pin ? (pinned?.models ?? []) : directory.models
  const model = models.includes(selected) ? selected : (models[0] ?? '')
  return (
    <>
      <PageTitle title="接入指南">
        <Choices
          label="接入范围"
          items={scopeOptions}
          value="套餐 API"
          change={(next) => {
            if (next === 'API Key') void setSearchParams({})
          }}
        />
      </PageTitle>
      <Endpoint address={!personal ? '—' : personal.local ? base : '未开启远程套餐'} />
      {issue ? (
        <LoadError issue={issue} retry={retry} />
      ) : !personal ? (
        <LoadingBlock label="正在读取套餐号池…" />
      ) : !personal.local ? (
        <p className="warning">
          当前部署未开启远程 ChatGPT 套餐。请在本机地址使用，或由管理员配置{' '}
          <code>ROUTER_ALLOW_REMOTE_PLAN=1</code>。
        </p>
      ) : (
        <div className="guidelayout guide-plan-layout">
          <div className="stack guide-main guide-plan-code" data-tour="examples">
            <Choices
              label="套餐调用方式"
              items={planClients}
              value={client}
              change={(next) => {
                if (next === client) return
                const query = new URLSearchParams(params)
                query.set('client', planClientInfo[next].id)
                setSearchParams(query)
              }}
              variant="under"
            />
            {client === 'CC Switch' ? (
              <PlanSwitchGuide active={selection.active} model={model} pin={pin} />
            ) : (
              <>
                <p>
                  将套餐专用密钥设置为本机环境变量 <code>ROUTERAPI_PLAN_KEY</code>
                  。请勿共享密钥或将它写入前端代码。
                </p>
                <div className="guide-detail stack" key={client}>
                  <Example step={1} title="查看套餐模型">
                    <CodeBlock
                      title="GET /v1/models · Bash"
                      code={[
                        'curl "' + base + '/models"',
                        '  -H "Authorization: Bearer $ROUTERAPI_PLAN_KEY"',
                        ...(pin ? ['  -H "X-RouterAPI-Profile: ' + pin + '"'] : []),
                      ].join(' \\\n')}
                    />
                  </Example>
                  <Example step={2} title="发起套餐请求">
                    <CodeBlock
                      title={'POST /v1/responses · ' + client}
                      code={planExample(client, base, model, pin)}
                      disabled={!model}
                    />
                  </Example>
                </div>
                <p className="guide-note">
                  默认返回 JSON，传入 <code>stream: true</code> 可接收 SSE。暂不支持{' '}
                  <code>previous_response_id</code>、<code>temperature</code> 和 Compact。
                </p>
                <small className="guide-note">
                  遇到权限或额度限制时会暂停分配，请关闭客户端自动重试，并在「我的号池」核对后处理。
                </small>
              </>
            )}
          </div>
          <aside className="stack guide-aside">
            <section className="stack guide-plan-options" id="plan-options">
              <div className="sub">
                <h2>套餐 API</h2>
                <span className="badge">{personal.remote ? '远程已启用' : '仅限本机'}</span>
              </div>
              <small className="guide-note">
                {entries.length} 个已入池可用账号 · {keys.length} 把已启用的套餐密钥
              </small>
              <GuideKey {...selection} />
              {(!keys.length || !model) && (
                <div className="warning">
                  {paused
                    ? '套餐号池已暂停，请先核对账号权限和用量。'
                    : missingPin
                      ? '指定账号不可用，请检查密钥权限、绑定线路和号池状态，或手动选择其他账号。'
                      : !model && !needsKey
                        ? '请核对密钥权限和渠道出口要求，在「我的号池」完成主授权、模型质检和入池。'
                        : ''}
                  {!keys.length &&
                    (keysFull
                      ? ' 工作空间密钥名额已满，请检查已有密钥或联系管理员。'
                      : ' 请创建一把 ChatGPT 套餐密钥。')}
                </div>
              )}
              <div className="field">
                选择账号
                <Select
                  label="选择账号"
                  value={pin}
                  disabled={needsKey || (!entries.length && !pin)}
                  onChange={setPin}
                  options={[
                    { value: '', label: '按渠道策略分配' },
                    ...(missingPin
                      ? [{ value: pin, label: '指定账号不可用', disabled: true }]
                      : []),
                    ...entries.map(({ profile: p }) => ({
                      value: p.id,
                      label: p.label + ' · ' + p.email,
                    })),
                  ]}
                />
              </div>
              <div className="field">
                套餐模型
                <Select
                  label="套餐模型"
                  value={model}
                  disabled={!model}
                  onChange={setSelected}
                  options={
                    models.length
                      ? models.map((m) => ({ value: m, label: m }))
                      : [
                          {
                            value: '',
                            label: needsKey ? '请先选择套餐密钥' : '暂无可用模型',
                            disabled: true,
                          },
                        ]
                  }
                />
              </div>
              <small className="guide-note">
                套餐请求经已确认的 ISP 发出。渠道允许直连时，未绑定线路的账号由运行 RouterAPI
                的主机直连 OpenAI。指定账号时，示例会用 <code>X-RouterAPI-Profile</code>{' '}
                固定该账号。账号仍须符合密钥权限和渠道策略。
              </small>
              <div className="row wrap guide-plan-links">
                <Link className="btn small" to="/accounts">
                  管理账号
                </Link>
                <Link
                  className="btn small"
                  to={keys.length || keysFull ? '/keys' : '/keys?scope=chatgpt'}
                >
                  {keys.length ? '查看套餐密钥' : keysFull ? '管理密钥' : '创建套餐密钥'}
                </Link>
                <TextLink to="/usage">查看用量</TextLink>
              </div>
            </section>
            <Protocols plan />
            <div className="stack-sm guide-aside-links">
              <Link className="text-link" to="/tutorial?chapter=cc-switch">
                <CirclePlay size={15} aria-hidden="true" /> 套餐接入 CC Switch 视频
              </Link>
              <TextLink to="/chatgpt">ChatGPT 套餐号池</TextLink>
            </div>
          </aside>
        </div>
      )}
    </>
  )
}
