import { useState } from 'react'
import { Link } from 'react-router'
import { ArrowRight, Network } from 'lucide-react'
import { message, submit } from '../lib/api'
import type { PlanProfile } from '../lib/chatgpt'
import { describeOutlet, policyNames } from '../lib/outlet'
import { routePolicies, type Account, type Line, type RoutePolicy } from '../lib/workspace'
import { useWorkspace } from './Workspace'
import { Modal, Select } from './ui'

const explanations: Record<RoutePolicy, string> = {
  primary: '只使用主线路。主线路不可用时停止调用。',
  auto: '主线路不可用时，新请求改走备用线路。主线路恢复后自动切回。',
  backup: '手动切到备用线路。即使主线路恢复，也会继续使用备用线路。',
}

function lineName(line: Line) {
  return line.name + ' · ' + line.exitIp + (line.healthy ? '' : '（不可用）')
}

type Props = {
  account: Account | PlanProfile
  close: () => void
  reauthorize: (profile: PlanProfile) => void
}

export function AccountRoute({ account, close, reauthorize }: Props) {
  const {
    workspace: { lines },
    refresh,
    notify,
  } = useWorkspace()
  const profile = 'label' in account ? account : undefined
  const [lineId, setLineId] = useState(account.lineId ?? '')
  const [backupId, setBackupId] = useState(account.backupLineId ?? '')
  const [policy, setPolicy] = useState<RoutePolicy>(account.policy ?? 'primary')
  const [consent, setConsent] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (!account.lineId) return null
  const current = describeOutlet(account, lines)
  const primary = lines.find((l) => l.id === lineId)
  const backup = lines.find((l) => l.id === backupId)
  const next = describeOutlet(
    {
      lineId,
      exitIp: profile?.exitIp,
      backupLineId: backupId || undefined,
      backupExitIp: backup?.exitIp,
      policy,
    },
    lines,
  )
  const removing = !!account.backupLineId && !backupId
  const changed =
    account.lineId !== lineId ||
    account.backupLineId !== (backupId || undefined) ||
    (account.policy ?? 'primary') !== policy ||
    account.backupExitIp !== backup?.exitIp
  const valid =
    changed &&
    !!primary &&
    (primary.healthy || lineId === account.lineId) &&
    (backupId ? !!backup?.healthy && backupId !== lineId : policy === 'primary')
  const signature = JSON.stringify([
    lineId,
    primary?.exitIp,
    primary?.healthy,
    backupId,
    backup?.exitIp,
    backup?.healthy,
    policy,
  ])
  const checked = consent === signature
  function chooseBackup(id: string) {
    setBackupId(id)
    if (!id) setPolicy('primary')
  }
  async function save() {
    if (!valid || !checked || busy) return
    setBusy(true)
    setError('')
    try {
      await submit(profile ? 'chatgpt/route' : 'accounts/route', {
        id: account.id,
        lineId,
        backupLineId: backupId || null,
        backupExitIp: backup?.exitIp ?? null,
        policy,
        confirm: true,
      })
      await refresh(true)
      close()
      notify('线路设置已保存')
    } catch (e) {
      setError(message(e))
      setConsent('')
      await refresh()
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title="线路管理"
      description={
        'label' in account ? account.label + ' · ' + account.email : 'API Key · ' + account.name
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
        <div className="note">
          <Network />
          <div className="stack-sm">
            <p>
              <strong>当前出口</strong> · {current.active}
            </p>
            <p className="muted">{current.summary}</p>
          </div>
        </div>
        {(current.issue || current.notice) && (
          <p className="warning" role="status">
            {current.issue || current.notice}
          </p>
        )}
        <div className="stack-sm">
          <div className="grid-2">
            <div className="field">
              主线路
              <Select
                label="主线路"
                aria-label="主线路"
                value={lineId}
                disabled={busy || !!profile}
                data-focus={!profile || undefined}
                onChange={(v) => {
                  setLineId(v)
                  if (v === backupId) chooseBackup('')
                  setConsent('')
                  setError('')
                }}
                options={lines.map((l) => ({
                  value: l.id,
                  label: lineName(l),
                  disabled: !l.healthy,
                }))}
              />
            </div>
            <div className="field">
              备用线路
              <Select
                label="备用线路"
                aria-label="备用线路"
                value={backupId}
                data-focus={!!profile || undefined}
                disabled={busy}
                onChange={(v) => {
                  chooseBackup(v)
                  setConsent('')
                  setError('')
                }}
                options={[
                  { value: '', label: '不使用备用线路' },
                  ...lines
                    .filter((l) => l.id !== lineId)
                    .map((l) => ({
                      value: l.id,
                      label: lineName(l),
                      disabled: !l.healthy,
                    })),
                ]}
              />
            </div>
          </div>
          {profile && (
            <small>
              更换 ChatGPT 主线路需要{' '}
              <button
                type="button"
                className="text-link"
                disabled={busy}
                onClick={() => reauthorize(profile)}
              >
                重新授权 <ArrowRight />
              </button>
            </small>
          )}
          {!lines.some((l) => l.id !== lineId && l.healthy) && (
            <small>
              暂无其他可用线路，前往{' '}
              <Link className="text-link" to="/proxy">
                我的 ISP
              </Link>{' '}
              添加或重新检测。
            </small>
          )}
        </div>
        <div className="field">
          切换策略
          <Select
            label="切换策略"
            aria-label="切换策略"
            disabled={busy || !backupId}
            value={policy}
            onChange={(v) => {
              const next = routePolicies.find((item) => item === v)
              if (next) setPolicy(next)
              setConsent('')
              setError('')
            }}
            options={routePolicies.map((s) => ({ value: s, label: policyNames[s] }))}
          />
          <small>{explanations[policy]}已发出的请求不会重放。</small>
        </div>
        {changed && (
          <div className="stack-sm" role="status">
            <p className={next.issue ? 'warning' : 'muted'}>保存后预计出口 · {next.active}</p>
            {removing && <p className="warning">将移除该账号的备用线路，保留原 ISP 配置。</p>}
            {backup &&
              (backup.healthy ? (
                <p className="muted">保存时将复检备用线路，并锁定出口 IP {backup.exitIp}。</p>
              ) : (
                <p className="warning">请先恢复备用线路，或选择「不使用备用线路」再保存。</p>
              ))}
            {account.lineId !== lineId && <p className="muted">保存时将复检新的主线路。</p>}
          </div>
        )}
        <label className="consent">
          <input
            type="checkbox"
            checked={checked}
            disabled={busy || !valid}
            onChange={(e) => setConsent(e.target.checked ? signature : '')}
          />
          我已核对出口和切换策略，确认应用于此账号的新请求。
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
          <button type="submit" className="btn primary" disabled={busy || !valid || !checked}>
            {busy ? '正在保存…' : '保存线路'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
