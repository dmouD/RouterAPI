import { useState } from 'react'
import { Link } from 'react-router'
import {
  ArrowUpRight,
  KeyRound,
  MessageSquare,
  Pencil,
  Plus,
  Search,
  Trash2,
  Users,
} from 'lucide-react'
import { ChannelMembers } from '../components/ChannelMembers'
import { useWorkspace } from '../components/Workspace'
import {
  Choices,
  Confirm,
  Empty,
  Modal,
  PageTitle,
  Refresh,
  Select,
  type Confirmation,
} from '../components/ui'
import { message, submit } from '../lib/api'
import { resourceFull } from '../lib/quota-form'
import {
  chatCompatibility,
  concurrencyIssue,
  modelIssue,
  protocolNames,
  splitModels,
} from '../lib/key-permissions'
import {
  canAdmin,
  channelOrders,
  channelOutletPolicies,
  channelPolicies,
  defaultChannelId,
  type Channel,
  type ChannelOrder,
  type ChannelPolicy,
  type KeyScope,
  type Upstream,
} from '../lib/workspace'
import '../styles/channels.css'

const scopeNames = { api: 'API Key', chatgpt: 'ChatGPT 套餐' } as const
const filters = ['全部', scopeNames.api, scopeNames.chatgpt] as const
const orders = {
  round_robin: '按会话轮询',
  least_concurrent: '最少并发',
  priority: '顺序优先',
  smart: '智能到期优先',
  pace: '节奏防浪费',
  least_used: '余量最充裕',
}
const policies = {
  pool_pause: '整池熔断',
  account_pause: '单账号隔离暂停',
  failover: '当次自动切换',
}
const outletNames: Record<Channel['outletPolicy'], string> = {
  inherit: '遵循账号线路',
  bound: '仅限已绑定 ISP',
  primary: '仅限当前走主线路',
  backup: '仅限当前走备用线路',
}
const apiOrders = ['inherit', 'round_robin', 'least_concurrent', 'priority']
const apiPolicies = ['inherit', 'account_pause']
const protocolNotice = chatCompatibility + '失败后不会自动改用其他协议重试。'
const count = new Intl.NumberFormat('zh-CN')

function upstreamLabel(upstreams: Upstream[], id: string) {
  const upstream = upstreams.find((item) => item.id === id)
  return upstream ? upstream.name + ' · ' + upstream.host : '上游未配置'
}

function channelStatus(channel: Channel, configured: boolean) {
  if (!channel.enabled) return '已停用'
  if (!configured) return '上游未配置'
  if (!channel.accountIds.length) return '待添加账号'
  if (!channel.availableModels.length) return '暂无可用模型'
  if (channel.maxConcurrency && channel.inFlight >= channel.maxConcurrency) return '并发已满'
  return '已启用'
}

