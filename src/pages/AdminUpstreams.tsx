import { useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { LockKeyhole, Plus, Server, Trash2 } from 'lucide-react'
import {
  AdminPager,
  AdminRefresh,
  AdminState,
  AdminTable,
  useAdminQuery,
} from '../components/AdminUI'
import {
  CatalogConfirm,
  CatalogSearch,
  useCatalogSave,
  type CatalogChange,
} from '../components/CatalogUI'
import { Choices, Empty, Modal, PageTitle, Select, TextLink } from '../components/ui'
import { useWorkspace } from '../components/Workspace'
import { ApiError, message, post } from '../lib/api'
import { connectionMessage, upstreamDraftIssue } from '../lib/catalog-form'
import { protocolNames } from '../lib/key-permissions'
import {
  adminUpstreamsSchema,
  canAdmin,
  providerPresets,
  upstreamCheckSchema,
  upstreamProtocols,
  type AdminUpstream,
  type UpstreamCheck,
  type UpstreamProtocol,
} from '../lib/workspace'

const origins = { server: '服务端配置', managed: '后台添加', plan: '套餐内置' }
const filters = ['全部', '后台添加', '已停用'] as const
const protocols = upstreamProtocols.map((value) => ({ value, label: protocolNames[value] }))
const pageSize = 15
type DialogProps = { close: () => void; saved: () => void }

function UpstreamEditor({
  items,
  current,
  close,
  saved,
}: DialogProps & { items: AdminUpstream[]; current?: AdminUpstream }) {
  const [preset, setPreset] = useState<string>(providerPresets[0].name)
  const [name, setName] = useState(current?.name ?? '')
  const [url, setUrl] = useState(current?.url ?? '')
  const [protocol, setProtocol] = useState<UpstreamProtocol>(current?.protocol ?? 'responses')
  const { busy, error, setError, run } = useCatalogSave(saved)
  const locked = !!current && !!(current.channels || current.models)
  function apply(value: string) {
    const option = providerPresets.find((item) => item.name === value)
    if (!option) return
    setPreset(value)
    setName(value === providerPresets[0].name ? '' : value)
    setUrl(option.url)
    setProtocol(option.protocol)
    setError('')
  }
  function save(e: FormEvent) {
    e.preventDefault()
    const issue = upstreamDraftIssue(name, url.trim(), items, current?.id)
    if (issue) return setError(issue)
    const fields = { name: name.trim(), url: url.trim(), protocol }
    void run({
      path: 'save-upstream',
      body: current
        ? {
            ...fields,
            id: current.id,
            version: current.version,
            enabled: current.enabled,
            confirm: true,
          }
        : fields,
      success: current ? '上游配置已更新' : '上游已添加，可在渠道管理中选择。',
    })
  }
  return (
    <Modal
      className="catalog-dialog"
      title={current ? '编辑上游' : '新增上游'}
      onClose={() => !busy && close()}
    >
      <form className="stack" onSubmit={save}>
        {!current && (
          <div className="field">
            供应商预设
            <Select
              label="供应商预设"
              data-focus
              options={providerPresets.map((item) => item.name)}
              value={preset}
              onChange={apply}
            />
            <small>切换预设会填写名称、基址和协议。New API 需填写自己的部署地址。</small>
          </div>
        )}
        <label className="field">
          上游名称
          <input
            data-focus={current ? 'true' : undefined}
            aria-label="上游名称"
            value={name}
            maxLength={64}
            placeholder="例如 开发环境"
            required
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="field">
          HTTPS 基址
          <input
            aria-label="HTTPS 基址"
            value={url}
            type="url"
            maxLength={2048}
            autoComplete="off"
            spellCheck={false}
            placeholder="https://gateway.example.org/v1"
            disabled={locked}
            required
            onChange={(e) => setUrl(e.target.value)}
          />
          <small>
            保留供应商要求的版本路径，系统会追加 /models 和推理接口。请勿填写密钥或查询参数。
          </small>
        </label>
        <div className="field">
          上游协议
          <Select
            label="上游协议"
            options={protocols}
            value={protocol}
            disabled={locked}
            onChange={(value) => {
              if (value === 'responses' || value === 'chat_completions') setProtocol(value)
            }}
          />
        </div>
        {locked ? (
          <p className="note">
            已有 {current.channels} 个渠道、{current.models}{' '}
            条模型规则引用此上游。更换地址或协议请新建上游并迁移。
          </p>
        ) : (
          <p className="note">
            保存后所有工作空间均可选择此上游。用户仍需自行添加账号和线路，保存操作不会发起外部请求。
          </p>
        )}
        {error && (
          <div className="warning" role="alert">
            {error}
          </div>
        )}
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={close} disabled={busy}>
            取消
          </button>
          <button className="btn primary" disabled={busy}>
            {busy ? '保存中…' : '保存上游'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

function ConnectionCheck({ item, close }: { item: AdminUpstream; close: () => void }) {
  const { workspace, refresh } = useWorkspace()
  const lines = workspace.lines.filter((line) => line.healthy)
  const [selected, setSelected] = useState(lines[0]?.id ?? '')
  const [result, setResult] = useState<UpstreamCheck>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const line = lines.find((option) => option.id === selected)
  async function check() {
    if (!line || busy) return
    setBusy(true)
    setError('')
    setResult(undefined)
    try {
      setResult(
        await post(
          'admin/check-upstream',
          { id: item.id, version: item.version, lineId: line.id, confirm: true },
          upstreamCheckSchema,
        ),
      )
    } catch (e) {
      setError(message(e))
      if (e instanceof ApiError && [401, 403].includes(e.status)) void refresh()
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title="检测上游连接" className="catalog-dialog" onClose={() => !busy && close()}>
      <div className="stack">
        <div className="catalog-route">
          <strong>{item.name}</strong>
          <code>{item.host}</code>
        </div>
        <p>
          仅通过你选择的 ISP 发送一次 GET /models，不使用账号凭据，不调用模型。收到 401 或 403
          说明服务有响应，账号权限仍需单独核对。
        </p>
        {lines.length ? (
          <div className="field">
            我的 ISP
            <Select
              label="我的 ISP"
              value={selected}
              disabled={busy}
              onChange={(v) => {
                setSelected(v)
                setResult(undefined)
                setError('')
              }}
              options={lines.map((l) => ({ value: l.id, label: l.name + ' · ' + l.exitIp }))}
            />
          </div>
        ) : (
          <div className="warning" role="status">
            暂无可用线路，请先在 <Link to="/proxy">我的 ISP</Link> 添加或复检本人线路。
          </div>
        )}
        {result && (
          <div className="catalog-route" role="status">
            <strong>
              HTTP {result.status} · {result.duration} ms
            </strong>
            {connectionMessage(result)}
          </div>
        )}
        {error && (
          <div className="warning" role="alert">
            {error}
          </div>
        )}
        <div className="dialog-actions">
          <button className="btn" type="button" onClick={close} data-focus disabled={busy}>
            {result ? '关闭检测' : '取消'}
          </button>
          <button
            className="btn primary"
            type="button"
            disabled={busy || !line}
            onClick={() => void check()}
          >
            {busy ? '检测中…' : result ? '再次检测' : '确认检测'}
          </button>
        </div>
      </div>
    </Modal>
  )
}

function changeFor(item: AdminUpstream, remove = false): CatalogChange {
  const ref = { id: item.id, version: item.version, confirm: true }
  if (remove)
    return {
      path: 'delete-upstream',
      body: ref,
      title: '删除上游',
      description:
        '删除「' + item.name + '」后，所有工作空间都无法再选择此入口。历史使用记录保留。',
      label: '确认删除',
      success: '上游已删除',
      danger: true,
    }
  const action = item.enabled ? '停用' : '启用'
  return {
    path: 'save-upstream',
    body: {
      ...ref,
      name: item.name,
      url: item.url,
      protocol: item.protocol,
      enabled: !item.enabled,
    },
    title: action + '上游',
    description: item.enabled
      ? '「' +
        item.name +
        '」关联的 ' +
        item.channels +
        ' 个渠道将停止接收请求，并中止该上游正在进行的调用、目录读取和质检。已处理的请求仍可能计费。'
      : '恢复「' + item.name + '」的可用性。原本启用的渠道和密钥将重新参与调度。',
    label: '确认' + action,
    success: '上游已' + action,
    danger: item.enabled,
  }
}

export function AdminUpstreams() {
  const {
    workspace: { user },
  } = useWorkspace()
  const query = useAdminQuery('upstreams', {}, adminUpstreamsSchema)
  const [filter, setFilter] = useState<(typeof filters)[number]>('全部')
  const [text, setText] = useState('')
  const [page, setPage] = useState(1)
  const [editor, setEditor] = useState<AdminUpstream | 'new'>()
  const [probe, setProbe] = useState<AdminUpstream>()
  const [pending, setPending] = useState<CatalogChange>()
  const items = query.data?.items ?? []
  const rows = items.filter(
    (item) =>
      (filter === '全部' || (filter === '已停用' ? !item.enabled : item.origin === 'managed')) &&
      [item.name, item.host, item.protocol ? protocolNames[item.protocol] : '']
        .join(' ')
        .toLowerCase()
        .includes(text.trim().toLowerCase()),
  )
  if (filter === '后台添加') rows.reverse()
  const current = Math.min(page, Math.max(1, Math.ceil(rows.length / pageSize)))
  function saved() {
    if (editor === 'new') {
      setFilter('后台添加')
      setText('')
      setPage(1)
    }
    setPending(undefined)
    setEditor(undefined)
    query.reload()
  }
  return (
    <>
      <PageTitle title="上游管理">
        <AdminRefresh {...query} />
        <button
          type="button"
          className="btn primary"
          disabled={!query.data}
          onClick={() => setEditor('new')}
        >
          <Plus size={16} />
          新增上游
        </button>
      </PageTitle>
      <section className="admin-stack catalog-page">
        <div className="catalog-title">
          <p>维护全站可选的 API 入口。保存后立即生效，账号与密钥仍由各工作空间管理。</p>
          <TextLink to="/channels">渠道管理</TextLink>
        </div>
        <div className="admin-filters">
          <Choices
            label="上游筛选"
            items={filters}
            value={filter}
            change={(v) => {
              setFilter(v)
              setPage(1)
            }}
          />
          <CatalogSearch
            label="搜索上游、域名或协议"
            value={text}
            change={(v) => {
              setText(v)
              setPage(1)
            }}
          />
        </div>
        <AdminState {...query} />
        {query.data &&
          (rows.length ? (
            <>
              <AdminTable
                label="上游列表"
                layout="record"
                rows={rows.slice((current - 1) * pageSize, current * pageSize)}
                rowKey={(r) => r.id}
                columns={[
                  [
                    '上游服务',
                    (r) => (
                      <div className="catalog-identity">
                        {r.origin === 'managed' ? <Server size={18} /> : <LockKeyhole size={17} />}
                        <div>
                          <b>{r.name}</b>
                          <small>{r.host}</small>
                        </div>
                      </div>
                    ),
                  ],
                  [
                    '协议',
                    (r) =>
                      r.protocol
                        ? protocolNames[r.protocol]
                        : r.origin === 'plan'
                          ? 'ChatGPT'
                          : '按渠道选择',
                  ],
                  ['关联渠道', (r) => r.channels + ' 个'],
                  [
                    '模型规则',
                    (r) =>
                      r.origin === 'plan' ? (
                        '官方目录'
                      ) : canAdmin(user, 'models') ? (
                        <Link
                          className="text-link"
                          to={'/admin/models?upstream=' + encodeURIComponent(r.id)}
                          aria-label={'管理 ' + r.name + ' 的模型'}
                        >
                          {r.models} 条
                        </Link>
                      ) : (
                        r.models + ' 条'
                      ),
                  ],
                  [
                    '状态',
                    (r) => (
                      <div className="row wrap">
                        <span
                          className={
                            'badge' + (r.enabled && r.origin === 'managed' ? ' green' : '')
                          }
                        >
                          {!r.enabled
                            ? '已停用'
                            : r.origin === 'managed'
                              ? '已启用'
                              : origins[r.origin]}
                        </span>
                        {canAdmin(user, 'monitor') && (
                          <Link
                            className="text-link"
                            to={'/admin/monitor?upstreamId=' + encodeURIComponent(r.id)}
                            aria-label={'查看 ' + r.name + ' 的健康统计'}
                          >
                            健康统计
                          </Link>
                        )}
                      </div>
                    ),
                  ],
                  [
                    '操作',
                    (r) => (
                      <div className="row wrap catalog-actions">
                        {r.origin === 'plan' ? (
                          <small>固定端点</small>
                        ) : (
                          <>
                            {r.enabled && (
                              <button className="btn small" onClick={() => setProbe(r)}>
                                检测
                              </button>
                            )}
                            {r.origin === 'managed' && (
                              <>
                                <button className="btn small" onClick={() => setEditor(r)}>
                                  编辑
                                </button>
                                <button
                                  className="btn small"
                                  onClick={() => setPending(changeFor(r))}
                                >
                                  {r.enabled ? '停用' : '启用'}
                                </button>
                                <button
                                  className="icon-button"
                                  title={
                                    r.channels || r.models ? '请先移除渠道与模型引用' : '删除上游'
                                  }
                                  disabled={!!(r.channels || r.models)}
                                  aria-label={'删除上游 ' + r.name}
                                  onClick={() => setPending(changeFor(r, true))}
                                >
                                  <Trash2 size={15} />
                                </button>
                              </>
                            )}
                          </>
                        )}
                      </div>
                    ),
                  ],
                ]}
              />
              <AdminPager
                page={current}
                pageSize={pageSize}
                total={rows.length}
                onChange={setPage}
              />
            </>
          ) : (
            <Empty icon={Server} title="没有符合条件的上游">
              {filter === '后台添加' && !text
                ? '点击「新增上游」选择供应商预设或填写自定义地址。'
                : '请调整筛选条件。'}
            </Empty>
          ))}
        <small>
          服务端配置由部署者维护。ChatGPT
          套餐始终连接官方端点。已有渠道或模型规则引用的上游只能改名、停用或恢复。
        </small>
      </section>
      {editor && (
        <UpstreamEditor
          current={editor === 'new' ? undefined : editor}
          items={items}
          close={() => setEditor(undefined)}
          saved={saved}
        />
      )}
      {probe && <ConnectionCheck item={probe} close={() => setProbe(undefined)} />}
      {pending && (
        <CatalogConfirm change={pending} close={() => setPending(undefined)} saved={saved} />
      )}
    </>
  )
}
