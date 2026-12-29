import { useState } from 'react'
import { Link } from 'react-router'
import { Inbox, Play } from 'lucide-react'
import { useWorkspace } from '../components/Workspace'
import { usePlans } from '../components/usePlans'
import {
  Choices,
  Confirm,
  CopyButton,
  Empty,
  LoadError,
  LoadingBlock,
  Modal,
  PageTitle,
  Refresh,
  Select,
  type Confirmation,
} from '../components/ui'
import { benchmarkNames, keyModels, strengths, type Job } from '../lib/workspace'
import { message, runBenchmark } from '../lib/api'
import { benchmarks as tests } from '../lib/benchmarks'
import { planCatalog } from '../lib/key-permissions'
import { resourceFull } from '../lib/quota-form'
import '../styles/benchmark.css'

const strengthLabels = ['模型默认', '低', '标准', '高', '超高'] as const
const scopeLabels = { api: 'API Key', chatgpt: '套餐 API' }

function strengthLabel(value: string) {
  const index = strengths.findIndex((s) => s === value)
  return index >= 0 ? strengthLabels[index] : value
}

function infoFor(task: string) {
  const index = benchmarkNames.findIndex((name) => name === task)
  return tests[index >= 0 ? index : 0]
}

// 模型输出不注入 DOM：仅把 SVG 作为图片预览，完整文本以纯文本渲染。
function SvgPreview({ content }: { content: string }) {
  const start = content.indexOf('<svg')
  const end = content.indexOf('</svg>', start)
  const raw = start >= 0 && end > start ? content.slice(start, end + 6) : ''
  if (!raw) return null
  const svg = raw.includes('xmlns=')
    ? raw
    : raw.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"')
  return (
    <img
      className="pelican"
      alt="模型生成的 SVG 作品"
      loading="lazy"
      src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)}
    />
  )
}

