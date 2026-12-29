import { useState } from 'react'
import { Search } from 'lucide-react'
import { ApiError, message, post } from '../lib/api'
import { catalogSaved } from '../lib/workspace'
import { Modal } from './ui'
import { useWorkspace } from './Workspace'
import '../styles/admin-catalog.css'

type Mutation = {
  path: 'save-upstream' | 'delete-upstream' | 'save-model' | 'delete-model'
  body: object
  success: string
}
export type CatalogChange = Mutation & {
  title: string
  description: string
  label: string
  danger?: boolean
}

export function useCatalogSave(saved: () => void) {
  const { refresh, notify } = useWorkspace()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function run({ path, body, success }: Mutation) {
    if (busy) return
    setError('')
    setBusy(true)
    try {
      await post('admin/' + path, body, catalogSaved)
      notify(success)
      saved()
      await refresh(true)
    } catch (e) {
      setError(message(e))
      if (e instanceof ApiError && [401, 403].includes(e.status)) void refresh()
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, setError, run }
}

export function CatalogConfirm({
  change,
  close,
  saved,
}: {
  change: CatalogChange
  close: () => void
  saved: () => void
}) {
  const { error, busy, run } = useCatalogSave(saved)
  return (
    <Modal
      className="catalog-dialog"
      title={change.title}
      description={change.description}
      onClose={() => !busy && close()}
    >
      {error && (
        <div role="alert" className="warning">
          {error}
        </div>
      )}
      <div className="dialog-actions">
        <button type="button" className="btn" data-focus disabled={busy} onClick={close}>
          取消
        </button>
        <button
          type="button"
          className={'btn ' + (change.danger ? 'danger' : 'primary')}
          disabled={busy}
          onClick={() => void run(change)}
        >
          {busy ? '保存中…' : change.label}
        </button>
      </div>
    </Modal>
  )
}

export function CatalogSearch({
  label,
  value,
  change,
}: {
  label: string
  value: string
  change: (value: string) => void
}) {
  return (
    <label className="catalog-search">
      <Search size={16} aria-hidden="true" />
      <input
        type="search"
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(e) => change(e.target.value)}
      />
    </label>
  )
}
