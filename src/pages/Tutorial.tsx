import { useRef, useState } from 'react'
import { Link } from 'react-router'
import { ArrowUpRight, CirclePlay, Play } from 'lucide-react'
import { Choices, PageTitle } from '../components/ui'
import { useWorkspace } from '../components/Workspace'
import videoUrl from '../assets/tutorial.webm?url'
import captionUrl from '../assets/tutorial.vtt?url'
import '../styles/tutorial.css'

const chapters = [
  [0, '空间总览', '/', '查看工作空间就绪指引。'],
  [6, '配置 ISP', '/proxy', '检测并保存第一条 SOCKS5H 出口。'],
  [18, '一键自动上号', '/accounts', '验证上游 API Key 并完成模型质检。'],
  [30, '创建 API 密钥', '/keys', '为每个开发工具签发独立密钥。'],
  [42, '客户端一键接入', '/guide', '查看接入配置和对应终端的示例命令。'],
] as const
const rates = ['1.0x', '1.25x', '1.5x'] as const

const diagrams = [
  <>
    <path d="M27 47V22m46 25V22M18 46l31-15 33 15-32 16z" />
    <path d="M18 46v10l32 16 32-16V46M50 62v10M30 58l6 3m4 2 4 2M35 23q15-15 30 0M41 29q9-9 18 0" />
    <circle cx="50" cy="34" r="2" />
  </>,
  <>
    <path d="M29 59v-4c0-17 42-17 42 0v4l-21 9z" />
    <circle cx="50" cy="28" r="12" />
    <path d="M29 26a8 8 0 1 0 0 16m42-16a8 8 0 1 1 0 16M25 47q-14 1-12 11l10 4m52-15q14 1 12 11l-10 4" />
  </>,
  <g transform="rotate(-38 50 42)">
    <path d="M43 35a18 18 0 1 0 0 14h12v8h10v-8h8v5h9V35Z" />
    <circle cx="21" cy="42" r="5" />
    <path d="M47 41h30" />
  </g>,
  <>
    <rect x="17" y="13" width="66" height="48" rx="6" />
    <path d="M17 25h66M27 19h1m5 0h1m5 0h1M32 35l8 7-8 7m16-1h12M42 61v9m16-9v9M33 70h34" />
  </>,
]

function formatTime(seconds: number) {
  const s = Math.max(0, Math.floor(seconds))
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}

export function Tutorial() {
  const player = useRef<HTMLVideoElement>(null)
  const [started, setStarted] = useState(false)
  const [rate, setRate] = useState<(typeof rates)[number]>('1.0x')
  const [duration, setDuration] = useState(54)
  const { perform } = useWorkspace()
  const [current, setCurrent] = useState(0)
  const [error, setError] = useState(false)
  function jump(time: number) {
    const el = player.current!
    el.currentTime = time
    setCurrent(time)
    el.play().catch(() => setError(true))
  }
  const activeIndex = chapters.reduce((acc, [time], i) => (current >= time ? i : acc), 0)
  return (
    <>
      <PageTitle title="教程视频">
        <Choices
          label="播放速度"
          items={rates}
          value={rate}
          variant="seg"
          change={(v) => {
            setRate(v)
            player.current!.playbackRate = parseFloat(v)
          }}
        />
      </PageTitle>
      <div className="movie">
        <div>
          <div className="player">
            <video
              aria-label="工作空间接入演示"
              ref={player}
              src={videoUrl}
              controls
              playsInline
              preload="auto"
              onLoadedMetadata={(e) => setDuration(e.currentTarget.duration || 54)}
              onPlay={() => {
                if (!started) {
                  void perform('tutorial/watch')
                }
                setStarted(true)
                setError(false)
              }}
              onEnded={() => setStarted(false)}
              onError={() => setError(true)}
              onTimeUpdate={(e) => setCurrent(e.currentTarget.currentTime)}
            >
              <track kind="captions" srcLang="zh" label="中文" src={captionUrl} default />
            </video>
            {!started && !error && (
              <button type="button" className="play-overlay" onClick={() => jump(0)}>
                <span>
                  <Play />
                </span>
                <b>点击播放 · 接入流程与中文字幕</b>
              </button>
            )}
          </div>
          {error && (
            <div className="warning movie-error">
              当前浏览器无法播放视频。可查看下方流程图或{' '}
              <a href={videoUrl} download>
                下载视频
              </a>
              。
            </div>
          )}
        </div>
        <section className="movie-chapters">
          <div className="between sub">
            <h2>视频章节</h2>
            <small>{formatTime(duration)}</small>
          </div>
          {chapters.map(([time, name], i) => (
            <button
              type="button"
              className={'chapter bare' + (activeIndex === i ? ' current' : '')}
              aria-pressed={activeIndex === i}
              key={name}
              onClick={() => jump(time)}
            >
              <CirclePlay size={16} aria-hidden="true" />
              <code>00:{String(time).padStart(2, '0')}</code>
              <span>{name}</span>
            </button>
          ))}
          <small className="movie-note">项目原版教学录像 · 中文字幕</small>
        </section>
      </div>
      <section className="quick-start">
        <div className="between sub">
          <h2>快速上手流程</h2>
          <small>时间跳转视频，步骤名称打开页面</small>
        </div>
        <div className="diagram">
          {chapters.slice(1).map(([time, name, path], i) => (
            <div className={'node' + (activeIndex - 1 === i ? ' current' : '')} key={path}>
              <svg aria-hidden="true" viewBox="0 0 100 84">
                <ellipse cx="50" cy="69" rx="35" ry="9" fill="currentColor" opacity=".075" />
                <g
                  stroke="currentColor"
                  strokeWidth="2.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  fill="var(--card)"
                >
                  {diagrams[i]}
                </g>
              </svg>
              <div>
                <Link className="link" to={path}>
                  {name}
                  <ArrowUpRight size={14} aria-hidden="true" />
                </Link>
                <button
                  type="button"
                  className="link bare"
                  onClick={() => {
                    jump(time)
                    player.current?.scrollIntoView({ block: 'center' })
                  }}
                >
                  <Play size={13} aria-hidden="true" />
                  00:{time.toString().padStart(2, '0')}
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>
    </>
  )
}