export function Benchmark() {
  const { workspace: w, perform, notify, refresh, routePending } = useWorkspace()
  const [task, setTask] = useState<Job['task']>(w.schedule?.task ?? '鹈鹕测试')
  const [keyId, setKey] = useState(w.schedule?.keyId ?? '')
  const [model, setModel] = useState(w.schedule?.model ?? '')
  const [variant, setVariant] = useState(w.schedule?.variant ?? false)
  const [strength, setStrength] = useState<Job['strength']>(w.schedule?.strength ?? 'default')
  const [agree, setAgree] = useState(false)
  const scheduled = w.schedule
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<Confirmation | null>(null)
  const [selectedId, setSelectedId] = useState('')
  const selected = w.results.find((entry) => entry.id === selectedId)
  const info = tests[benchmarkNames.indexOf(task)]
  const keys = w.keys.filter((k) => k.active)
  const key = keys.find((k) => k.id === keyId)
  const plan = key?.scope === 'chatgpt'
  const { profiles, personal, issue, retry, loading } = usePlans({ enabled: plan })
  const policy = personal?.poolPolicy ?? w.user.planPolicy
  const catalog = plan && personal?.local ? planCatalog(w, profiles, policy, key) : undefined
  const models = key?.scope === 'api' ? keyModels(w.channels, key) : (catalog?.models ?? [])
  const history = w.results.filter((h) => h.task === task)
  const valid = !!key && models.includes(model)
  const canStart = key?.scope === 'api' && valid && agree

  async function run(action: 'run' | 'start' | 'stop') {
    if (busy || (action === 'start' && !canStart)) return
    setBusy(true)
    setAgree(false)
    const job = { task, model, keyId, variant, strength }
    try {
      if (action === 'run') {
        const result = await runBenchmark(job)
        setSelectedId(result.id)
        notify('模型已返回结果')
        await refresh(true)
      } else {
        await perform(
          'tests/' + action,
          action === 'stop' ? {} : { ...job, confirm: true },
          action === 'start' ? '已开启每小时测试' : '已停止每小时测试',
        )
      }
    } catch (e) {
      notify(message(e), true)
      await refresh()
    } finally {
      setBusy(false)
    }
  }
  function generate() {
    if (!valid) {
      notify('请先选择启用中的密钥和可用模型。', true)
      return
    }
    setPending({
      title: '立即生成',
      description: `将通过${plan ? '套餐密钥' : '普通密钥'}「${key.name}」调用 ${model} 完成「${info.labels[Number(variant)]}」（${strengthLabel(strength)}），消耗${plan ? ' ChatGPT 套餐' : '上游'}额度。回答最多保留 24 小时。`,
      confirm: '确认调用',
      action: () => void run('run'),
    })
  }
  return (
    <div className="benchmark">
      <PageTitle title="智商测试">
        <Refresh />
      </PageTitle>
      <Choices
        items={benchmarkNames}
        value={task}
        label="测试项目"
        variant="under"
        change={(v) => {
          setTask(v)
          setVariant(false)
          setAgree(false)
          setSelectedId('')
        }}
      />
      <div className="testgrid">
        <section className="stack benchmark-config">
          <div className="sub">
            <h2>测试配置</h2>
          </div>
          <div className="field">
            <span>工作空间密钥</span>
            <Select
              label="使用我的 API 密钥"
              value={key?.id ?? ''}
              disabled={busy || !keys.length}
              onChange={(value) => {
                if (value !== key?.id) setModel('')
                setKey(value)
                setAgree(false)
              }}
              options={[
                { value: '', label: '请选择密钥', disabled: true },
                ...keys.map((k) => ({
                  value: k.id,
                  label: scopeLabels[k.scope] + ' · ' + k.name,
                })),
              ]}
            />
            {!keys.length && (
              <small>
                {resourceFull(w.user, 'keys') ? (
                  <>
                    密钥名额已满，请检查<Link to="/keys">已有密钥</Link>或联系管理员。
                  </>
                ) : (
                  <>
                    请先创建或启用 <Link to="/keys">普通密钥</Link> 或{' '}
                    <Link to="/keys?scope=chatgpt">套餐密钥</Link>。
                  </>
                )}
              </small>
            )}
          </div>
          <div className="field">
            <span>模型</span>
            <Select
              label="测试模型"
              value={valid ? model : ''}
              disabled={busy || !models.length}
              onChange={(value) => {
                setModel(value)
                setAgree(false)
              }}
              options={[
                { value: '', label: key ? '请选择模型' : '请先选择密钥', disabled: true },
                ...models.map((m) => ({ value: m, label: m })),
              ]}
            />
            {plan && issue ? (
              <LoadError issue={issue} retry={retry} />
            ) : plan && loading ? (
              <LoadingBlock label="正在读取套餐号池…" />
            ) : plan && !personal?.local ? (
              <small role="alert">当前部署未开启远程套餐，请在本机地址使用。</small>
            ) : plan && !models.length ? (
              <small role="status">
                {catalog?.paused
                  ? '套餐号池已暂停，请核对授权和用量后手动恢复。'
                  : '暂无可用套餐模型，请核对密钥和渠道权限、线路、模型质检与入池状态。'}{' '}
                <Link to="/accounts">我的号池</Link>
              </small>
            ) : (
              key &&
              !models.length && (
                <small>
                  暂无可用模型，请核对 <Link to="/keys">密钥权限</Link> 和渠道状态，或在{' '}
                  <Link to="/accounts">我的号池</Link> 检查账号状态。
                </small>
              )
            )}
          </div>
          <div className="field">
            <span>推理强度</span>
            <Select
              label="推理强度"
              value={strength}
              disabled={busy}
              onChange={(value) => {
                const next = strengths.find((s) => s === value)
                if (!next) return
                setStrength(next)
                setAgree(false)
              }}
              options={strengths.map((s, i) => ({ value: s, label: strengthLabels[i] }))}
            />
            <small>不支持指定推理强度的模型可使用默认值。修改选项不会改变已开启的定时任务。</small>
          </div>
          <button
            className="btn primary"
            disabled={busy || !valid}
            aria-busy={busy}
            onClick={generate}
          >
            <Play size={15} />
            {busy ? '处理中…' : '立即生成'}
          </button>
          <hr />
          <div className="sub between">
            <h2>每小时生成</h2>
            <span className={'status' + (scheduled ? '' : ' off')}>
              <i />
              {scheduled ? '已开启' : '已关闭'}
            </span>
          </div>
          {scheduled && (
            <p className="schedule-summary">
              普通密钥 · {scheduled.task} · {scheduled.model} · 下次运行{' '}
              {new Date(scheduled.next).toLocaleString('zh-CN')}
            </p>
          )}
          {scheduled?.error && (
            <p role="alert" className="warning">
              {scheduled.error}
            </p>
          )}
          {key?.scope !== 'api' && (
            <small className="config-footnote">
              {plan && '套餐密钥仅支持手动生成。'}
              {scheduled ? '已开启的每小时测试仍使用原普通密钥。' : '每小时测试请使用普通密钥。'}
            </small>
          )}
          {!scheduled && key?.scope === 'api' && (
            <label className="checkline">
              <input
                type="checkbox"
                checked={agree}
                disabled={busy}
                onChange={(e) => setAgree(e.target.checked)}
              />
              <span>
                我已了解每小时调用一次所选模型并消耗上游额度，关闭页面后继续执行，直至停止或密钥停用。
              </span>
            </label>
          )}
          <button
            type="button"
            disabled={busy || (!scheduled && !canStart)}
            className="btn"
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
            {scheduled ? '关闭每小时测试' : '开启每小时测试'}
          </button>
          {key?.scope === 'api' && (
            <small className="config-footnote">
              首次执行在开启的 1 小时后，每个工作空间可同时开启一项定时测试。
            </small>
          )}
        </section>
        <div className="stack benchmark-side">
          <section className="benchmark-question">
            <div className="sub">
              <h2>{info.title}</h2>
            </div>
            <Choices
              label="题目变体"
              items={info.labels}
              value={info.labels[Number(variant)]}
              change={(s) => {
                setVariant(s === info.labels[1])
                setAgree(false)
              }}
            />
            <p className="question" key={task + Number(variant)}>
              {info.prompts[Number(variant)]}
            </p>
          </section>
          <section className="benchmark-history">
            <div className="sub between">
              <h2>近 24 小时生成记录</h2>
              <div className="row history-meta">
                <small>{routePending ? '…' : history.length + ' 条'}</small>
                <Link to="/usage" className="text-link">
                  API 调用
                </Link>
              </div>
            </div>
            {routePending ? (
              <LoadingBlock label="正在加载生成记录…" />
            ) : !history.length ? (
              <div className="list benchmark-empty">
                <Empty icon={Inbox} title={`近 24 小时还没有${task.slice(0, 2)}作品`}>
                  可点击「立即生成」调用一次。
                  {key?.scope === 'api' && '普通密钥还可开启每小时自动测试。'}
                </Empty>
              </div>
            ) : (
              <div className="list">
                {history.map((entry) => {
                  const entryInfo = infoFor(entry.task)
                  return (
                    <div className="record pref" key={entry.id}>
                      <div>
                        <b>{entryInfo.labels[Number(entry.variant)] ?? entry.task}</b>
                        <small>
                          {scopeLabels[entry.scope]} · {entry.model} ·{' '}
                          {strengthLabel(entry.strength)} ·{' '}
                          {new Date(entry.time).toLocaleString('zh-CN')}
                        </small>
                      </div>
                      <button
                        type="button"
                        className="btn small"
                        onClick={() => setSelectedId(entry.id)}
                      >
                        查看结果
                      </button>
                    </div>
                  )
                })}
              </div>
            )}
          </section>
        </div>
      </div>
      {selected && (
        <Modal
          title={selected.task + ' · ' + selected.model}
          description="回答来自所选上游模型，仅供对比，内容以纯文本安全展示。"
          onClose={() => setSelectedId('')}
          size="wide"
        >
          <figure className="result-detail">
            <SvgPreview content={selected.content} />
            <pre className="model-output">{selected.content}</pre>
            <figcaption className="between wrap">
              <small>
                {scopeLabels[selected.scope]} · {new Date(selected.time).toLocaleString('zh-CN')} ·{' '}
                {strengthLabel(selected.strength)}
              </small>
              <CopyButton value={selected.content}>复制回答</CopyButton>
            </figcaption>
          </figure>
        </Modal>
      )}
      <Confirm value={pending} close={() => setPending(null)} />
    </div>
  )
}
