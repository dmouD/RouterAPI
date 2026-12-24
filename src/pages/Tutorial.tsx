import { useRef, useState } from 'react'
import { Link } from 'react-router'
import { Clock3, Compass, Eye, Key, Network, Play, SquareTerminal, Zap } from 'lucide-react'
import { Choices, PageTitle } from '../components/ui'
import { useWorkspace } from '../components/Workspace'
import videoUrl from '../assets/tutorial.webm?url'
import captionUrl from '../assets/tutorial.vtt?url'
import '../styles/tutorial.css'

const chapters = [
  [0, '空间总览', '/', '查看工作空间就绪指引。', Compass],
  [6, '配置 ISP', '/proxy', '检测并保存第一条 SOCKS5H 出口。', Network],
  [18, '一键自动上号', '/accounts', '验证上游 API Key 并完成模型质检。', Zap],
  [30, '创建 API 密钥', '/keys', '为每个开发工具签发独立密钥。', Key],
  [42, '客户端一键接入', '/guide', '查看接入配置和对应终端的示例命令。', SquareTerminal],
] as const
const rates = ['1.0x', '1.25x', '1.5x'] as const

export function Tutorial() {
  const player = useRef<HTMLVideoElement>(null)
  const [started, setStarted] = useState(false)
  const [rate, setRate] = useState<(typeof rates)[number]>('1.0x')
  const {
    workspace: { views },
    perform,
  } = useWorkspace()
  const [current, setCurrent] = useState(0)
  const [error, setError] = useState(false)
  function jump(time: number) {
    const el = player.current!
    el.currentTime = time
    el.play().catch(() => setError(true))
  }
  return (
    <>
      <PageTitle
        icon={Play}
        eyebrow="VIDEO TUTORIAL"
        title="教程视频"
        description="完整演示专属 ISP 配置、一键自动上号、密钥签发与客户端接入全流程。"
      >
        <span className="badge">
          <Clock3 />
          1080p · 00:54
        </span>
        <span className="badge">
          <Eye />
          {views} 次播放
        </span>
        <Choices
          label="播放速度"
          items={rates}
          value={rate}
          change={(v) => {
            setRate(v)
            player.current!.playbackRate = parseFloat(v)
          }}
        />
      </PageTitle>
      <section className="panel tutorial">
        <div className="player">
          <video
            aria-label="工作空间接入演示"
            ref={player}
            src={videoUrl}
            controls
            playsInline
            preload="auto"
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
            <button className="play-overlay" onClick={() => jump(0)}>
              <span>
                <Play />
              </span>
              <b>点击播放 · 接入流程与中文字幕</b>
            </button>
          )}
        </div>
        {error && (
          <div className="warning">
            当前浏览器无法播放视频。可查看下方流程图或{' '}
            <a href={videoUrl} download>
              下载视频
            </a>
            。
          </div>
        )}
        <div className="chapters row wrap">
          <span className="row">
            <Compass />
            章节跳转
          </span>
          {chapters.map(([time, name], i) => (
            <button
              className="chip"
              aria-pressed={current >= time && current < (chapters[i + 1]?.[0] ?? Infinity)}
              key={name}
              onClick={() => jump(time)}
            >
              <code>00:{String(time).padStart(2, '0')}</code>
              {i > 0 && i + '. '}
              {name}
            </button>
          ))}
        </div>
      </section>
      <section className="panel padded stack quick-start">
        <div className="row between">
          <h2>快速上手流程图</h2>
          <span className="badge green">4 步闭环</span>
        </div>
        <p>按顺序完成以下 4 步即可开启专属算力池，点击时间标签可跳转至对应视频片段。</p>
        <div className="grid-4">
          {chapters.slice(1).map(([time, name, path, description, Icon], i) => (
            <article className="stack" key={path}>
              <div className="row between">
                <span className="row">
                  <b>0{i + 1}</b>
                  <Icon />
                </span>
                <button
                  className="chip"
                  onClick={() => {
                    jump(time)
                    player.current?.scrollIntoView({ block: 'center' })
                  }}
                >
                  <Play />
                  00:{time.toString().padStart(2, '0')}
                </button>
              </div>
              <Link to={path}>
                <h3>{name}</h3>
                <p>{description}</p>
              </Link>
            </article>
          ))}
        </div>
      </section>
    </>
  )
}
