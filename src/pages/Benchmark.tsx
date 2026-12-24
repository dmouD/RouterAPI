import { useState } from 'react'
import { Link } from 'react-router'
import {
  Activity,
  CheckCircle2,
  CodeXml,
  Play,
  ShieldCheck,
  SquareTerminal,
  Zap,
} from 'lucide-react'
import { useWorkspace } from '../components/Workspace'
import {
  Choices,
  Confirm,
  CopyButton,
  Empty,
  Modal,
  LoadingBlock,
  PageTitle,
  Refresh,
  type Confirmation,
} from '../components/ui'
import {
  availableAccounts,
  benchmarkNames,
  catalog,
  strengths,
  type Job,
  type Workspace,
} from '../lib/workspace'
import { benchmarks as tests } from '../lib/benchmarks'
import '../styles/benchmark.css'

// 模型输出不注入 DOM。仅提取 SVG 作为图片展示，完整文本在弹窗中查看。
function Output({ entry }: { entry: Workspace['results'][number] }) {
  const [open, setOpen] = useState(false)
  const start = entry.content.indexOf('<svg')
  const end = entry.content.indexOf('</svg>', start)
  const content = start >= 0 && end > start ? entry.content.slice(start, end + 6) : ''
  const svg = content.includes('xmlns=')
    ? content
    : content.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"')
  return (
    <>
      {svg ? (
        <img
          className="pelican"
          alt="模型生成的鹈鹕作品"
          loading="lazy"
          src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)}
        />
      ) : (
        <div className="test-answer">{entry.content}</div>
      )}
      <button className="btn small" onClick={() => setOpen(true)}>
        查看完整回答
      </button>
      {open && (
        <Modal title={entry.task + ' · ' + entry.model} onClose={() => setOpen(false)}>
          <div className="stack">
            <pre className="model-output">{entry.content}</pre>
            <CopyButton value={entry.content}>复制回答</CopyButton>
          </div>
        </Modal>
      )}
    </>
  )
}