function ChannelEditor({
  current,
  initialScope,
  close,
  saved,
}: {
  current?: Channel
  initialScope: KeyScope
  close: () => void
  saved: () => void
}) {
  const { workspace, refresh, notify } = useWorkspace()
  const { channels, upstreams, user } = workspace
  const [scope, setScope] = useState(current?.scope ?? initialScope)
  const [upstream, setUpstream] = useState(current?.upstreamId ?? 'default')
  const [apiProtocol, setApiProtocol] = useState<'responses' | 'chat_completions'>(
    current?.protocol === 'chat_completions' ? current.protocol : 'responses',
  )
  const [name, setName] = useState(current?.name ?? '')
  const [priority, setPriority] = useState(String(current?.priority ?? 100))
  const [weight, setWeight] = useState(String(current?.weight ?? 1))
  const [maxConcurrency, setMaxConcurrency] = useState(String(current?.maxConcurrency ?? 0))
  const [order, setOrder] = useState<ChannelOrder>(
    current?.order ?? (initialScope === 'api' ? 'round_robin' : 'inherit'),
  )
  const [policy, setPolicy] = useState<ChannelPolicy>(current?.policy ?? 'inherit')
  const [outletPolicy, setOutletPolicy] = useState<Channel['outletPolicy']>(
    current?.outletPolicy ?? 'inherit',
  )
  const [text, setText] = useState(current?.models.join(', ') ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null)
  const plan = scope === 'chatgpt'
  const canUsePlan = channels.some((item) => item.scope === 'chatgpt')
  const upstreamId = plan ? 'chatgpt' : upstream
  const managed = upstreams.find((item) => item.id === upstream)
  const protocol = plan ? 'chatgpt' : (managed?.protocol ?? apiProtocol)
  const missingUpstream = !plan && !upstreams.some((item) => item.id === upstream)
  const effectivePolicy = plan && policy === 'inherit' ? user.planPolicy : policy
  const orderOptions = channelOrders.filter((opt) => plan || apiOrders.includes(opt))
  const policyOptions = channelPolicies.filter((opt) => plan || apiPolicies.includes(opt))
  const models = splitModels(text)
  const catalog = [
    ...new Set(
      channels
        .filter(
          (item) =>
            item.scope === scope && item.upstreamId === upstreamId && item.protocol === protocol,
        )
        .flatMap((item) => item.availableModels),
    ),
  ]
  function validate() {
    if (!current && resourceFull(user, 'channels')) return '渠道配额已满，暂时无法新增。'
    if (!name.trim()) return '请输入渠道名称。'
    if (channels.some((item) => item.id !== current?.id && item.name === name.trim()))
      return '该渠道名称已存在，请换一个名称。'
    if (!/^\d+$/.test(priority) || Number(priority) > 1000) return '优先级应为 0 到 1000 的整数。'
    if (!/^\d+$/.test(weight) || Number(weight) < 1 || Number(weight) > 1000)
      return '权重应为 1 到 1000 的整数。'
    return concurrencyIssue(maxConcurrency) || modelIssue(models)
  }

  function submitForm() {
    if (busy) return
    const issue = validate()
    if (issue) return setError(issue)
    if (
      current &&
      models.length &&
      (!current.models.length || current.models.some((id) => !models.includes(id)))
    ) {
      setConfirmation({
        title: '缩小模型范围',
        description: '保存后，此渠道将立即中止不再允许的模型请求，关联密钥的可用模型也会改变。',
        confirm: '确认保存',
        action: save,
      })
    } else if (current?.models.length && !models.length) {
      setConfirmation({
        title: '清除模型限制',
        description: '此渠道将允许全部可用模型，关联密钥仍受各自的模型权限限制。',
        confirm: '确认保存',
        action: save,
      })
    } else void save()
  }

  async function save() {
    setBusy(true)
    setError('')
    const fields = {
      name: name.trim(),
      priority: Number(priority),
      weight: Number(weight),
      maxConcurrency: Number(maxConcurrency),
      order,
      policy,
      outletPolicy,
      models,
    }
    try {
      if (current) await submit('channels/edit', { id: current.id, ...fields })
      else await submit('channels/create', { scope, upstreamId, protocol, ...fields })
      await refresh(true)
      notify(current ? '渠道已更新' : '渠道已创建，请添加或移入账号。')
      saved()
    } catch (e) {
      setError(message(e))
      setBusy(false)
    }
  }

  return (
    <>
      <Modal
        title={current ? '编辑渠道' : '新建渠道'}
        size="wide"
        className="channel-editor"
        onClose={() => !busy && close()}
      >
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault()
            submitForm()
          }}
          onChange={() => setError('')}
        >
          <div className="channel-fields stack">
            <label className="field">
              渠道名称
              <input
                data-focus
                required
                maxLength={40}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如，日常开发"
              />
            </label>
            <div className="channel-endpoint">
              <div className="field">
                渠道类型
                <Select
                  label="渠道类型"
                  disabled={!!current || !canUsePlan}
                  value={scope}
                  options={[
                    { value: 'api', label: scopeNames.api },
                    { value: 'chatgpt', label: scopeNames.chatgpt, disabled: !canUsePlan },
                  ]}
                  onChange={(value) => {
                    if (value !== scope && (value === 'api' || value === 'chatgpt')) {
                      setScope(value)
                      setApiProtocol('responses')
                      setOrder(value === 'api' ? 'round_robin' : 'inherit')
                      setPolicy('inherit')
                      setText('')
                    }
                  }}
                />
              </div>
              <div className="field">
                上游协议
                <Select
                  label="上游协议"
                  disabled={!!current || plan || !!managed?.protocol}
                  value={protocol}
                  options={
                    plan
                      ? [{ value: 'chatgpt', label: protocolNames.chatgpt }]
                      : [
                          { value: 'responses', label: protocolNames.responses },
                          { value: 'chat_completions', label: protocolNames.chat_completions },
                        ]
                  }
                  onChange={(value) => {
                    if (
                      value !== apiProtocol &&
                      (value === 'responses' || value === 'chat_completions')
                    ) {
                      setApiProtocol(value)
                      setText('')
                    }
                  }}
                />
              </div>
              <div className="field">
                上游服务
                <Select
                  label="上游服务"
                  disabled={!!current || plan}
                  value={upstreamId}
                  options={
                    plan
                      ? [{ value: 'chatgpt', label: 'OpenAI 官方套餐端点' }]
                      : [
                          ...(missingUpstream
                            ? [{ value: upstreamId, label: '上游未配置', disabled: true }]
                            : []),
                          ...upstreams.map(({ id, enabled }) => ({
                            value: id,
                            label:
                              upstreamLabel(upstreams, id) + (enabled === false ? ' · 已停用' : ''),
                            disabled: enabled === false,
                          })),
                        ]
                  }
                  onChange={(value) => {
                    if (value !== upstream) {
                      setUpstream(value)
                      setText('')
                    }
                  }}
                />
              </div>
            </div>
            <small>
              创建后不能更改类型、协议和上游。
              {plan
                ? '仅支持本人授权并入池的套餐账号。'
                : managed?.protocol
                  ? '协议由上游配置指定。'
                  : '上游由服务器配置，仅使用 HTTPS。'}
            </small>
            {protocol === 'chat_completions' && <div className="note">{protocolNotice}</div>}
            <div className="channel-limits">
              <label className="field">
                优先级
                <input
                  required
                  type="number"
                  min="0"
                  max="1000"
                  value={priority}
                  onChange={(e) => setPriority(e.target.value)}
                />
              </label>
              <label className="field">
                权重
                <input
                  required
                  type="number"
                  min="1"
                  max="1000"
                  value={weight}
                  onChange={(e) => setWeight(e.target.value)}
                />
              </label>
              <label className="field">
                最大并发数
                <input
                  required
                  type="number"
                  min="0"
                  max="1000"
                  value={maxConcurrency}
                  onChange={(e) => setMaxConcurrency(e.target.value)}
                />
              </label>
            </div>
            <small>
              新会话优先分配给优先级数值较大的渠道。
              {plan
                ? '同级优先选择可用额度较充裕的渠道，再按权重分配。未知额度不视为耗尽。'
                : '同级按权重分配。'}
              最大并发数填 0 表示不限。
            </small>
            <div className="grid-2">
              <div className="field">
                账号调度
                <Select
                  label="账号调度"
                  value={order}
                  options={orderOptions.map((value) => ({
                    value,
                    label:
                      value !== 'inherit'
                        ? orders[value]
                        : plan
                          ? '沿用个人设置 · ' + orders[user.planOrder]
                          : '按请求轮询',
                  }))}
                  onChange={(value) =>
                    setOrder(orderOptions.find((item) => item === value) ?? order)
                  }
                />
              </div>
              <div className="field">
                异常策略
                <Select
                  label="异常策略"
                  value={policy}
                  options={policyOptions.map((value) => ({
                    value,
                    label: plan
                      ? value === 'inherit'
                        ? '沿用个人设置 · ' + policies[user.planPolicy]
                        : policies[value]
                      : value === 'inherit'
                        ? '明确拒绝后切换'
                        : '当次不切换',
                  }))}
                  onChange={(value) =>
                    setPolicy(policyOptions.find((item) => item === value) ?? policy)
                  }
                />
              </div>
            </div>
            <small>
              {effectivePolicy === 'pool_pause'
                ? '遇到授权或额度拒绝时，暂停本渠道的全部账号，需手动恢复。'
                : effectivePolicy === 'account_pause'
                  ? plan
                    ? '遇到授权或额度拒绝时只暂停异常账号，当次不切换。'
                    : '上游拒绝时直接返回错误，当次不切换账号。'
                  : '仅在上游明确拒绝、尚未输出时允许切换账号。'}
              不跨渠道重放请求。调度与异常策略仅影响新请求。
            </small>
            <div className="channel-outlet">
              <div className="field">
                网关 ISP 出口
                <Select
                  label="网关 ISP 出口"
                  value={outletPolicy}
                  options={channelOutletPolicies.map((value) => ({
                    value,
                    label: outletNames[value],
                  }))}
                  onChange={(value) =>
                    setOutletPolicy(
                      channelOutletPolicies.find((item) => item === value) ?? outletPolicy,
                    )
                  }
                />
              </div>
              <small>
                仅按账号当前选中的出口筛选新请求。保留账号的主备策略，不会强制切换线路。
              </small>
            </div>
            <div className="stack-sm">
              <label className="field">
                允许的模型
                <textarea
                  rows={2}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  placeholder="留空允许所有可用模型，多个模型 ID 用逗号或空格分隔"
                />
              </label>
              {catalog.length > 0 && (
                <div className="row wrap channel-models" role="group" aria-label="同上游可选模型">
                  {catalog.map((model) => (
                    <button
                      className="chip"
                      type="button"
                      key={model}
                      aria-pressed={models.includes(model)}
                      onClick={() =>
                        setText(
                          (models.includes(model)
                            ? models.filter((item) => item !== model)
                            : [...models, model]
                          ).join(', '),
                        )
                      }
                    >
                      {model}
                    </button>
                  ))}
                </div>
              )}
              <small>
                {models.length
                  ? '仅允许列出的 ' + models.length + ' 个模型。'
                  : '允许全部可用模型。'}
                实际调用还需符合账号和密钥权限。
              </small>
            </div>
          </div>
          <div className="channel-submit stack-sm">
            {error && (
              <div className="warning" role="alert">
                {error}
              </div>
            )}
            <div className="dialog-actions">
              <button className="btn" type="button" disabled={busy} onClick={close}>
                取消
              </button>
              <button className="btn primary" disabled={busy}>
                {busy ? '正在保存…' : current ? '保存修改' : '创建渠道'}
              </button>
            </div>
          </div>
        </form>
      </Modal>
      <Confirm value={confirmation} close={() => setConfirmation(null)} />
    </>
  )
}

