import { useState } from 'react'
import { Check } from 'lucide-react'
import { message, submit } from '../lib/api'
import {
  apiProtocols,
  chatCompatibility,
  limitsSummary,
  readPermissions,
  splitModels,
  type PermissionDraft,
} from '../lib/key-permissions'
import { keyModels, type ApiKey, type KeyScope } from '../lib/workspace'
import { useWorkspace } from './Workspace'
import { Modal } from './ui'

function toggle(values: string[], value: string) {
  return values.includes(value) ? values.filter((v) => v !== value) : [...values, value]
}

export function PermissionFields({
  draft,
  change,
  scope,
  original,
  disabled,
  issue,
}: {
  draft: PermissionDraft
  change: (draft: PermissionDraft) => void
  scope: KeyScope
  original?: ApiKey
  disabled: boolean
  issue: string
}) {
  const { workspace } = useWorkspace()
  const channels = workspace.channels.filter((c) => c.scope === scope)
  const { channelIds, modelText, concurrency } = draft
  const models = splitModels(modelText)
  const options = keyModels(channels, { scope, channelIds, models: [] })
  const protocols = apiProtocols(channels, { scope, channelIds, models })
  const selectChannel = (id: string) => change({ ...draft, channelIds: toggle(channelIds, id) })
  return (
    <div className="stack-sm key-permissions">
      <div className="field">
        允许的渠道（可多选）
        <div className="row wrap key-options" role="group" aria-label="允许的渠道">
          {channels.map((c) => {
            const selected = channelIds.includes(c.id)
            return (
              <button
                type="button"
                key={c.id}
                className="chip"
                aria-pressed={selected}
                onClick={() => selectChannel(c.id)}
                disabled={
                  disabled || (!c.enabled && !selected && !original?.channelIds.includes(c.id))
                }
              >
                {selected && <Check size={14} aria-hidden="true" />}
                {c.name}
                {!c.enabled && ' · 已停用'}
              </button>
            )
          })}
          {channelIds
            .filter((id) => !channels.some((c) => c.id === id))
            .map((id) => (
              <button
                key={id}
                type="button"
                className="chip"
                disabled={disabled}
                onClick={() => selectChannel(id)}
              >
                移除失效渠道
              </button>
            ))}
        </div>
      </div>
      {protocols.includes('chat_completions') && (
        <p className="warning" role="status">
          {chatCompatibility}
        </p>
      )}
      <details className="key-limits" open={!!original}>
        <summary>
          模型与并发 · {limitsSummary({ models, maxConcurrency: Number(concurrency) })}
        </summary>
        <div className="stack">
          <div className="stack-sm">
            <label className="field">
              模型白名单
              <textarea
                value={modelText}
                disabled={disabled}
                rows={2}
                placeholder="多个模型 ID 使用逗号或换行分隔"
                onChange={(e) => change({ ...draft, modelText: e.target.value })}
              />
              <small>留空允许所选渠道的全部可用模型。填写后仅允许清单中的模型。</small>
            </label>
            {options.length > 0 && (
              <div className="row wrap key-options" role="group" aria-label="可用模型">
                {options.map((model) => (
                  <button
                    key={model}
                    type="button"
                    className="chip"
                    disabled={disabled}
                    aria-pressed={models.includes(model)}
                    onClick={() =>
                      change({ ...draft, modelText: toggle(models, model).join(', ') })
                    }
                  >
                    {models.includes(model) && <Check size={14} aria-hidden="true" />}
                    {model}
                  </button>
                ))}
              </div>
            )}
            {models.length > 0 && !issue && !options.some((id) => models.includes(id)) && (
              <small role="status">所选渠道暂时没有匹配的可用模型，保存后无法立即调用。</small>
            )}
          </div>
          <label className="field">
            最大并发数
            <input
              type="number"
              min="0"
              max="1000"
              step="1"
              required
              disabled={disabled}
              value={concurrency}
              onChange={(e) => change({ ...draft, concurrency: e.target.value })}
            />
            <small>0 表示此密钥不额外限制并发，仍受渠道上限约束。</small>
          </label>
        </div>
      </details>
      {issue && (
        <p className="warning" role="alert">
          {issue}
        </p>
      )}
    </div>
  )
}

export function EditKey({ apiKey, close }: { apiKey: ApiKey; close: () => void }) {
  const { workspace, notify, refresh } = useWorkspace()
  const [draft, setDraft] = useState<PermissionDraft>({
    channelIds: apiKey.channelIds,
    modelText: apiKey.models.join(', '),
    concurrency: String(apiKey.maxConcurrency),
  })
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { permissions, issue } = readPermissions(draft, workspace.channels, apiKey.scope, apiKey)
  async function save() {
    if (!confirmed || issue || busy) return
    setBusy(true)
    setError('')
    try {
      await submit('keys/permissions', { id: apiKey.id, ...permissions, confirm: true })
      await refresh(true)
      close()
      notify('密钥权限已更新')
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title="编辑密钥权限"
      description={
        apiKey.name + ' · ' + (apiKey.scope === 'chatgpt' ? 'ChatGPT 套餐' : 'API Key 账号')
      }
      onClose={() => {
        if (!busy) close()
      }}
    >
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <PermissionFields
          draft={draft}
          scope={apiKey.scope}
          original={apiKey}
          disabled={busy}
          issue={issue}
          change={(next) => {
            setDraft(next)
            setConfirmed(false)
            setError('')
          }}
        />
        <label className="consent">
          <input
            type="checkbox"
            checked={confirmed}
            disabled={busy}
            onChange={(e) => setConfirmed(e.target.checked)}
          />
          我确认更新权限并中断此密钥正在进行的网关请求。
          {apiKey.scope === 'api' && '后续定时测试会重新核对权限。'}
        </label>
        {error && (
          <p className="warning" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" className="btn" disabled={busy} onClick={close}>
            取消
          </button>
          <button className="btn primary" disabled={busy || !!issue || !confirmed}>
            保存权限
          </button>
        </div>
      </form>
    </Modal>
  )
}
