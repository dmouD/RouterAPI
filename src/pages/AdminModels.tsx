import { useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router'
import { ArrowRight, Boxes, Plus, Trash2 } from 'lucide-react'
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
import { adminModelsSchema, canAdmin, type AdminModelsData, type ModelRule } from '../lib/workspace'
import { catalogRows, modelDraftIssue, type CatalogRow } from '../lib/catalog-form'

const filters = ['全部', '仅别名', '已停用'] as const
const pageSize = 20
const sourceOptions = (data: AdminModelsData) =>
  data.sources.map((item) => ({
    value: item.id,
    label: item.name + (!item.enabled ? ' · 已停用' : ''),
  }))

function ModelEditor({
  data,
  initial,
  existing,
  close,
  saved,
}: {
  data: AdminModelsData
  initial: string
  existing?: ModelRule
  close: () => void
  saved: (sourceId: string) => void
}) {
  const [sourceId, setSourceId] = useState(
    existing?.upstreamId || initial || data.sources[0]?.id || '',
  )
  const [target, setTarget] = useState(existing?.target ?? '')
  const [name, setName] = useState(existing?.name ?? '')
  const { error, setError, busy, run } = useCatalogSave(() => saved(sourceId))
  const source = data.sources.find((item) => item.id === sourceId)
  const real = target.trim()
  const publicId = name.trim() || real
  const blocked = data.rules.some(
    (item) => item.upstreamId === sourceId && item.name === real && !item.enabled,
  )
  const [confirm, setConfirm] = useState<CatalogChange>()
  function save(e: FormEvent) {
    e.preventDefault()
    const issue = modelDraftIssue(data, sourceId, publicId, real, existing?.id)
    if (issue) return setError(issue)
    if (existing) {
      if (real === existing.name) return setError('别名不能改为原名规则，请使用其他上游模型 ID。')
      setConfirm({
        title: '更改模型映射',
        description:
          '「' +
          existing.name +
          '」将从 ' +
          existing.target +
          ' 改为 ' +
          real +
          '。当前别名的在途请求会中断，后续请求仅在账号目录包含新目标时可用。请核对费用与权限。',
        label: '确认更改',
        danger: true,
        path: 'save-model',
        body: {
          id: existing.id,
          version: existing.version,
          target: real,
          enabled: existing.enabled,
          confirm: true,
        },
        success: '模型映射已更新',
      })
      return
    }
    void run({
      path: 'save-model',
      body: { upstreamId: sourceId, name: publicId, target: real, enabled: true, confirm: true },
      success: '模型配置已保存',
    })
  }
  return (
    <>
      <Modal
        className="catalog-dialog"
        title={existing ? '编辑模型映射' : '新增模型'}
        onClose={() => !busy && close()}
      >
        <form className="stack" onSubmit={save}>
          <div className="field">
            上游服务
            <Select
              label="上游服务"
              value={sourceId}
              disabled={!!existing}
              options={sourceOptions(data)}
              onChange={(v) => {
                setSourceId(v)
                setName('')
                setTarget('')
                setError('')
              }}
            />
            {source && (
              <small>
                {source.host}
                {!source.enabled ? ' · 上游已停用，恢复后配置才会生效。' : ''}
              </small>
            )}
          </div>
          <label className="field">
            上游模型 ID
            <input
              data-focus
              required
              aria-label="上游模型 ID"
              maxLength={200}
              spellCheck={false}
              autoComplete="off"
              placeholder="供应商提供的原始模型 ID"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
            />
          </label>
          {source && source.ownModels.length > 0 && (
            <div className="field">
              从我的账号目录填入
              <Select
                label="从我的账号目录填入"
                value={source.ownModels.includes(target) ? target : ''}
                options={[
                  { value: '', label: '选择已读取的模型', disabled: true },
                  ...source.ownModels,
                ]}
                onChange={setTarget}
              />
            </div>
          )}
          <label className="field">
            对外模型 ID
            <input
              aria-label="对外模型 ID"
              maxLength={200}
              spellCheck={false}
              autoComplete="off"
              placeholder="留空使用原名，填入别名则新增映射"
              value={name}
              disabled={!!existing}
              onChange={(e) => setName(e.target.value)}
            />
            <small>渠道和密钥按对外 ID 授权。设置别名后原名仍可按原权限使用。</small>
          </label>
          {real && (
            <div className="catalog-route" aria-live="polite">
              <small>客户端请求 → 上游实际请求</small>
              <div>
                <code>{publicId}</code>
                <ArrowRight size={15} />
                <code>{real}</code>
              </div>
              {blocked && <small>该原名已停用，指向它的别名也会停用。</small>}
            </div>
          )}
          <p className="note">
            配置对使用该上游的全部工作空间生效。只有账号实际支持的模型才能被调度，保存不会发起推理。
          </p>
          {error && (
            <div className="warning" role="alert">
              {error}
            </div>
          )}
          <div className="dialog-actions">
            <button className="btn" type="button" onClick={close} disabled={busy}>
              取消
            </button>
            <button
              className="btn primary"
              disabled={busy || !source || (!!existing && existing.target === real)}
            >
              {busy ? '保存中…' : '保存模型'}
            </button>
          </div>
        </form>
      </Modal>
      {confirm && (
        <CatalogConfirm
          change={confirm}
          saved={() => saved(sourceId)}
          close={() => setConfirm(undefined)}
        />
      )}
    </>
  )
}

function changeFor({ rule, source, name, target }: CatalogRow, remove = false): CatalogChange {
  const ref = rule ? { id: rule.id, version: rule.version } : { upstreamId: source.id, name }
  const alias = target !== name
  const label = '「' + source.name + ' / ' + name + '」'
  if (remove)
    return {
      path: 'delete-model',
      body: { ...ref, confirm: true },
      title: '删除模型配置',
      label: '确认删除',
      description:
        label +
        (alias
          ? '的别名将失效，在途调用会中断。使用该别名的密钥或任务需要改用其他可用模型。'
          : '将恢复跟随账号原始目录。如果当前为停用状态，原名和相关别名可能重新可用。') +
        '不会删除上游账号或历史记录。',
      danger: true,
      success: '模型配置已删除',
    }
  const enabled = rule?.enabled === false
  const action = enabled ? '启用' : '停用'
  return {
    path: 'save-model',
    body: { ...ref, target, enabled, confirm: true },
    title: action + '模型',
    label: '确认' + action,
    danger: !enabled,
    success: '模型配置已' + action,
    description:
      label +
      (enabled
        ? '会重新按账号目录、渠道和密钥权限提供服务。'
        : alias
          ? '将停止接收请求，并中止该别名的在途调用。原始模型 ID 的授权保持不变。'
          : '及其所有别名将立即停止调度，对应的在途调用和质检也会中断。上游已处理的部分仍可能计费。'),
  }
}

export function AdminModels() {
  const {
    workspace: { user },
  } = useWorkspace()
  const query = useAdminQuery('models', {}, adminModelsSchema)
  const { data } = query
  const [params, setParams] = useSearchParams()
  const selected = params.get('upstream') ?? ''
  const [filter, setFilter] = useState<(typeof filters)[number]>('全部')
  const [text, setText] = useState('')
  const [page, setPage] = useState(1)
  const [editor, setEditor] = useState<'new' | ModelRule>()
  const [pending, setPending] = useState<CatalogChange>()
  const source = data?.sources.find((item) => item.id === selected)
  const missing = !!selected && !!data && !source
  const rows = (data ? catalogRows(data) : []).filter(
    (row) =>
      (!selected || row.source.id === selected) &&
      (filter === '全部' || (filter === '已停用' ? !row.enabled : row.name !== row.target)) &&
      [row.name, row.target, row.source.name]
        .join(' ')
        .toLowerCase()
        .includes(text.trim().toLowerCase()),
  )
  const current = Math.min(page, Math.max(1, Math.ceil(rows.length / pageSize)))
  function saved(sourceId?: string) {
    if (editor === 'new') {
      setFilter('全部')
      setText('')
      setPage(1)
      if (sourceId && sourceId !== selected) setParams({ upstream: sourceId })
    }
    setEditor(undefined)
    setPending(undefined)
    query.reload()
  }
  return (
    <>
      <PageTitle title="模型管理">
        <AdminRefresh {...query} />
        <button
          type="button"
          className="btn primary"
          disabled={!data || missing}
          onClick={() => setEditor('new')}
        >
          <Plus size={16} />
          新增模型
        </button>
      </PageTitle>
      <section className="admin-stack catalog-page">
        <div className="catalog-title">
          <p>管理 API 上游的对外模型名称和可用状态。ChatGPT 套餐沿用官方目录和逐模型质检。</p>
          {canAdmin(user, 'upstreams') && <TextLink to="/admin/upstreams">上游管理</TextLink>}
        </div>
        <div className="admin-filters">
          <Choices
            label="模型筛选"
            items={filters}
            value={filter}
            change={(v) => {
              setFilter(v)
              setPage(1)
            }}
          />
          <Select
            label="筛选上游"
            value={selected}
            disabled={!data}
            options={[
              { value: '', label: '全部上游' },
              ...(missing ? [{ value: selected, label: '上游不存在', disabled: true }] : []),
              ...(data ? sourceOptions(data) : []),
            ]}
            onChange={(v) => {
              setPage(1)
              setParams(v ? { upstream: v } : {})
            }}
          />
          <CatalogSearch
            label="搜索模型 ID 或上游"
            value={text}
            change={(v) => {
              setText(v)
              setPage(1)
            }}
          />
        </div>
        <AdminState {...query} />
        {data &&
          (missing ? (
            <div role="alert" className="warning">
              该上游不存在或已被删除，请选择其他上游。
            </div>
          ) : rows.length ? (
            <>
              <AdminTable
                layout="record"
                label="模型列表"
                rows={rows.slice((current - 1) * pageSize, current * pageSize)}
                rowKey={(row) => row.source.id + ':' + row.name}
                columns={[
                  [
                    '对外模型 ID',
                    (row) => (
                      <div className="catalog-model">
                        <code>{row.name}</code>
                        <small>
                          {row.name !== row.target
                            ? '模型别名'
                            : row.rule
                              ? '原名规则'
                              : '本人目录'}
                        </small>
                      </div>
                    ),
                  ],
                  ['上游服务', (row) => row.source.name],
                  [
                    '上游模型 ID',
                    (row) => (
                      <div className="catalog-model">
                        <code>{row.target}</code>
                        {!row.observed && <small>我的账号未列出此模型</small>}
                      </div>
                    ),
                  ],
                  [
                    '配置状态',
                    (row) => (
                      <span className={'badge' + (row.enabled ? ' green' : '')}>
                        {row.reason || '已启用'}
                      </span>
                    ),
                  ],
                  [
                    '操作',
                    (row) => (
                      <div className="row wrap catalog-actions">
                        {row.rule && row.target !== row.name && (
                          <button
                            type="button"
                            className="btn small"
                            onClick={() => setEditor(row.rule)}
                          >
                            编辑
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn small"
                          onClick={() => setPending(changeFor(row))}
                        >
                          {row.rule?.enabled === false ? '启用' : '停用'}
                        </button>
                        {row.rule && (
                          <button
                            type="button"
                            className="icon-button"
                            aria-label={'删除模型配置 ' + row.name}
                            title="删除模型配置"
                            onClick={() => setPending(changeFor(row, true))}
                          >
                            <Trash2 size={15} />
                          </button>
                        )}
                      </div>
                    ),
                  ],
                ]}
              />
              <AdminPager
                page={current}
                total={rows.length}
                pageSize={pageSize}
                onChange={setPage}
              />
            </>
          ) : (
            <Empty
              icon={Boxes}
              title={filter !== '全部' || text ? '没有匹配的模型' : '暂无模型配置'}
            >
              {filter !== '全部' || text
                ? '请调整搜索或筛选条件。'
                : '可手动填写上游模型 ID，也可以先在「我的号池」接入账号，再从目录选择。'}
            </Empty>
          ))}
        <small>
          列表包含全站配置和本人已读取的模型目录。其他用户的账号目录不会显示。停用原名会一并停用它的别名。
        </small>
      </section>
      {editor && data && (
        <ModelEditor
          data={data}
          initial={selected}
          existing={editor === 'new' ? undefined : editor}
          close={() => setEditor(undefined)}
          saved={saved}
        />
      )}
      {pending && (
        <CatalogConfirm change={pending} close={() => setPending(undefined)} saved={saved} />
      )}
    </>
  )
}
