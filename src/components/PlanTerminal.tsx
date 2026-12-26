import { useState } from 'react'
import { SquareTerminal, Unplug } from 'lucide-react'
import { message, submit } from '../lib/api'
import { useWorkspace } from './Workspace'
import { CopyButton, Modal } from './ui'

export function PlanTerminal({
  id,
  until,
  reload,
}: {
  id: string
  until?: number | null
  reload: () => Promise<void>
}) {
  const [show, setShow] = useState(false)
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const { notify } = useWorkspace()
  function close() {
    if (!busy) {
      setShow(false)
      setCode('')
      setError('')
    }
  }
  async function act(unpair = false) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      if (unpair) await submit('chatgpt/unpair')
      else await submit('chatgpt/pair', { id, code })
      await reload()
      setCode('')
      setShow(false)
      notify(unpair ? '已断开本机终端' : '已允许本机终端使用当前套餐')
    } catch (e) {
      if (unpair) notify(message(e), true)
      else setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  const port = window.location.port || '80'
  const command = port === '5173' ? 'npm run chatgpt' : 'npm run chatgpt -- --port ' + port
  return (
    <>
      {until ? (
        <div className="row wrap plan-terminal-control">
          <small>已连接 · {new Date(until).toLocaleTimeString('zh-CN')} 到期</small>
          <button className="btn small" onClick={() => void act(true)} disabled={busy}>
            <Unplug />
            断开本机终端
          </button>
        </div>
      ) : (
        <button className="btn small" onClick={() => setShow(true)}>
          <SquareTerminal />
          本机终端
        </button>
      )}
      {show && (
        <Modal title="连接本机终端" onClose={close}>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              void act()
            }}
          >
            <p>在本机项目目录打开终端，运行以下命令。保持当前服务运行。</p>
            <div className="plan-terminal-command">
              <code>{command}</code>
              <CopyButton value={command} className="small">
                复制命令
              </CopyButton>
            </div>
            <label className="field">
              终端配对码
              <input
                data-focus
                autoComplete="off"
                inputMode="numeric"
                pattern="[0-9]{8}"
                required
                maxLength={8}
                placeholder="终端显示的 8 位数字"
                value={code}
                disabled={busy}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
              />
            </label>
            <p className="warning">
              仅输入你刚在这台电脑上生成的配对码。确认后，该终端在一小时内可使用所选 ChatGPT
              套餐额度。你可以随时断开。
            </p>
            {error && (
              <p role="alert" className="warning">
                {error}
              </p>
            )}
            <div className="dialog-actions">
              <button type="button" className="btn" onClick={close} disabled={busy}>
                取消
              </button>
              <button type="submit" className="btn primary" disabled={busy || code.length !== 8}>
                允许终端连接
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  )
}
