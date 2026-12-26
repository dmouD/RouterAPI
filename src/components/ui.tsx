import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react'
import { ArrowRight, Check, Copy, RefreshCw, X, type LucideIcon } from 'lucide-react'
import { Link } from 'react-router'
import { useWorkspace } from './Workspace'
import markSvg from '../mark.svg?raw'
import { animateBrandIcon } from '../lib/brand-motion'
import routerSvg from '../router.svg?raw'
import { colorizeLogo, colorizeRouter } from '../lib/art'

export { Select, type SelectOption } from './Select'

export function Wordmark() {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '')
  const html = useMemo(() => colorizeLogo(markSvg, 'logo' + id), [id])
  const markRef = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const el = markRef.current
    const host = el?.closest('a') ?? el
    if (!el || !host) return
    const onEnter = () => animateBrandIcon('hover', el)
    const onClick = () => animateBrandIcon('click', el)
    host.addEventListener('pointerenter', onEnter)
    host.addEventListener('click', onClick)
    return () => {
      host.removeEventListener('pointerenter', onEnter)
      host.removeEventListener('click', onClick)
    }
  }, [])
  return (
    <>
      <span
        ref={markRef}
        className="brand-mark"
        aria-hidden="true"
        dangerouslySetInnerHTML={{ __html: html }}
      />
      <b>RouterAPI</b>
    </>
  )
}

export function RouterArt() {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '')
  const html = useMemo(() => colorizeRouter(routerSvg, 'art' + id), [id])
  return (
    <span className="router-art" aria-hidden="true" dangerouslySetInnerHTML={{ __html: html }} />
  )
}

export function PageTitle({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <div className="page-title between heading">
      <h1>{title}</h1>
      {children && <div className="title-actions row wrap">{children}</div>}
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
  label = '刷新',
}: {
  children?: ReactNode
  message?: string
  label?: string
}) {
  const [busy, setBusy] = useState(false)
  const { notify, refresh } = useWorkspace()
  return (
    <button
      type="button"
      aria-label={children ? undefined : label}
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
  size = 'default',
}: {
  title: string
  description?: string
  children: ReactNode
  onClose: () => void
  className?: string
  size?: 'default' | 'wide' | 'drawer'
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  useLayoutEffect(() => {
    const el = ref.current!
    const previous = document.activeElement
    el.showModal()
    const autofocus = el.querySelector<HTMLElement>('[data-focus]')
    if (autofocus) autofocus.focus()
    return () => {
      el.close()
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus({ preventScroll: true })
    }
  }, [])
  const classes = [
    'modal',
    size === 'drawer' ? 'drawer' : '',
    size === 'wide' ? 'wide' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ')
  return (
    <dialog
      ref={ref}
      className={classes}
      aria-labelledby={id}
      aria-describedby={description ? id + '-description' : undefined}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          const r = e.currentTarget.getBoundingClientRect()
          if (
            e.clientX < r.left ||
            e.clientX > r.right ||
            e.clientY < r.top ||
            e.clientY > r.bottom
          )
            onClose()
        }
      }}
    >
      <div className="modal-inner">
        <div className="row between modal-title dtop">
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
      <Icon className="empty-icon" size={26} aria-hidden="true" />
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
      <ArrowRight size={14} aria-hidden="true" />
    </Link>
  )
}

export function Choices<T extends string>({
  items,
  value,
  change,
  label,
  variant = 'seg',
}: {
  items: readonly T[]
  value: T
  change: (value: T) => void
  label: string
  variant?: 'seg' | 'under' | 'settings'
}) {
  const box = useRef<HTMLDivElement>(null)
  const indicator = useRef<HTMLElement>(null)
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  const first = useRef(true)

  useLayoutEffect(() => {
    const el = box.current
    const bar = indicator.current
    if (!el || !bar) return
    const align = () => {
      const idx = Math.max(
        0,
        items.findIndex((item) => item === value),
      )
      const active = buttons.current[idx]
      if (!active) {
        bar.hidden = true
        return
      }
      bar.hidden = false
      const prev = bar.style.transform
      if (first.current || !prev) bar.style.transition = 'none'
      const x = active.offsetLeft
      const y = active.offsetTop
      bar.style.transform =
        variant === 'settings' ? `translate3d(${x}px, ${y}px, 0)` : `translate3d(${x}px, 0, 0)`
      bar.style.width = active.offsetWidth + 'px'
      if (variant === 'settings') bar.style.height = active.offsetHeight + 'px'
      if (first.current || !prev) {
        bar.getBoundingClientRect()
        bar.style.transition = ''
        first.current = false
      }
      if (variant !== 'settings' && el.scrollWidth > el.clientWidth) {
        el.scrollTo({
          left: Math.max(0, x - (el.clientWidth - active.offsetWidth) / 2),
          behavior: 'instant',
        })
      }
    }
    align()
    const ro = new ResizeObserver(align)
    ro.observe(el)
    buttons.current.forEach((btn) => btn && ro.observe(btn))
    return () => ro.disconnect()
  }, [items, value, variant])

  function onKeyDown(e: ReactKeyboardEvent) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
    e.preventDefault()
    const current = buttons.current.indexOf(e.target as HTMLButtonElement)
    const n = items.length
    const next =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? n - 1
          : (current + (e.key === 'ArrowRight' ? 1 : -1) + n) % n
    buttons.current[next]?.focus()
    buttons.current[next]?.click()
  }

  const cls =
    variant === 'under'
      ? 'railTabs under'
      : variant === 'settings'
        ? 'railTabs settings-tabs'
        : 'railTabs seg'
  return (
    <div ref={box} className={cls} role="group" aria-label={label} onKeyDown={onKeyDown}>
      <i ref={indicator} className="indicator" aria-hidden="true" />
      {items.map((item, i) => (
        <button
          key={item}
          type="button"
          ref={(el) => {
            buttons.current[i] = el
          }}
          aria-pressed={item === value}
          onClick={() => change(item)}
        >
          {item}
        </button>
      ))}
    </div>
  )
}
