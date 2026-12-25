import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import * as z from 'zod/mini'
import { message, post, secretValue } from '../lib/api'
import { Link, useSearchParams } from 'react-router'
import {
  Box,
  Check,
  Circle,
  CodeXml,
  Key,
  Layers,
  Plus,
  RefreshCw,
  ShieldCheck,
  SquareTerminal,
} from 'lucide-react'
import { usePlans } from '../components/usePlans'
import { poolModels } from '../lib/chatgpt'
import { useWorkspace } from '../components/Workspace'
import {
  Choices,
  CopyButton,
  LoadingBlock,
  LoadError,
  Modal,
  PageTitle,
  TextLink,
} from '../components/ui'
import { availableAccounts, catalog, readySteps, type ApiKey } from '../lib/workspace'
import {
  baseUrl,
  planClients,
  planExample,
  type PlanClient,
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
const instructions = [
  ['配置专属 ISP', '检测并保存账号绑定的 SOCKS5H 出口', '/proxy'],
  ['完成授权与质检', '验证上游 API Key 并通过模型质检', '/accounts'],
  ['签发密钥并调用', '流量始终严格锁定在你的私人分组内', '/keys'],
]
function CodeBlock({
  title,
  code,
  label,
  copy = '复制代码',
  disabled = false,
}: {
  title: string
  code: string
  label?: string
  copy?: string
  disabled?: boolean
}) {
  return (
    <div className="code-block">
      <div className="row between">
        <span>{title}</span>
        <CopyButton className="code-copy" label={label} value={code} disabled={disabled}>
          {copy}
        </CopyButton>
      </div>
      <pre tabIndex={0}>
        <code key={code}>{code}</code>
      </pre>
    </div>
  )
}

function ImportCard({
  tool,
  keys,
  model,
  models,
}: {
  tool: Tool
  keys: ApiKey[]
  model: string
  models: string[]
}) {
  const [selected, setSelected] = useState('')
  const [open, setOpen] = useState('')
  const [feedback, setFeedback] = useState('')
  const [busy, setBusy] = useState(false)
  const cockpit = tool === 'Cockpit Tools'
  const active = keys.find((k) => k.id === selected) ?? keys[0]
  const config = importConfig(tool, base, model, models)
  async function send(copy: boolean) {
    if (!active || busy || active.id !== open) return
    setBusy(true)
    setFeedback('')
    try {
      const { value } = await post('keys/reveal', { id: open }, secretValue)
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
    <section className={'panel import-card ' + (cockpit ? 'cockpit' : 'switch')}>
      <div className="import-body">
        <div className="tool-symbol">{cockpit ? <Box /> : <Layers />}</div>
        <div>
          <div className="row wrap">
            <h2>一键导入 {tool}</h2>
            <span className="tool-tag">{cockpit ? 'CODEX' : 'CCSWITCH'} DEEP LINK</span>
          </div>
          <p>
            {cockpit ? (
              <>
                将当前站点 Responses 接口地址和所选私人池 API 密钥导入本机{' '}
                <strong>Cockpit Tools</strong>。{' '}
                {models.length ? `包含 ${models.length} 个可见模型。` : '当前不附带模型目录。'}
              </>
            ) : (
              <>
                直接唤醒本机 <strong>CC Switch</strong> 客户端，自动将当前站点 Codex
                供应商地址、所选私人池 API 密钥与默认模型一键写入配置。
              </>
            )}
          </p>
        </div>
      </div>
      <div className="import-action">
        {active ? (
          <>
            <select
              aria-label={tool + ' API 密钥'}
              value={active.id}
              onChange={(e) => setSelected(e.target.value)}
            >
              {keys.map((k) => (
                <option key={k.id} value={k.id}>
                  {k.name}
                </option>
              ))}
            </select>
            <button
              className="btn primary"
              onClick={() => {
                setOpen(active.id)
                setFeedback('')
              }}
            >
              导入 {tool}
            </button>
          </>
        ) : (
          <>
            <p>当前暂无启用中的 API 密钥，创建后即可一键导入。</p>
            <Link className="btn primary" to="/keys">
              <Plus />
              前往创建 API 密钥
            </Link>
          </>
        )}
      </div>
      {active && open === active.id && (
        <Modal
          title={'导入 ' + tool}
          description={
            '你选择了「' +
            active.name +
            '」。下方仅预览占位配置，确认打开客户端或复制时会包含此工作空间密钥。请仅在本机信任的应用中操作。'
          }
          onClose={() => {
            if (!busy) setOpen('')
          }}
        >
          <div className="stack">
            <CodeBlock title={tool + ' · 脱敏预览'} code={config} copy="复制模板" />
            <p>外部协议链接可能被系统或客户端记录。建议为此客户端单独创建密钥。</p>
            {feedback && (
              <p className="note" role="status">
                {feedback}
              </p>
            )}
            <div className="dialog-actions">
              <button className="btn" disabled={busy} onClick={() => void send(true)}>
                复制含密钥的 JSON
              </button>
              <button className="btn primary" disabled={busy} onClick={() => void send(false)}>
                打开 {tool}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  )
}

function Tabs({ value, change }: { value: Client; change: (next: Client) => void }) {
  const icons = [SquareTerminal, Box, CodeXml]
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
    <div className="guide-tabs" role="tablist" aria-label="客户端" ref={ref} onKeyDown={onKey}>
      {clients.map((item, i) => {
        const Icon = icons[i]
        return (
          <button
            key={item}
            role="tab"
            id={'tab-' + i}
            aria-controls="client-panel"
            aria-selected={item === value}
            tabIndex={item === value ? 0 : -1}
            onClick={() => change(item)}
          >
            <Icon />
            {item}
          </button>
        )
      })}
    </div>
  )
}

function Example({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="example">
      <h3>{title}</h3>
      {children}
    </div>
  )
}

function Examples({
  model,
  models,
  setModel,
}: {
  model: string
  models: string[]
  setModel: (model: string) => void
}) {
  const [tab, setTab] = useState<Client>('Codex CLI')
  const [terminal, setTerminal] = useState<Terminal>('PowerShell')
  const win = terminal === 'PowerShell'
  return (
    <section className="panel examples" data-tour="examples">
      <Tabs value={tab} change={setTab} />
      <div
        className="guide-detail"
        key={tab}
        role="tabpanel"
        id="client-panel"
        aria-labelledby={'tab-' + clients.indexOf(tab)}
      >
        <div className="example-controls">
          <label className="field">
            {tab === 'HTTP Responses API' ? '普通目录' : 'Codex '}可见模型
            <select
              disabled={!models.length}
              value={model}
              onChange={(e) => setModel(e.target.value)}
            >
              {models.length ? (
                models.map((m) => <option key={m}>{m}</option>)
              ) : (
                <option value="">暂无可见模型，请在上方刷新目录</option>
              )}
            </select>
            <small>示例使用当前选择的模型。实际调用取决于当前授权、额度和调度状态。</small>
          </label>
          {tab !== 'Cockpit Tools' && (
            <div className="field">
              终端环境
              <Choices label="终端环境" items={terminals} value={terminal} change={setTerminal} />
            </div>
          )}
        </div>
        {tab === 'Codex CLI' && (
          <>
            <Example title="1. 配置模型提供方">
              <p>
                将以下配置合并到 <code>~/.codex/config.toml</code>（Windows 为{' '}
                <code>%USERPROFILE%\.codex\config.toml</code>），保留你原有的其他配置项。
              </p>
              <CodeBlock
                title="config.toml"
                label="复制 Codex 配置"
                copy="复制配置"
                code={codexConfig(base, model)}
                disabled={!model}
              />
            </Example>
            <Example title="2. 注入密钥并启动 Codex">
              <p>
                在终端会话中设置环境变量，随后启动 Codex。请将 <code>YOUR_API_KEY</code>{' '}
                替换为工作空间签发的密钥。
              </p>
              <CodeBlock
                title={win ? 'PowerShell' : 'Bash / Zsh'}
                label="复制启动命令"
                copy="复制命令"
                code={launchCommand(terminal)}
              />
              <p>请仅在你信任的本地开发环境中配置密钥，切勿将真实密钥提交至 Git 仓库。</p>
            </Example>
          </>
        )}
        {tab === 'Cockpit Tools' && (
          <>
            <Example title="1. Deep Link 协议一键导入（推荐）">
              <p>
                在本机安装并运行 Cockpit Tools，然后在上方选择启用中的私人池 API 密钥。客户端可通过{' '}
                <code>cockpit-tools://import?provider=codex</code> 接收接口地址、Responses
                协议和当前 Codex 模型目录。请在确认窗口中核对密钥名称和目标客户端。
              </p>
            </Example>
            <Example title="2. 手动 JSON 粘贴导入（远程桌面 / 备用方式）">
              <p>
                若浏览器拦截协议唤起，可复制导入 JSON，在 Cockpit Tools 客户端进入{' '}
                <strong>Codex → 添加账号 → JSON 导入</strong>。下方仅展示脱敏结构。
              </p>
              <CodeBlock
                title="Cockpit Tools · Codex API Key JSON（脱敏预览）"
                code={importConfig('Cockpit Tools', base, model, models)}
                copy="复制 JSON"
              />
            </Example>
          </>
        )}
        {tab === 'HTTP Responses API' && (
          <Example title="发起流式 Responses 请求">
            <p>
              先在当前终端设置环境变量 <code>OPENAI_API_KEY</code>
              ，填入工作空间密钥。下面的请求将通过绑定的 ISP 调用上游，可能会消耗额度。
            </p>
            <CodeBlock
              title={win ? 'PowerShell (curl.exe)' : 'Bash / Zsh (curl)'}
              code={requestCommand(terminal, base, model)}
            />
            <p>
              流式客户端应监听并等待完整的 <code>response.completed</code> 事件，仅收到 HTTP 200
              状态头并不代表完整推理已结束。
            </p>
          </Example>
        )}
      </div>
    </section>
  )
}

function Checklist() {
  const { workspace } = useWorkspace()
  const done = readySteps(workspace)
  const checks = [
    ['已保存检测通过的 ISP 出口', '/proxy'],
    ['已验证上游 API Key', '/accounts'],
    ['至少一个质检通过的账号可参与调度', '/accounts'],
    ['已启用一把工作空间密钥', '/keys'],
  ]
  return (
    <div className="guide-side">
      <section className="panel">
        <span className="symbol">
          <ShieldCheck />
        </span>
        <h3>调用前自检清单</h3>
        <ul>
          {checks.map(([label, path], i) => (
            <li key={label}>
              {done[i] ? (
                <Check aria-label="已就绪" />
              ) : (
                <Circle className="unchecked" aria-label="待完成" />
              )}
              <Link to={path}>{label}</Link>
            </li>
          ))}
        </ul>
        <TextLink to="/accounts">检查我的账号池状态</TextLink>
      </section>
      <div className="warning">
        <strong>协议能力边界说明</strong>支持 Responses（HTTP / SSE）、上下文压缩和 Models
        目录。可用工具与输入类型由上游决定。暂不提供 WebSocket 或文件上传接口。
      </div>
      <section className="panel">
        <h3>{done[3] ? '管理客户端密钥' : '还没有创建密钥？'}</h3>
        <p>无需手动选择分组，签发后由系统自动绑定到你的独立私人池。</p>
        <Link to="/keys" className="btn full">
          <Key />
          管理 API 密钥
        </Link>
      </section>
    </div>
  )
}

export function Guide() {
  const { workspace, refresh, notify } = useWorkspace()
  const [busy, setBusy] = useState(false)
  async function reload() {
    setBusy(true)
    try {
      const { failed } = await post('accounts/catalog', {}, z.object({ failed: z.number() }))
      if (await refresh(true))
        notify(
          failed
            ? failed + ' 个账号刷新失败，请检查账号状态'
            : accounts.length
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
  const [scope, setScope] = useState('')
  const [selected, setSelected] = useState('')
  const accounts = availableAccounts(workspace)
  const keys = workspace.keys.filter((k) => k.active && k.scope === 'api')
  const [params] = useSearchParams()
  if (params.get('scope') === 'chatgpt') return <PlanGuide />
  const activeScope = accounts.some((a) => a.id === scope) ? scope : ''
  const models = catalog(accounts, activeScope)
  const model = models.some((m) => m === selected) ? selected : (models[0] ?? '')
  return (
    <>
      <PageTitle
        icon={SquareTerminal}
        eyebrow="DEVELOPER INTEGRATION"
        title="接入指南"
        description="使用当前站点统一入口，将你的专属账号池无缝连接至 Cockpit Tools、CC Switch、Codex CLI 与开发工具。"
      >
        <Link to="/guide?scope=chatgpt" className="btn">
          <CodeXml /> ChatGPT 套餐号池
        </Link>
      </PageTitle>
      <div className="guide-top">
        <section className="panel endpoint" data-tour="base">
          <div>
            <div className="eyebrow">API BASE URL</div>
            <code>{base}</code>
          </div>
          <CopyButton value={base}>复制接口地址</CopyButton>
        </section>
        <section className="panel catalog">
          <div className="catalog-fields refresh-small">
            <label htmlFor="scope">模型目录</label>
            <select
              id="scope"
              disabled={!accounts.length}
              value={activeScope}
              onChange={(e) => setScope(e.target.value)}
            >
              <option value="">全池目录 · 所有可用账号</option>
              {accounts.map((a) => (
                <option value={a.id} key={a.id}>
                  {a.name} · {a.plan}
                </option>
              ))}
            </select>
            <button className="btn" disabled={busy} onClick={() => void reload()}>
              <RefreshCw className={busy ? 'spin' : ''} />
              {busy ? '刷新中…' : '刷新目录'}
            </button>
          </div>
          <p>
            {models.length
              ? `当前目录共 ${models.length} 个可见模型。`
              : workspace.accounts.length
                ? '暂无可用账号，请检查账号状态。'
                : '账号池为空，请先添加账号。'}
          </p>
          <p>
            筛选仅影响导入和示例，不会将 API 密钥绑定到账号或 ISP。具体 API
            密钥可能有额外限制，目录可见不代表调用一定成功。
          </p>
        </section>
        <div className="imports">
          {(['Cockpit Tools', 'CC Switch'] as const).map((tool) => (
            <ImportCard key={tool} tool={tool} keys={keys} model={model} models={models} />
          ))}
        </div>
      </div>
      <div className="grid-3 guide-steps">
        {instructions.map(([title, desc, path], i) => (
          <Link key={title} to={path} className="panel">
            <span className="symbol">0{i + 1}</span>
            <div>
              <b>{title}</b>
              <p>{desc}</p>
            </div>
          </Link>
        ))}
      </div>
      <div className="two-col guide-layout">
        <Examples model={model} setModel={setSelected} models={models} />
        <Checklist />
      </div>
      <div className="plan-guide row wrap">
        <span className="muted">想使用自己的 ChatGPT 套餐在本机对话？</span>
        <TextLink to="/chatgpt">连接 ChatGPT</TextLink>
      </div>
    </>
  )
}

function PlanGuide() {
  const { workspace } = useWorkspace()
  const { profiles, personal, issue, retry } = usePlans()
  const keys = workspace.keys.filter((k) => k.active && k.scope === 'chatgpt')
  const [client, setClient] = useState<PlanClient>('cURL')
  const [selected, setSelected] = useState('')
  const [pin, setPin] = useState('')
  const paused = profiles.some((p) => p.pool?.paused)
  const eligible = profiles.filter((p) => p.pool && poolModels([p], workspace.lines).length)
  const missingPin = !!pin && !eligible.some((p) => p.id === pin)
  const models = paused
    ? []
    : poolModels(
        eligible.filter((p) => !pin || p.id === pin),
        workspace.lines,
      )
  const model = models.includes(selected) ? selected : (models[0] ?? '')
  return (
    <>
      <PageTitle
        icon={SquareTerminal}
        eyebrow="CHATGPT PLAN"
        title="接入指南"
        description="让本机工具通过 Responses API 使用你已加入号池的 ChatGPT 账号。每次请求都会消耗账号的套餐额度或点数。"
      >
        <Link to="/guide" className="btn">
          <CodeXml /> API Key 账号指南
        </Link>
      </PageTitle>
      <div className="guide-top">
        <section className="panel endpoint">
          <div>
            <div className="eyebrow">ChatGPT 套餐号池 · 本机 API BASE URL</div>
            <code>{!personal ? '—' : personal.local ? base : '仅限本机使用'}</code>
          </div>
          {personal?.local && <CopyButton value={base}>复制接口地址</CopyButton>}
        </section>
        {issue ? (
          <LoadError issue={issue} retry={retry} />
        ) : !personal ? (
          <LoadingBlock label="正在读取套餐号池…" />
        ) : !personal.local ? (
          <p className="warning">请在个人电脑上通过本机地址使用套餐号池。</p>
        ) : (
          <>
            <section className="panel padded stack">
              <div className="row between wrap">
                <h2>套餐 API</h2>
                <span className={'badge' + (keys.length && model ? ' green' : '')}>
                  {paused ? 0 : eligible.length} 个已入池可用账号 · {keys.length} 把已启用的套餐密钥
                </span>
              </div>
              {(!keys.length || !model) && (
                <div className="warning">
                  {paused
                    ? '套餐号池已暂停，请先核对账号权限和用量。'
                    : missingPin
                      ? '指定账号不可用，请检查绑定线路和号池状态，或手动选择其他账号。'
                      : !model
                        ? '在「我的号池」核对线路、完成主授权和模型质检，再选择「加入套餐号池」。'
                        : ''}
                  {!keys.length && ' 请创建一把 ChatGPT 套餐密钥。'}
                </div>
              )}
              <div className="row wrap">
                <Link className="btn small" to="/accounts">
                  管理账号
                </Link>
                <Link className="btn small" to={keys.length ? '/keys' : '/keys?scope=chatgpt'}>
                  {keys.length ? '查看套餐密钥' : '创建套餐密钥'}
                </Link>
                <Link className="text-link" to="/usage">
                  查看用量
                </Link>
              </div>
              <div className="grid-2">
                <label className="field">
                  选择账号
                  <select
                    value={pin}
                    disabled={paused || !eligible.length}
                    onChange={(e) => setPin(e.target.value)}
                  >
                    <option value="">按模型轮流分配</option>
                    {missingPin && (
                      <option value={pin} disabled>
                        指定账号不可用
                      </option>
                    )}
                    {eligible.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label} · {p.email}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  套餐模型
                  <select
                    value={model}
                    disabled={!model}
                    onChange={(e) => setSelected(e.target.value)}
                  >
                    {models.length ? (
                      models.map((m) => <option key={m}>{m}</option>)
                    ) : (
                      <option value="">暂无可用模型</option>
                    )}
                  </select>
                </label>
              </div>
              <small>
                套餐请求使用账号绑定的 ISP，未绑定的账号从本机直连 OpenAI。指定账号后，示例会用
                X-RouterAPI-Profile 固定该账号。该请求头只在本机使用，不改变密钥的权限范围。
              </small>
            </section>
            <section className="panel padded stack">
              <div className="row between wrap">
                <h2>调用示例</h2>
                <Choices
                  label="套餐调用方式"
                  items={planClients}
                  value={client}
                  change={setClient}
                />
              </div>
              <p>
                将套餐专用密钥设置为本机环境变量 <code>ROUTERAPI_PLAN_KEY</code>
                。请勿共享密钥或将它写入前端代码。
              </p>
              <CodeBlock
                title="GET /v1/models · Bash"
                code={
                  'curl "' +
                  base +
                  '/models" -H "Authorization: Bearer $ROUTERAPI_PLAN_KEY"' +
                  (pin ? ' -H "X-RouterAPI-Profile: ' + pin + '"' : '')
                }
              />
              <CodeBlock
                title={'POST /v1/responses · ' + client}
                code={planExample(client, base, model, pin)}
                disabled={!model}
              />
              <p>
                默认返回 JSON，传入 <code>stream: true</code> 可接收
                SSE。网关不保存对话，多轮请求请通过 <code>input</code> 发送必要历史。暂不支持{' '}
                <code>previous_response_id</code>、<code>temperature</code> 和 Compact。
              </p>
              <small>
                遇到权限或额度限制时会暂停分配，请关闭客户端自动重试，并在「我的号池」核对后处理。
              </small>
            </section>
          </>
        )}
      </div>
    </>
  )
}
