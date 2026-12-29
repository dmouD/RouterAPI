import { useState } from 'react'
import { PencilLine } from 'lucide-react'
import { message, post } from '../lib/api'
import { adminNoteSchema, type AdminUser } from '../lib/workspace'
import { adminTime } from './AdminUI'
import { Modal } from './ui'
import { useWorkspace } from './Workspace'

export function AdminNote({ user }: { user: AdminUser }) {
  const { notify } = useWorkspace()
  const [note, setNote] = useState(user.note ?? null)
  const [mode, setMode] = useState<'edit' | 'remove'>()
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const remove = mode === 'remove'

  function close() {
    setMode(undefined)
    setDraft('')
    setError('')
  }
  async function save() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const change = remove ? { remove: true } : { content: draft.trim() }
      const result = await post(
        'admin/note',
        { userId: user.id, previous: note?.updated ?? null, ...change },
        adminNoteSchema,
      )
      setNote(result.note)
      close()
      notify(remove ? '已清除备注' : '已保存备注')
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="panel padded stack-sm">
      <div className="between">
        <h2>我的管理备注</h2>
        <div className="row">
          {note && (
            <button type="button" className="btn small bare" onClick={() => setMode('remove')}>
              清除备注
            </button>
          )}
          <button
            className="btn small"
            type="button"
            onClick={() => {
              setDraft(note?.content ?? '')
              setMode('edit')
            }}
          >
            <PencilLine size={14} /> {note ? '编辑备注' : '添加备注'}
          </button>
        </div>
      </div>
      {note && <p className="admin-note-text">{note.content}</p>}
      <small>只有你可以查看这条备注。{note && '最近更新于 ' + adminTime(note.updated)}</small>
      {mode && (
        <Modal
          title={remove ? '确认清除备注？' : '管理备注'}
          description={
            remove
              ? '清除后无法恢复这条备注。该用户的账号和资源不受影响。'
              : '请勿填写密码、密钥或其他敏感信息。'
          }
          onClose={() => {
            if (!busy) close()
          }}
        >
          <form
            className="stack"
            onSubmit={(event) => {
              event.preventDefault()
              void save()
            }}
          >
            {!remove && (
              <label className="field">
                备注内容
                <textarea
                  autoComplete="off"
                  data-focus
                  rows={4}
                  maxLength={300}
                  aria-label="备注内容"
                  required
                  disabled={busy}
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                />
                <small>{draft.length} / 300</small>
              </label>
            )}
            {error && (
              <p className="warning" role="alert">
                {error}
              </p>
            )}
            <div className="dialog-actions">
              <button
                type="button"
                className="btn"
                data-focus={remove || undefined}
                disabled={busy}
                onClick={close}
              >
                取消
              </button>
              <button
                type="submit"
                className={remove ? 'btn danger' : 'btn primary'}
                disabled={busy || (!remove && !draft.trim())}
              >
                {busy ? '提交中…' : remove ? '确认清除' : '保存备注'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  )
}