export function Channels() {
  const { workspace, perform, notify } = useWorkspace()
  const { channels, upstreams, keys } = workspace
  const full = resourceFull(workspace.user, 'channels')
  const keysFull = resourceFull(workspace.user, 'keys')
  const [filter, setFilter] = useState<(typeof filters)[number]>('全部')
  const [query, setQuery] = useState('')
  const [editor, setEditor] = useState<Channel | 'new' | null>(null)
  const [memberId, setMemberId] = useState('')
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null)
  const [busy, setBusy] = useState(false)
  const canUsePlan = channels.some((item) => item.scope === 'chatgpt')
  const selected = channels.find((item) => item.id === memberId)
  const search = query.trim().toLowerCase()
  const visible = channels
    .filter(
      (channel) =>
        (!canUsePlan || filter === '全部' || filter === scopeNames[channel.scope]) &&
        [
          channel.name,
          scopeNames[channel.scope],
          protocolNames[channel.protocol],
          channel.scope === 'api' ? upstreamLabel(upstreams, channel.upstreamId) : 'OpenAI',
          ...channel.availableModels,
          ...channel.models,
        ].some((item) => item.toLowerCase().includes(search)),
    )
    .sort((a, b) => b.priority - a.priority)

  function reset() {
    setQuery('')
    setFilter('全部')
  }

  function confirmChange(channel: Channel, remove = false) {
    if (
      remove &&
      (channel.accountIds.length || keys.some((key) => key.channelIds.includes(channel.id)))
    ) {
      notify('请先移出全部账号，并在「API 密钥」中解除该渠道的关联。', true)
      return
    }
    const action = remove ? '删除' : channel.enabled ? '停用' : '启用'
    setConfirmation({
      title: action + '渠道',
      description:
        '「' +
        channel.name +
        '」' +
        (remove
          ? '将永久删除，无法恢复。'
          : channel.enabled
            ? '将停止接收新请求，并中止此渠道正在进行的网关调用和智商测试。定时任务会保留，届时若无可用渠道会记录失败。'
            : '将重新参与调度，关联密钥可调用此渠道的可用账号。'),
      confirm: '确认' + action,
      action: async () => {
        setBusy(true)
        await perform(
          remove ? 'channels/delete' : 'channels/toggle',
          { id: channel.id, confirm: true, ...(!remove && { enabled: !channel.enabled }) },
          '渠道已' + action,
        )
        setBusy(false)
      },
    })
  }

  return (
    <div className="stack-lg channels">
      <PageTitle title="渠道管理">
        <Refresh label="刷新渠道" message="已刷新渠道数据" />
        <button className="btn primary" disabled={full || busy} onClick={() => setEditor('new')}>
          <Plus />
          新建渠道
        </button>
      </PageTitle>
      {(canAdmin(workspace.user, 'upstreams') || canAdmin(workspace.user, 'models')) && (
        <div className="row wrap">
          <small>全站配置</small>
          {canAdmin(workspace.user, 'upstreams') && (
            <Link className="text-link" to="/admin/upstreams">
              上游管理
            </Link>
          )}
          {canAdmin(workspace.user, 'models') && (
            <Link className="text-link" to="/admin/models">
              模型管理
            </Link>
          )}
        </div>
      )}
      {full && (
        <div className="warning" role="status">
          已达 {workspace.user.quotas.channels} 个渠道上限，含内置及停用渠道。仍可编辑已有渠道。
        </div>
      )}
      <div className="between channel-filter">
        {canUsePlan ? (
          <Choices items={filters} value={filter} label="筛选渠道类型" change={setFilter} />
        ) : (
          <small>当前访问方式仅支持 API Key 渠道。</small>
        )}
        <label className="row">
          <Search aria-hidden="true" size={16} />
          <input
            type="search"
            aria-label="搜索渠道"
            placeholder="搜索渠道、上游、协议或模型"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      </div>
      <section className="stack channel-list" aria-label="渠道列表">
        {visible.map((channel) => {
          const { id, scope, name, accountIds, enabled, maxConcurrency, inFlight, order, models } =
            channel
          const plan = scope === 'chatgpt'
          const builtin = id === defaultChannelId(scope)
          const members = accountIds.length
          const configured = plan || upstreams.some((item) => item.id === channel.upstreamId)
          const available = configured ? channel.availableModels : []
          const linked = keys.filter((key) => key.channelIds.includes(id))
          const paused =
            !plan && upstreams.find((item) => item.id === channel.upstreamId)?.enabled === false
          const status = paused ? '上游已停用' : channelStatus(channel, configured)
          const keyUrl =
            '/keys?' + (plan ? 'scope=chatgpt&' : '') + 'channel=' + encodeURIComponent(id)
          return (
            <article className="panel channel-card" key={id} aria-label={name}>
              <div className="between">
                <div className="identity">
                  <span className="symbol">{plan ? <MessageSquare /> : <KeyRound />}</span>
                  <div>
                    <div className="row wrap">
                      <h2>{name}</h2>
                      {builtin && <span className="badge">内置</span>}
                      <span
                        className={
                          'status' + (!enabled ? ' off' : status === '已启用' ? '' : ' warn')
                        }
                      >
                        <i />
                        {status}
                      </span>
                    </div>
                    <small>
                      {!plan && 'API Key · '}
                      {protocolNames[channel.protocol]} ·{' '}
                      {plan ? 'OpenAI 官方套餐端点' : upstreamLabel(upstreams, channel.upstreamId)}
                    </small>
                  </div>
                </div>
                <div className="row wrap">
                  <button className="btn small" disabled={busy} onClick={() => setMemberId(id)}>
                    <Users />
                    管理账号
                  </button>
                  <button className="btn small" disabled={busy} onClick={() => setEditor(channel)}>
                    <Pencil />
                    编辑
                  </button>
                  <button
                    className="btn small"
                    disabled={busy || paused}
                    onClick={() => confirmChange(channel)}
                  >
                    {enabled ? '停用' : '启用'}
                  </button>
                  {!builtin && (
                    <button
                      className="icon-button"
                      aria-label="删除渠道"
                      disabled={busy}
                      onClick={() => confirmChange(channel, true)}
                    >
                      <Trash2 />
                    </button>
                  )}
                </div>
              </div>
              <div className="channel-data">
                <div>
                  <small>渠道资源</small>
                  <b>
                    {members} 个账号 · {linked.length} 个密钥
                  </b>
                  {enabled && configured && !keysFull && (
                    <Link className="text-link" to={keyUrl}>
                      <Plus />
                      创建密钥
                    </Link>
                  )}
                  {enabled && configured && keysFull && (
                    <Link className="text-link" to="/keys">
                      密钥配额已满
                    </Link>
                  )}
                </div>
                <div>
                  <small>调度策略</small>
                  <b>
                    优先级 {channel.priority} · 权重 {channel.weight}
                  </b>
                  <small>
                    {order === 'inherit'
                      ? plan
                        ? orders[workspace.user.planOrder] + '（继承）'
                        : '按请求轮询'
                      : orders[order]}
                  </small>
                  <small>ISP · {outletNames[channel.outletPolicy]}</small>
                </div>
                <div>
                  <small>实时并发</small>
                  <b>
                    {inFlight} / {maxConcurrency || '不限'}
                  </b>
                  <small>{available.length} 个可用模型</small>
                </div>
                <Link
                  className="channel-usage"
                  aria-label={'查看' + name + '的使用记录'}
                  to={'/usage?channel=' + encodeURIComponent(id)}
                >
                  <span className="text-link">
                    累计用量
                    <ArrowUpRight />
                  </span>
                  <b>{count.format(channel.requests)} 次请求</b>
                  <small>{count.format(channel.tokens)} Token</small>
                </Link>
              </div>
              {channel.protocol === 'chat_completions' && (
                <small className="channel-protocol-note">{protocolNotice}</small>
              )}
              {!!(models.length || available.length || linked.length) && (
                <details>
                  <summary>
                    {models.length ? '仅允许 ' + models.length + ' 个模型' : '允许全部可用模型'}
                    {!!linked.length && ' · 查看关联密钥'}
                  </summary>
                  {models.length > 0 && <small>指定模型 · {models.join('、')}</small>}
                  <small>可用模型 · {available.join('、') || '暂无'}</small>
                  {!!linked.length && (
                    <small>
                      关联密钥 ·{' '}
                      {linked.map((key) => key.name + (key.active ? '' : '（已停用）')).join('、')}{' '}
                      <Link className="text-link" to="/keys">
                        管理密钥
                      </Link>
                    </small>
                  )}
                </details>
              )}
            </article>
          )
        })}
        {!visible.length && (
          <Empty
            icon={Search}
            title="没有匹配的渠道"
            action={
              <button className="btn" onClick={reset}>
                清除筛选
              </button>
            }
          />
        )}
      </section>
      <small>
        每 10 秒刷新，打开弹窗时暂停。用量仅统计已记录渠道的请求。已有会话优先沿用原渠道。
      </small>
      {editor && (
        <ChannelEditor
          current={editor === 'new' ? undefined : editor}
          initialScope={canUsePlan && filter === scopeNames.chatgpt ? 'chatgpt' : 'api'}
          close={() => setEditor(null)}
          saved={() => {
            setEditor(null)
            reset()
          }}
        />
      )}
      {selected && (
        <ChannelMembers
          channel={selected}
          outletLabel={outletNames[selected.outletPolicy]}
          close={() => setMemberId('')}
        />
      )}
      <Confirm value={confirmation} close={() => setConfirmation(null)} />
    </div>
  )
}
