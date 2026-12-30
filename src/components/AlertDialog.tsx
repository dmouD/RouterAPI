import { useState, type FormEvent } from 'react'
import { ApiError, message, post } from '../lib/api'
import {
  alertCondition,
  sameAlertSettings,
  alertFields,
  alertLabels,
  alertMuteMinutes,
  alertResultSchema,
  alertRuleSchema,
  defaultAlertRule,
  type AlertItem,
  type AlertRule,
} from '../lib/workspace'
import { Modal, Select } from './ui'
import { useWorkspace } from './Workspace'

export type AlertDialogValue =
  | { action: 'rule'; rule: AlertRule }
  | { action: 'email'; enabled: boolean }
  | { action: 'ack' | 'mute' | 'unmute'; alert: AlertItem }

function describe(value: AlertDialogValue) {
  switch (value.action) {
    case 'rule':
      return {
        title: '编辑规则 · ' + alertLabels[value.rule.kind],
        description: '本实例的所有管理员共用此规则。保存后从下一次采样开始按新条件判断。',
        label: '保存规则',
      }
    case 'email':
      return value.enabled
        ? {
            title: '订阅告警邮件',
            description:
              '仅向你的账号邮箱发送新告警及对应的恢复通知。已存在的告警不会补发。邮件不包含用户身份、请求正文、上游地址或原始错误。',
            label: '确认订阅',
          }
        : {
            title: '取消告警邮件',
            description:
              '将停止发送告警和恢复邮件，并清除你的待发邮件与投递记录。站内告警仍然可见。',
            label: '确认取消订阅',
          }
    case 'ack':
      return {
        title: '确认告警',
        description:
          '标记为已确认，其他管理员也能看到处理状态。尚未发出的首次邮件会取消，规则继续检测。',
        label: '确认告警',
      }
    case 'mute':
      return {
        title: '暂时静默',
        description:
          '此告警将在所有管理员的待处理列表中暂时隐藏，并暂停相关邮件。届时仍未恢复的告警将回到原状态。',
        label: '确认静默',
      }
    case 'unmute':
      return {
        title: '解除静默',
        description: '此告警将立即回到静默前的处理状态，尚未发送的通知将恢复正常排队。',
        label: '确认解除',
      }
  }
}

export function AlertDialog({
  value,
  close,
  saved,
}: {
  value: AlertDialogValue
  close: () => void
  saved: () => void
}) {
  const { refresh, notify } = useWorkspace()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [minutes, setMinutes] = useState('60')
  const [draft, edit] = useState(value.action === 'rule' ? value.rule : null)
  const { title, description, label } = describe(value)
  const disabled = draft && value.action === 'rule' && value.rule.enabled && !draft.enabled
  const unchanged = draft && value.action === 'rule' && sameAlertSettings(draft, value.rule)
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy || unchanged) return
    setError('')
    setBusy(true)
    try {
      if (value.action === 'rule') {
        const parsed = alertRuleSchema.safeParse(draft)
        if (!parsed.success) return setError('请检查输入值是否在允许范围内。')
        await post('admin/alert-rule', { rule: parsed.data, confirm: true }, alertResultSchema)
        notify('已保存告警规则')
      } else if (value.action === 'email') {
        await post(
          'admin/alert-email',
          { enabled: value.enabled, confirm: true },
          alertResultSchema,
        )
        notify(value.enabled ? '已订阅告警邮件' : '已取消告警邮件')
      } else {
        const { id, version } = value.alert
        await post(
          'admin/alert-action',
          {
            id,
            version,
            action: value.action,
            confirm: true,
            ...(value.action === 'mute' ? { minutes: Number(minutes) } : {}),
          },
          alertResultSchema,
        )
        notify('已更新告警状态')
      }
      window.dispatchEvent(new Event('routerapi-alert-update'))
      saved()
    } catch (e) {
      setError(message(e))
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) void refresh()
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title={title}
      description={description}
      className="alert-dialog"
      onClose={() => !busy && close()}
    >
      <form onSubmit={submit} className="stack">
        {draft && (
          <>
            <div className="between">
              <label className="row">
                <input
                  type="checkbox"
                  data-focus
                  checked={draft.enabled}
                  onChange={(e) => edit({ ...draft, enabled: e.target.checked })}
                />
                启用规则
              </label>
              <button
                type="button"
                className="btn small"
                onClick={() =>
                  edit({
                    ...defaultAlertRule(draft.kind),
                    version: draft.version,
                    enabled: draft.enabled,
                  })
                }
              >
                填入默认值
              </button>
            </div>
            <div className="alert-fields">
              {alertFields(draft.kind).map(({ label, key, min, max }) => (
                <label key={key} className="field">
                  <span>{label}</span>
                  <input
                    type="number"
                    inputMode="numeric"
                    step={1}
                    required
                    min={min}
                    max={max}
                    value={Number.isFinite(draft[key]) ? draft[key] : ''}
                    onChange={(e) => edit({ ...draft, [key]: e.target.valueAsNumber })}
                  />
                  <small>
                    {min.toLocaleString()} – {max.toLocaleString()}
                  </small>
                </label>
              ))}
            </div>
            {disabled ? (
              <p className="warning">
                停用会立即结束本规则下所有未恢复的告警，取消待发通知，不发送恢复邮件。
              </p>
            ) : (
              <p className="muted">
                {alertRuleSchema.safeParse(draft).success
                  ? alertCondition(draft)
                  : '请填写范围内的整数。'}
              </p>
            )}
          </>
        )}
        {'alert' in value && (
          <strong>
            {alertLabels[value.alert.kind]} · {value.alert.subject} · {value.alert.id.slice(0, 8)}
          </strong>
        )}
        {value.action === 'mute' && (
          <div className="field">
            <span>静默时长</span>
            <Select
              label="静默时长"
              options={alertMuteMinutes.map((m) => ({
                value: String(m),
                label: m < 60 ? m + ' 分钟' : m / 60 + ' 小时',
              }))}
              value={minutes}
              onChange={setMinutes}
            />
          </div>
        )}
        {error && (
          <div role="alert" className="warning">
            {error}
          </div>
        )}
        <div className="dialog-actions">
          <button type="button" className="btn" disabled={busy} data-focus onClick={close}>
            取消
          </button>
          <button
            type="submit"
            disabled={busy || !!unchanged}
            className={'btn ' + (disabled ? 'danger' : 'primary')}
          >
            {busy ? '保存中…' : disabled ? '确认停用' : label}
          </button>
        </div>
      </form>
    </Modal>
  )
}
