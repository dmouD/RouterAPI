import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import * as z from 'zod/mini'
import { message, post, secretValue } from '../lib/api'
import { Link, useSearchParams } from 'react-router'
import {
  ArrowRight,
  Box,
  Check,
  ChevronRight,
  CodeXml,
  FileCode2,
  Globe,
  Key,
  Layers,
  Plus,
  RefreshCw,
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

function Endpoint({ address }: { address: string }) {
  return (
    <section className="endpoint" data-tour="base">
      <div className="row">
        <span className="guide-icon">
          <Globe />
        </span>
        <div>
          <h2>
            接口地址 <span>BASE URL</span>
          </h2>
          <code>{address}</code>
        </div>
      </div>
      {address === base && (
        <CopyButton value={base} className="primary small">
          复制接口地址
        </CopyButton>
      )}
    </section>
  )
}

// 只给模板着色，复制仍使用生成器返回的原文。行号由 CSS 展示。
function highlight(line: string) {
  const parts = line.split(
    /("(?:[^"\\]|\\.)*"|\b(?:import|from|const|export|new|curl|codex|false|true|False|print)\b)/g,
  )
  return parts.map((part, index) => {
    if (index % 2 === 0) return part
    const type = !part.startsWith('"')
      ? 'keyword'
      : parts[index + 1].startsWith(':')
        ? 'property'
        : 'string'
    return (
      <span key={index} className={type}>
        {part}
      </span>
    )
  })
}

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
        <span className="row">
          <FileCode2 />
          {title}
        </span>
        <CopyButton className="code-copy" label={label} value={code} disabled={disabled}>
          {copy}
        </CopyButton>
      </div>
      <pre tabIndex={0} aria-label={title}>
        <code key={code}>
          {code.split('\n').map((line, index, lines) => (
            <span className="code-line" data-line={index + 1} key={index}>
              {highlight(line)}
              {index < lines.length - 1 && '\n'}
            </span>
          ))}
        </code>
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
    <section className="import-card">
      <div className="import-body">
        <div className="guide-icon">{cockpit ? <Box /> : <Layers />}</div>
        <div>
          <h3>{tool}</h3>
          <p>
            {cockpit
              ? '导入接口地址、密钥' + (models.length ? '和 ' + models.length + ' 个模型。' : '。')
              : '导入 Codex 供应商、密钥和默认模型。'}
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
              aria-label={'导入 ' + tool}
              className="btn small"
              onClick={() => {
                setOpen(active.id)
                setFeedback('')
              }}
            >
              导入 <ArrowRight />
            </button>
          </>
        ) : (
          <Link className="text-link" to="/keys">
            <Plus />
            前往创建 API 密钥
          </Link>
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

function Example({ step, title, children }: { step?: number; title: string; children: ReactNode }) {
  return (
    <div className="example">
      <h3 className="row">
        {step && <span>{step}</span>}
        {title}
      </h3>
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
                <option value="">暂无可见模型</option>
              )}
            </select>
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
              <p>请仅在你信任的本地开发环境中配置密钥，切勿将真实密钥提交至 Git 仓库。</p>
            </Example>
          </>
        )}
        {tab === 'Cockpit Tools' && (
          <>
            <Example step={1} title="通过链接导入">
              <p>
                在本机运行 Cockpit Tools，在「一键导入」中选择已启用的 API 密钥。客户端可通过{' '}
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
  const steps = [
    ['检测并保存 ISP 出口', '/proxy'],
    ['验证上游 API Key', '/accounts'],
    ['通过质检并启用账号', '/accounts'],
    ['启用工作空间密钥', '/keys'],
  ]
  const complete = done.filter(Boolean).length
  const next = done.indexOf(false)
  return (
    <section className="panel guide-checks">
      <div className="row between">
        <h2>接入进度</h2>
        <span className={next === -1 ? 'accent' : ''}>
          {complete} / {steps.length}
        </span>
      </div>
      <div className="guide-progress" aria-hidden="true">
        {done.map((ready, i) => (
          <span key={i} className={ready ? 'complete' : ''} />
        ))}
      </div>
      <ol>
        {steps.map(([label, path], i) => (
          <li key={label}>
            <Link to={path} aria-current={next === i ? 'step' : undefined}>
              {done[i] ? (
                <span className="checked">
                  <Check aria-label="已就绪" />
                </span>
              ) : (
                <span className="unchecked">{i + 1}</span>
              )}
              {label}
              <ChevronRight />
            </Link>
          </li>
        ))}
      </ol>
      <div className="row wrap between">
        <Link to="/accounts">检查账号池状态</Link>
        <Link to="/keys" className="row">
          <Key /> 管理 API 密钥
        </Link>
      </div>
    </section>
  )
}

function Protocols({ plan = false }: { plan?: boolean }) {
  return (
    <section className="panel guide-protocols">
      <h2>支持的接口</h2>
      <div>
        <span>GET</span>
        <code>/v1/models</code>
      </div>
      <div>
        <span>POST</span>
        <code>/v1/responses</code>
      </div>
      {!plan && (
        <div>
          <span>POST</span>
          <code>/v1/responses/compact</code>
        </div>
      )}
      <p>
        {plan
          ? '支持 JSON 和 SSE。网关不保存对话，多轮请求请在 input 中提供必要历史。'
          : '支持 HTTP 和 SSE。工具与输入类型取决于上游，暂不支持 WebSocket 或文件上传。'}
      </p>
    </section>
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
        description="选择可用模型，生成客户端配置或导入本机工具。"
      >
        <Link to="/guide?scope=chatgpt" className="btn">
          <CodeXml /> ChatGPT 套餐号池 <ArrowRight />
        </Link>
      </PageTitle>
      <div className="guide-top">
        <div className="panel guide-connection">
          <Endpoint address={base} />
          <section className="catalog">
            <div className="catalog-fields">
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
              <button className="btn small" disabled={busy} onClick={() => void reload()}>
                <RefreshCw className={busy ? 'spin' : ''} />
                {busy ? '刷新中…' : '刷新目录'}
              </button>
            </div>
            <small>
              {models.length
                ? `${models.length} 个可见模型。筛选仅影响示例和导入，实际调用取决于授权与额度。`
                : workspace.accounts.length
                  ? '暂无可用模型，请检查账号、线路和质检状态。'
                  : '账号池为空，请先配置 ISP 并添加账号。'}
            </small>
          </section>
        </div>
        <div className="guide-layout">
          <Examples model={model} setModel={setSelected} models={models} />
          <aside className="guide-side">
            <Checklist />
            <section className="panel imports">
              <h2>一键导入</h2>
              {(['Cockpit Tools', 'CC Switch'] as const).map((tool) => (
                <ImportCard key={tool} tool={tool} keys={keys} model={model} models={models} />
              ))}
            </section>
            <Protocols />
          </aside>
        </div>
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
  const policy = personal?.poolPolicy ?? workspace.user.planPolicy
  const paused = policy === 'pool_pause' && profiles.some((p) => p.pool?.paused)
  const eligible = profiles.filter((p) => p.pool && poolModels([p], workspace.lines, policy).length)
  const missingPin = !!pin && !eligible.some((p) => p.id === pin)
  const models = paused
    ? []
    : poolModels(
        eligible.filter((p) => !pin || p.id === pin),
        workspace.lines,
        policy,
      )
  const model = models.includes(selected) ? selected : (models[0] ?? '')
  return (
    <>
      <PageTitle
        icon={SquareTerminal}
        eyebrow="CHATGPT PLAN"
        title="接入指南"
        description={
          personal?.remote
            ? '通过当前部署的 Responses API 调用已入池的 ChatGPT 账号。模型请求会消耗套餐额度或点数。'
            : '通过本机 Responses API 调用已入池的 ChatGPT 账号。模型请求会消耗套餐额度或点数。'
        }
      >
        <Link to="/guide" className="btn">
          <CodeXml /> API Key 账号指南 <ArrowRight />
        </Link>
      </PageTitle>
      <div className="guide-top">
        <div className="panel guide-connection">
          <Endpoint address={!personal ? '—' : personal.local ? base : '未开启远程套餐'} />
          {personal?.local && (
            <div className="catalog guide-plan-counts">
              <h2>
                ChatGPT 套餐号池{' '}
                <span className="badge">{personal.remote ? '远程已启用' : '仅限本机'}</span>
              </h2>
              <small>
                {paused ? 0 : eligible.length} 个已入池可用账号 · {keys.length} 把已启用的套餐密钥
              </small>
            </div>
          )}
        </div>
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
          <div className="guide-layout guide-plan-layout">
            <aside className="guide-side">
              <section className="panel stack guide-plan-options">
                <h2>套餐 API</h2>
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
                <small>
                  套餐请求经绑定的 ISP 发出。未绑定时由本机直连 OpenAI。指定账号时，示例会用{' '}
                  <code>X-RouterAPI-Profile</code>{' '}
                  固定该账号。该请求头只在本机使用，不改变密钥的权限范围。
                </small>
                <div className="row wrap">
                  <Link className="btn small" to="/accounts">
                    管理账号
                  </Link>
                  <Link className="btn small" to={keys.length ? '/keys' : '/keys?scope=chatgpt'}>
                    {keys.length ? '查看套餐密钥' : '创建套餐密钥'}
                  </Link>
                  <TextLink to="/usage">查看用量</TextLink>
                </div>
              </section>
              <Protocols plan />
            </aside>
            <section className="panel padded stack guide-plan-code" data-tour="examples">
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
                code={[
                  'curl "' + base + '/models"',
                  '  -H "Authorization: Bearer $ROUTERAPI_PLAN_KEY"',
                  ...(pin ? ['  -H "X-RouterAPI-Profile: ' + pin + '"'] : []),
                ].join(' \\\n')}
              />
              <CodeBlock
                title={'POST /v1/responses · ' + client}
                code={planExample(client, base, model, pin)}
                disabled={!model}
              />
              <p>
                默认返回 JSON，传入 <code>stream: true</code> 可接收 SSE。暂不支持{' '}
                <code>previous_response_id</code>、<code>temperature</code> 和 Compact。
              </p>
              <small>
                遇到权限或额度限制时会暂停分配，请关闭客户端自动重试，并在「我的号池」核对后处理。
              </small>
            </section>
          </div>
        )}
      </div>
    </>
  )
}