export function Benchmark() {
  const { workspace: w, perform, notify, routePending } = useWorkspace()
  const [task, setTask] = useState<Job['task']>(w.schedule?.task ?? '鹈鹕测试')
  const [keyId, setKey] = useState(w.schedule?.keyId ?? '')
  const [model, setModel] = useState(w.schedule?.model ?? '')
  const [variant, setVariant] = useState(w.schedule?.variant ?? false)
  const [strength, setStrength] = useState<Job['strength']>(w.schedule?.strength ?? 'default')
  const [agree, setAgree] = useState(false)
  const scheduled = w.schedule
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<Confirmation | null>(null)
  const index = benchmarkNames.indexOf(task)
  const info = tests[index]
  const keys = w.keys.filter((k) => k.active && k.scope === 'api')
  const models = catalog(availableAccounts(w), '')
  const key = keys.find((k) => k.id === keyId)
  const history = w.results.filter((h) => h.task === task)
  const valid = !!key && models.includes(model)
  async function run(action: 'run' | 'start' | 'stop') {
    if (busy) return
    setBusy(true)
    setAgree(false)
    await perform(
      'tests/' + action,
      action === 'stop' ? {} : { task, model, keyId, variant, strength, confirm: true },
      action === 'run'
        ? '模型已返回结果'
        : action === 'start'
          ? '已开启每小时测试'
          : '已停止每小时测试',
    )
    setBusy(false)
  }
  function generate() {
    if (!valid) {
      notify('请先选择启用中的密钥和可用模型。', true)
      return
    }
    setPending({
      title: '立即生成',
      description:
        '本次将通过「' +
        key?.name +
        '」调用一次 ' +
        model +
        ' 并消耗上游额度。回答最多保留 24 小时。',
      confirm: '确认调用',
      action: () => void run('run'),
    })
  }
  return (
    <div className="benchmark page-sections">
      <PageTitle
        icon={Activity}
        eyebrow="PELICAN BENCHMARK"
        title="智商测试"
        description={info.description}
      >
        <Choices
          items={benchmarkNames}
          value={task}
          label="测试项目"
          change={(v) => {
            setTask(v)
            setVariant(false)
            setAgree(false)
          }}
        />
        <button className="btn primary" disabled={busy} aria-busy={busy} onClick={generate}>
          <Zap />
          {busy ? '处理中…' : '立即生成'}
        </button>
        <Refresh>刷新状态</Refresh>
      </PageTitle>
      <div className="grid-2">
        <section className="panel benchmark-controls">
          <div className="row between">
            <h2>每小时生成</h2>
            <span className={'badge ' + (scheduled ? 'green' : '')}>
              {scheduled ? '已开启' : '已关闭'}
            </span>
          </div>
          <p>
            {scheduled
              ? scheduled.task +
                ' · ' +
                scheduled.model +
                ' · 下次运行 ' +
                new Date(scheduled.next).toLocaleString('zh-CN')
              : '服务端运行 · 固定间隔 1 小时'}
          </p>
          {scheduled?.error && (
            <p role="alert" className="warning">
              {scheduled.error}
            </p>
          )}
          <label htmlFor="key">使用我的 API 密钥</label>
          <select
            id="key"
            value={keyId}
            disabled={busy}
            onChange={(e) => {
              setKey(e.target.value)
              setAgree(false)
            }}
          >
            <option value="">请选择密钥</option>
            {keys.map((k) => (
              <option value={k.id} key={k.id}>
                {k.name}
              </option>
            ))}
          </select>
          {!keys.length && (
            <p>
              暂无可用密钥，请先前往 <Link to="/keys">API 密钥</Link> 创建或启用。
            </p>
          )}
          <label htmlFor="model">测试模型</label>
          <select
            id="model"
            value={model}
            disabled={busy}
            onChange={(e) => {
              setModel(e.target.value)
              setAgree(false)
            }}
          >
            <option value="">请选择模型</option>
            {models.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
          {!models.length && (
            <p>
              暂无可用模型，请刷新模型目录，或在 <Link to="/accounts">我的号池</Link> 检查账号状态。
            </p>
          )}
          <label htmlFor="strength">推理强度</label>
          <select
            id="strength"
            disabled={busy}
            value={strength}
            onChange={(e) => {
              setStrength(strengths[e.target.selectedIndex])
              setAgree(false)
            }}
          >
            {strengths.map((s, i) => (
              <option value={s} key={s}>
                {['模型默认', '低', '标准', '高', '超高'][i]}（{s}）
              </option>
            ))}
          </select>
          <p>不支持指定推理强度的模型可使用默认值。修改选项不会改变已开启的定时任务。</p>
          {!scheduled && (
            <label className="consent">
              <input
                type="checkbox"
                checked={agree}
                disabled={busy}
                onChange={(e) => setAgree(e.target.checked)}
              />
              我同意每小时调用一次所选模型并消耗上游额度，关闭页面后继续执行，直至手动停止或密钥被停用。
            </label>
          )}
          <button
            disabled={busy || (!scheduled && (!agree || !valid))}
            className="btn primary full"
            onClick={() =>
              scheduled
                ? setPending({
                    title: '关闭每小时测试',
                    description: '已开始的请求将继续执行，此后不再自动调用。',
                    confirm: '确认关闭',
                    action: () => void run('stop'),
                  })
                : void run('start')
            }
          >
            <Play />
            {scheduled ? '关闭每小时测试' : '开启每小时测试'}
          </button>
          <small>首次执行在开启的 1 小时后，每个工作空间可同时开启一项定时测试。</small>
        </section>
        <section className="panel benchmark-prompt">
          <div className="row between wrap">
            <span className="symbol">
              <CodeXml />
            </span>
            <Choices
              label="题目变体"
              items={info.labels}
              value={info.labels[Number(variant)]}
              change={(s) => {
                setVariant(s === info.labels[1])
                setAgree(false)
              }}
            />
          </div>
          <h2>{info.title}</h2>
          <p>每次原样发送以下提示词，不额外添加要求。</p>
          <div className="prompt" key={task + Number(variant)}>
            {info.prompts[Number(variant)]}
          </div>
          <div className="note">
            <ShieldCheck />
            回答来自所选上游模型，仅供对比。每个项目最多保留最近 24 小时的 24 份回答。
          </div>
        </section>
      </div>
      <div className="panel padded stack benchmark-results">
        <div className="row between wrap">
          <h2 className="row">
            <CheckCircle2 className="accent" />
            私人账号池生成记录
            <span className="badge count">{routePending ? '…' : history.length}</span>
          </h2>
          <Link to="/usage" className="btn small">
            <SquareTerminal />
            API 调用
          </Link>
        </div>
        {routePending ? (
          <LoadingBlock label="正在加载生成记录…" />
        ) : !history.length ? (
          <Empty title={`近 24 小时还没有${task.slice(0, 2)}作品`} icon={CodeXml}>
            默认不会发起任何调用。可点击右上角「立即生成」体验，或开启每小时自动测试。
          </Empty>
        ) : (
          <div className="grid-3">
            {history.map((h) => (
              <figure key={h.id} className="panel">
                <Output entry={h} />
                <figcaption>
                  {h.model} · {h.strength}
                  <small>
                    {new Date(h.time).toLocaleString('zh-CN')} · {info.labels[+h.variant]}
                  </small>
                </figcaption>
              </figure>
            ))}
          </div>
        )}
      </div>
      <Confirm value={pending} close={() => setPending(null)} />
    </div>
  )
}
