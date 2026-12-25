import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { ArrowRight, Compass, Info } from 'lucide-react'

const steps = [
  [
    '/',
    'ready',
    '欢迎！跟随气泡手把手完成配置',
    '首次使用需依次完成「配置 ISP → 账号授权与质检 → 创建密钥 → 复制配置接入」。点击下一步，我们将直接打开「我的 ISP」页面教你操作。',
  ],
  [
    '/proxy',
    'line',
    '配置你的第一条 ISP',
    '为出口起个名字。填写你有权使用的 SOCKS5 线路，可通过快速解析填入地址和认证信息。',
  ],
  [
    '/proxy',
    'check',
    '检测并保存线路',
    '确认地址和端口后点击检测。核对出口 IP 和延迟后保存，首条线路将自动设为默认线路。',
  ],
  [
    '/accounts',
    'add',
    '连接你的账号',
    '选择「添加账号」可连接 ChatGPT 并授权查询 Codex 额度。也可选择「添加 API Key」连接独立上游。',
  ],
  [
    '/accounts',
    'list',
    '完成授权与质检',
    '选择模型并确认质检。个人 ChatGPT 账号通过后，还需主动加入套餐号池。质检会消耗额度。',
  ],
  [
    '/accounts',
    'filters',
    '检查账号状态',
    '通过质量检测的账号会出现在「正常」分类中。已暂停的账号不参与模型目录计算。',
  ],
  [
    '/keys',
    'create',
    '创建 API 密钥',
    '选择 API Key 账号或本机 ChatGPT 套餐号池，为每个工具单独签发密钥。',
  ],
  ['/keys', 'keylist', '管理密钥', '在列表中检查密钥是否启用。停用或删除后，接入指南会同步更新。'],
  [
    '/guide',
    'base',
    '复制接口地址',
    '核对当前站点的接口地址。选择账号后可查看对应模型，查看两种工具的导入预览。',
  ],
  [
    '/guide',
    'examples',
    '选择开发环境',
    '切换 Codex CLI、Cockpit Tools 或 HTTP Responses API。复制与终端匹配的配置或命令，示例密钥均为占位符。',
  ],
] as const
const chapters = ['工作台', '1. 我的 ISP', '2. 我的号池', '3. API 密钥', '4. 接入指南']
const starts = [0, 1, 3, 6, 8]

export function Tour({ close }: { close: () => void }) {
  const { pathname, search } = useLocation()
  const navigate = useNavigate()
  const [index, setIndex] = useState(() =>
    Math.max(
      0,
      steps.findIndex((s) => s[0] === pathname),
    ),
  )
  const [path, target, title, defaultDetail] = steps[index]
  const planGuide = pathname === '/guide' && new URLSearchParams(search).get('scope') === 'chatgpt'
  const detail =
    planGuide && target === 'examples'
      ? '在本机选择套餐账号和模型，然后切换调用方式。示例从环境变量读取套餐专用密钥，模型调用会消耗套餐额度。'
      : planGuide && target === 'base'
        ? '套餐号池仅支持本机地址。请先在「我的号池」完成授权和模型质检，加入号池后再创建套餐密钥。'
        : defaultDetail
  const [rect, setRect] = useState<DOMRect>()
  const dialog = useRef<HTMLDialogElement>(null)
  const card = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  useLayoutEffect(() => {
    if (path !== pathname) {
      navigate(path)
      return
    }
    const el = document.querySelector<HTMLElement>(`[data-tour="${target}"]`)
    if (!el) {
      setRect(undefined)
      return
    }
    const measure = () => setRect(el.getBoundingClientRect())
    const frame = requestAnimationFrame(() => {
      el.scrollIntoView({ block: 'center', behavior: 'instant' })
      measure()
    })
    window.addEventListener('resize', measure)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', measure)
    }
  }, [path, target, pathname, planGuide, navigate])
  function move(i: number) {
    if (i >= steps.length) {
      close()
      return
    }
    if (i >= 0) setIndex(i)
  }
  const height = card.current?.offsetHeight ?? 390
  const below = rect && rect.bottom + height + 32 < window.innerHeight
  return (
    <dialog
      ref={dialog}
      className="tour"
      aria-label="操作引导"
      onCancel={close}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight') move(index + 1)
        if (e.key === 'ArrowLeft') move(index - 1)
      }}
    >
      <div className="tour-hint">
        按 <kbd>Esc</kbd> 可随时跳过引导 · <kbd>←</kbd>
        <kbd>→</kbd> 切换步骤 <button onClick={close}>立即跳过</button>
      </div>
      <div
        className="spotlight"
        style={
          rect && {
            left: rect.left - 7,
            top: rect.top - 7,
            width: rect.width + 14,
            height: rect.height + 14,
          }
        }
      />
      <div
        ref={card}
        className="tour-card"
        style={
          below
            ? { top: rect.bottom + 16 }
            : rect && rect.top > height + 84
              ? { bottom: window.innerHeight - rect.top + 16 }
              : { bottom: 16 }
        }
      >
        <div className="row wrap">
          {chapters.map((c, i) => (
            <button
              className="chip"
              aria-pressed={steps[starts[i]][0] === path}
              key={c}
              onClick={() => move(starts[i])}
            >
              {c}
            </button>
          ))}
        </div>
        <div className="row between">
          <span className="eyebrow">
            <Compass />
            配置引导 · {index + 1} / {steps.length}
          </span>
          <button className="chip" onClick={close}>
            跳过 <kbd>Esc</kbd>
          </button>
        </div>
        <h2>{title}</h2>
        <p>{detail}</p>
        <div className="note">
          <Info />
          你也可以随时点击气泡顶部的章节标签跳到任意子页面查看操作指引。
        </div>
        <div className="row between">
          {index > 0 ? (
            <button className="btn small" onClick={() => move(index - 1)}>
              上一步
            </button>
          ) : (
            <div className="tour-dots">
              {steps.map((s) => (
                <i key={s[1]} />
              ))}
            </div>
          )}
          <button className="btn primary small" onClick={() => move(index + 1)}>
            {index === steps.length - 1 ? '完成引导' : `下一步 (${index + 1}/${steps.length})`}
            <ArrowRight />
          </button>
        </div>
      </div>
    </dialog>
  )
}
