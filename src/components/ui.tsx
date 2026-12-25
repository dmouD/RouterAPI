import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowRight, Check, Copy, RefreshCw, X, type LucideIcon } from 'lucide-react'
import { Link } from 'react-router'
import { useWorkspace } from './Workspace'
import mark from '../mark.svg'

export function Wordmark() {
  return (
    <>
      <img src={mark} width="34" height="34" alt="" />
      <b>
        Router<span>API</span>
      </b>
    </>
  )
}

export function PageTitle({
  icon: Icon,
  eyebrow,
  title,
  description,
  children,
}: {
  icon: LucideIcon
  eyebrow: string
  title: ReactNode
  description: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="page-title">
      <div className="page-heading">
        <div className="row">
          <Icon className="title-icon" />
          <h1>{title}</h1>
          <span className="eyebrow">{eyebrow}</span>
        </div>
        <p>{description}</p>
      </div>
      {children && <div className="title-actions">{children}</div>}
    </div>
  )
}

export function CopyButton({
  value,
  children,
  label,
  className = '',
  disabled = false,
}: {
  value: string
  children: ReactNode
  label?: string
  className?: string
  disabled?: boolean
}) {
  const { notify } = useWorkspace()
  const [copied, setCopied] = useState<'done' | 'failed'>()
  useEffect(() => {
    setCopied(undefined)
  }, [value])
  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(undefined), 1800)
    return () => clearTimeout(t)
  }, [copied])
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setCopied('done')
      notify('已复制到剪贴板')
    } catch {
      setCopied('failed')
      notify('复制失败，请允许剪贴板访问或手动选择文本。', true)
    }
  }
  return (
    <button
      type="button"
      className={'btn ' + className}
      aria-label={label}
      disabled={disabled}
      onClick={copy}
    >
      {copied === 'failed' ? (
        '复制失败'
      ) : copied ? (
        <>
          <Check />
          已复制
        </>
      ) : (
        <>
          <Copy />
          {children}
        </>
      )}
    </button>
  )
}

export function Refresh({
  children,
  message = '已刷新工作空间数据',
}: {
  children?: ReactNode
  message?: string
}) {
  const [busy, setBusy] = useState(false)
  const { notify, refresh } = useWorkspace()
  return (
    <button
      type="button"
      aria-label={children ? undefined : '刷新'}
      className={children ? 'btn' : 'icon-button'}
      disabled={busy}
      onClick={async () => {
        setBusy(true)
        if (await refresh()) notify(message)
        setBusy(false)
      }}
    >
      <RefreshCw className={busy ? 'spin' : ''} />
      {children && (busy ? '读取中…' : children)}
    </button>
  )
}

export function Modal({
  title,
  description,
  children,
  onClose,
  className = '',
}: {
  title: string
  description?: string
  children: ReactNode
  onClose: () => void
  className?: string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  useLayoutEffect(() => {
    const el = ref.current!
    const previous = document.activeElement
    el.showModal()
    el.querySelector<HTMLElement>('[data-focus]')?.focus()
    return () => {
      el.close()
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus({ preventScroll: true })
    }
  }, [])
  return (
    <dialog
      ref={ref}
      className={'modal ' + className}
      aria-labelledby={id}
      aria-describedby={description ? id + '-description' : undefined}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="modal-inner">
        <div className="row between modal-title">
          <h2 id={id}>{title}</h2>
          <button type="button" className="icon-button" aria-label="关闭" onClick={onClose}>
            <X />
          </button>
        </div>
        {description && (
          <p id={id + '-description'} className="muted">
            {description}
          </p>
        )}
        {children}
      </div>
    </dialog>
  )
}

export interface Confirmation {
  title: string
  description: string
  confirm: string
  action: () => void
}
export function Confirm({ value, close }: { value: Confirmation | null; close: () => void }) {
  if (!value) return null
  return (
    <Modal title={value.title} description={value.description} onClose={close}>
      <div className="dialog-actions">
        <button className="btn" onClick={close} data-focus>
          取消
        </button>
        <button
          className="btn danger"
          onClick={() => {
            value.action()
            close()
          }}
        >
          {value.confirm}
        </button>
      </div>
    </Modal>
  )
}

export function Skeleton({ layout = 'rows' }: { layout?: 'rows' | 'summary' }) {
  return (
    <div className={layout === 'summary' ? 'grid-4' : 'skeleton-rows'} aria-hidden="true">
      {Array.from({ length: layout === 'summary' ? 4 : 3 }, (_, i) => (
        <div className="skeleton-item" key={i}>
          <i />
          <span />
        </div>
      ))}
    </div>
  )
}

export function LoadingBlock({
  label,
  layout = 'rows',
}: {
  label: string
  layout?: 'rows' | 'summary'
}) {
  return (
    <div className="content-loading" role="status">
      <span className="loading-label">{label}</span>
      <Skeleton layout={layout} />
    </div>
  )
}

export function LoadError({ issue, retry }: { issue: string; retry: () => void }) {
  return (
    <div className="warning row between wrap load-error" role="alert">
      <span>{issue}</span>
      <button type="button" className="text-link" onClick={retry}>
        <RefreshCw /> 重新读取
      </button>
    </div>
  )
}

export function Empty({
  icon: Icon,
  title,
  children,
  action,
}: {
  icon: LucideIcon
  title: string
  children?: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="empty">
      <div className="symbol large">
        <Icon />
      </div>
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  )
}

export function TextLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link className="text-link" to={to}>
      {children}
      <ArrowRight />
    </Link>
  )
}

export function Choices<T extends string>({
  items,
  value,
  change,
  label,
}: {
  items: readonly T[]
  value: T
  change: (value: T) => void
  label: string
}) {
  return (
    <div className="choices" role="group" aria-label={label}>
      {items.map((item) => (
        <button key={item} type="button" aria-pressed={item === value} onClick={() => change(item)}>
          {item}
        </button>
      ))}
    </div>
  )
}
