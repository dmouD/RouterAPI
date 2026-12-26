import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown } from 'lucide-react'

export interface SelectOption {
  value: string
  label: React.ReactNode
  text?: string
  disabled?: boolean
}

interface Props {
  options: readonly (string | SelectOption)[]
  value?: string
  defaultValue?: string
  onChange?: (value: string) => void
  name?: string
  id?: string
  label?: string
  'aria-label'?: string
  className?: string
  disabled?: boolean
  'data-focus'?: boolean | 'true' | undefined
}

export function Select({
  options,
  value,
  defaultValue,
  onChange,
  name,
  id,
  label,
  className = '',
  disabled = false,
  'aria-label': ariaLabel,
  ...rest
}: Props) {
  const normalized = options.map((opt) =>
    typeof opt === 'string'
      ? { value: opt, label: opt, text: opt, disabled: false }
      : {
          value: opt.value,
          label: opt.label,
          text: opt.text ?? (typeof opt.label === 'string' ? opt.label : opt.value),
          disabled: !!opt.disabled,
        },
  )
  const [inner, setInner] = useState(defaultValue ?? normalized[0]?.value ?? '')
  const current = value ?? inner
  const selected = normalized.find((opt) => opt.value === current)
  const listId = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const dropdown = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [host, setHost] = useState<HTMLElement | null>(null)
  const searchable = normalized.length > 6
  const visible = query.trim()
    ? normalized.filter((opt) => opt.text.toLowerCase().includes(query.trim().toLowerCase()))
    : normalized

  function close(restoreFocus: boolean) {
    setOpen(false)
    setQuery('')
    if (restoreFocus) trigger.current?.focus({ preventScroll: true })
  }

  function choose(next: string) {
    if (value === undefined) setInner(next)
    onChange?.(next)
    close(true)
  }

  function show() {
    if (disabled || !normalized.length) return
    setQuery('')
    setHost((trigger.current?.closest('dialog') as HTMLElement | null) ?? document.body)
    setOpen(true)
  }

  useLayoutEffect(() => {
    if (!open) return
    const el = dropdown.current
    const btn = trigger.current
    if (!el || !btn) return
    const place = () => {
      const r = btn.getBoundingClientRect()
      const width = Math.min(Math.max(190, r.width), window.innerWidth - 20)
      el.style.width = width + 'px'
      el.style.left = Math.max(10, Math.min(r.left, window.innerWidth - width - 10)) + 'px'
      const needed = Math.min(290, el.offsetHeight + 12)
      const above = window.innerHeight - r.bottom < needed && r.top > window.innerHeight - r.bottom
      if (above) {
        el.style.bottom = window.innerHeight - r.top + 5 + 'px'
        el.style.top = 'auto'
      } else {
        el.style.top = r.bottom + 5 + 'px'
        el.style.bottom = 'auto'
      }
      el.style.maxHeight = (above ? r.top - 14 : window.innerHeight - r.bottom - 14) + 'px'
    }
    place()
    const focusTarget =
      (searchable ? el.querySelector<HTMLInputElement>('input[type=search]') : null) ??
      el.querySelector<HTMLElement>('[role=option][aria-selected=true]:not([disabled])') ??
      el.querySelector<HTMLElement>('[role=option]:not([disabled])')
    focusTarget?.focus({ preventScroll: true })
    const list = el.querySelector<HTMLElement>('[role=listbox]')
    const selected = list?.querySelector<HTMLElement>('[role=option][aria-selected=true]')
    if (list && selected) {
      const top = selected.offsetTop
      if (top < list.scrollTop) list.scrollTop = top
      else if (top + selected.offsetHeight > list.scrollTop + list.clientHeight)
        list.scrollTop = top + selected.offsetHeight - list.clientHeight
    }
    const openedAt = performance.now()

    const onPointer = (e: PointerEvent) => {
      if (!el.contains(e.target as Node) && !btn.contains(e.target as Node)) close(false)
    }
    const onScroll = (e: Event) => {
      if (el.contains(e.target as Node)) return
      if (e.target === document || e.target === document.documentElement) {
        if (performance.now() - openedAt < 200) return
      }
      close(false)
    }
    const onResize = () => place()
    document.addEventListener('pointerdown', onPointer, true)
    document.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('pointerdown', onPointer, true)
      document.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onResize)
    }
  }, [open, searchable])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        close(true)
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [open])

  function onListKeyDown(e: ReactKeyboardEvent) {
    const opts = [
      ...(dropdown.current?.querySelectorAll<HTMLButtonElement>(
        '[role=option]:not([disabled]):not([hidden])',
      ) ?? []),
    ]
    if (!opts.length) return
    const index = opts.indexOf(e.target as HTMLButtonElement)
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const next =
        e.key === 'ArrowDown'
          ? (index + 1 + opts.length) % opts.length
          : index <= 0
            ? opts.length - 1
            : index - 1
      opts[next]?.focus()
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault()
      opts[e.key === 'Home' ? 0 : opts.length - 1]?.focus()
    } else if (e.key === 'Tab') {
      close(true)
    }
  }

  return (
    <>
      <button
        ref={trigger}
        type="button"
        id={id}
        role="combobox"
        aria-label={ariaLabel ?? label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        data-value={current}
        data-options={JSON.stringify(normalized.map((opt) => opt.text))}
        data-focus={rest['data-focus']}
        className={'pick ' + className}
        disabled={disabled || !normalized.length}
        onClick={(e) => {
          e.preventDefault()
          e.stopPropagation()
          if (open) close(true)
          else show()
        }}
        onKeyDown={(e) => {
          if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault()
            show()
          }
        }}
      >
        <span>{selected ? selected.label : (normalized[0]?.label ?? '暂无选项')}</span>
        <ChevronDown size={15} aria-hidden="true" />
      </button>
      {name && <input type="hidden" name={name} value={current} />}
      {open &&
        host &&
        createPortal(
          <div ref={dropdown} className="dropdown" onKeyDown={onListKeyDown}>
            {searchable && (
              <input
                type="search"
                aria-label={'查找' + (label ?? ariaLabel ?? '选项')}
                placeholder="查找选项"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    const first = visible.find((opt) => !opt.disabled)
                    if (first) choose(first.value)
                  }
                }}
              />
            )}
            <div role="listbox" id={listId}>
              {visible.map((opt) => (
                <button
                  type="button"
                  key={opt.value}
                  role="option"
                  data-value={opt.value}
                  aria-selected={opt.value === current}
                  disabled={opt.disabled}
                  title={opt.disabled ? '当前不可用' : undefined}
                  onClick={() => choose(opt.value)}
                >
                  <span>{opt.label}</span>
                  {opt.value === current && <Check size={16} aria-hidden="true" />}
                </button>
              ))}
            </div>
            {!visible.length && <small role="status">未找到选项</small>}
          </div>,
          host,
        )}
    </>
  )
}
