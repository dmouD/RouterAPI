import { useRef, useState } from 'react'
import { message, post, secretValue } from '../lib/api'
import { useWorkspace } from './Workspace'
import { CopyButton, Modal } from './ui'

export function IssueCdk({ onIssued }: { onIssued?: () => void }) {
  const { notify } = useWorkspace()
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)

  async function issue() {
    if (busy) return
    setBusy(true)
    try {
      const { value } = await post('cdk', {}, secretValue)
      setCode(value)
      onIssued?.()
    } catch (error) {
      notify(message(error), true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={onIssued ? 'btn small primary' : 'btn small'}
        disabled={busy}
        onClick={issue}
      >
        {busy ? '正在生成…' : '生成一次性 CDK'}
      </button>
      {code && (
        <Modal
          title="一次性 CDK"
          description="每个激活码仅供一人注册，关闭后无法再次查看。请在关闭前妥善保存。"
          onClose={() => {
            setCode('')
            // 等待签发期间按钮被禁用，浏览器已经移走原焦点。
            requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }))
          }}
        >
          <div className="stack">
            <code className="secret-text">{code}</code>
            <CopyButton value={code} className="primary">
              复制激活码
            </CopyButton>
          </div>
        </Modal>
      )}
    </>
  )
}
