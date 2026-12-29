import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { ArrowUpRight, CirclePlay, Play } from 'lucide-react'
import { Choices, PageTitle } from '../components/ui'
import { useWorkspace } from '../components/Workspace'
import { planClientPath } from '../lib/examples'
import tutorial from '../assets/tutorial.json'
import videoUrl from '../assets/tutorial.webm?url'
import captionUrl from '../assets/tutorial.vtt?url'
import '../styles/tutorial.css'

const { chapters } = tutorial
const routes = ['API Key', '套餐 API'] as const
const rates = ['1.0x', '1.25x', '1.5x'] as const

const [isp, accounts, key, quality, terminal] = [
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
    <path d="M50 10 78 22v18c0 15-11 24-28 32-17-8-28-17-28-32V22z" />
    <path d="m36 39 10 11 19-21" />
  </>,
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
  const [params] = useSearchParams()
  const requested =
    params.get('chapter') === 'cc-switch'
      ? chapters.find((chapter) => chapter.path === planClientPath('CC Switch'))
      : undefined
  const start = requested ?? chapters[0]
  return <TutorialPlayer key={start.time} start={start} />
}

function TutorialPlayer({ start }: { start: (typeof chapters)[number] }) {
  const player = useRef<HTMLVideoElement>(null)
  const [started, setStarted] = useState(false)
  const [rate, setRate] = useState<(typeof rates)[number]>('1.0x')
  const [duration, setDuration] = useState(tutorial.duration)
  const [route, setRoute] = useState<(typeof routes)[number]>(
    start.route === 'plan' ? '套餐 API' : 'API Key',
  )
  const { perform } = useWorkspace()
  const [active, setActive] = useState(start)
  const [error, setError] = useState(false)
  const [caption, setCaption] = useState('')
  // 让行内字幕避开演示中的表单和命令，仍由播放器的字幕开关和 WebVTT 时间控制。
  useEffect(() => {
    const tracks = player.current!.textTracks
    const track = tracks[0]
    if (!track || typeof VTTCue === 'undefined') return
    function syncCaption() {
      const cue = track.activeCues?.[0]
      setCaption(track.mode === 'showing' && cue instanceof VTTCue ? cue.text : '')
    }
    syncCaption()
    track.addEventListener('cuechange', syncCaption)
    tracks.addEventListener('change', syncCaption)
    return () => {
      track.removeEventListener('cuechange', syncCaption)
      tracks.removeEventListener('change', syncCaption)
    }
  }, [])
  function updateChapter(time: number) {
    const next = chapters.reduce((last, chapter) => (time >= chapter.time ? chapter : last))
    if (next === active) return
    setActive(next)
    if (next.route === 'api') setRoute('API Key')
    if (next.route === 'plan') setRoute('套餐 API')
  }
  function jump(time: number) {
    const el = player.current!
    el.currentTime = time
    updateChapter(time)
    const box = el.getBoundingClientRect()
    if (box.top < 0 || box.bottom > window.innerHeight) el.scrollIntoView({ block: 'center' })
    el.play().catch(() => setError(true))
  }
  const plan = route === '套餐 API'
  const diagrams = plan ? [isp, accounts, quality, key, terminal] : [isp, accounts, key, terminal]
  const steps = chapters.filter((ch) => ch.route === 'both' || ch.route === (plan ? 'plan' : 'api'))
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
          <div className={started && caption ? 'player with-caption' : 'player'}>
            <video
              aria-label="工作空间接入演示"
              ref={player}
              src={videoUrl}
              controls
              playsInline
              preload="metadata"
              onLoadedMetadata={(e) => {
                setDuration(e.currentTarget.duration || tutorial.duration)
                if (start.time && !started) e.currentTarget.currentTime = start.time
              }}
              onPlay={() => {
                if (!started) {
                  void perform('tutorial/watch')
                }
                setStarted(true)
                setError(false)
              }}
              onEnded={() => setStarted(false)}
              onError={() => setError(true)}
              onTimeUpdate={(e) => updateChapter(e.currentTarget.currentTime)}
            >
              <track kind="captions" srcLang="zh" label="中文" src={captionUrl} default />
            </video>
            {!started && !error && (
              <button type="button" className="play-overlay" onClick={() => jump(start.time)}>
                <span>
                  <Play />
                </span>
                <b>点击播放 · {start.time ? start.name : '接入流程与中文字幕'}</b>
              </button>
            )}
          </div>
          {started && caption && <p className="movie-caption">{caption}</p>}
          {error && (
            <div className="warning movie-error">
              当前浏览器无法播放视频。可查看下方流程图或{' '}
              <a href={videoUrl} download>
                下载视频
              </a>
              和
              <a href={captionUrl} download="tutorial.vtt">
                中文字幕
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
          {chapters.map(({ time, name, path }) => (
            <div className="chapter-row" key={time}>
              <button
                type="button"
                className={'chapter bare' + (active.time === time ? ' current' : '')}
                aria-pressed={active.time === time}
                onClick={() => jump(time)}
              >
                <CirclePlay size={16} aria-hidden="true" />
                <code>{formatTime(time)}</code>
                <span>{name}</span>
              </button>
              <Link
                className="icon-button"
                to={path}
                aria-label={'打开「' + name + '」对应页面'}
                title="打开对应页面"
              >
                <ArrowUpRight size={16} aria-hidden="true" />
              </Link>
            </div>
          ))}
          <small className="movie-note">本机模拟演示 · 中文字幕 · 点击箭头打开对应页面</small>
        </section>
      </div>
      <section className="quick-start">
        <div className="between wrap sub">
          <h2>快速上手流程</h2>
          <Choices label="接入路线" items={routes} value={route} change={setRoute} />
        </div>
        <div className={plan ? 'diagram plan-diagram' : 'diagram'}>
          {steps.map(({ time, name, path }, i) => (
            <div className={'node' + (active.time === time ? ' current' : '')} key={time}>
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
                  aria-label={'跳转至' + name + ' ' + formatTime(time)}
                  onClick={() => jump(time)}
                >
                  <Play size={13} aria-hidden="true" />
                  {formatTime(time)}
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>
    </>
  )
}
