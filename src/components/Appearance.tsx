import { useState, type CSSProperties } from 'react'
import { CircleCheck } from 'lucide-react'
import {
  appearanceThemes,
  type AppearanceDensity,
  type AppearanceMode,
  type AppearanceMotion,
} from '../lib/appearance'
import { useSession } from './Workspace'
import { Choices } from './ui'

const modeItems: readonly AppearanceMode[] = ['system', 'light', 'dark']
const modeLabels: Record<AppearanceMode, string> = {
  system: '跟随系统',
  light: '浅色',
  dark: '深色',
}

export function AppearancePanel({ compact = false }: { compact?: boolean }) {
  const { appearance, updateAppearance, resetAppearance, dark } = useSession()
  const [resetDone, setResetDone] = useState(false)

  return (
    <div className="stack appearance">
      <div className="between appearance-mode">
        <h2>显示模式</h2>
        <Choices
          label="显示模式"
          items={modeItems.map((m) => modeLabels[m])}
          value={modeLabels[appearance.mode]}
          change={(label) => {
            const found = modeItems.find((m) => modeLabels[m] === label)
            if (found) updateAppearance({ mode: found })
          }}
        />
      </div>
      <div className="swatches" role="group" aria-label="配色主题">
        {appearanceThemes.map((preset, index) => {
          const c = dark ? preset.dark : preset.light
          const active = appearance.theme === index
          return (
            <button
              type="button"
              key={preset.key}
              className="swatchbtn"
              aria-pressed={active}
              onClick={() => {
                setResetDone(false)
                updateAppearance({ theme: index })
              }}
            >
              <div
                className="miniView"
                style={
                  {
                    '--paper': c.background,
                    '--side': c.sidebar,
                    '--ink2': c.foreground,
                    '--spot': c.primary,
                    '--edge': c.border,
                    '--tile': c.card,
                  } as CSSProperties
                }
                aria-hidden="true"
              >
                <div>
                  <i />
                  <i />
                  <i />
                </div>
                <div>
                  <i />
                  <i />
                  <i />
                  <i />
                </div>
              </div>
              <span className="between">
                {preset.name}
                {active && <CircleCheck size={15} aria-hidden="true" />}
              </span>
            </button>
          )
        })}
      </div>
      <div className="between">
        <small>{resetDone ? '已恢复 Linear 默认配色' : '偏好仅保存在当前浏览器'}</small>
        <button
          type="button"
          className="btn bare small link"
          onClick={() => {
            resetAppearance()
            setResetDone(true)
          }}
        >
          恢复默认
        </button>
      </div>
      {!compact && (
        <div className="list">
          <div className="record pref">
            <div>
              <b>界面密度</b>
              <small>调整列表和表单行距</small>
            </div>
            <Choices
              label="界面密度"
              items={['舒适', '紧凑'] as const}
              value={appearance.density === 'compact' ? '紧凑' : '舒适'}
              change={(v) =>
                updateAppearance({
                  density: (v === '紧凑' ? 'compact' : 'comfortable') as AppearanceDensity,
                })
              }
            />
          </div>
          <div className="record pref">
            <div>
              <b>动态效果</b>
              <small>始终遵循系统的减少动态效果设置</small>
            </div>
            <Choices
              label="动态效果"
              items={['标准', '减少'] as const}
              value={appearance.motion === 'reduced' ? '减少' : '标准'}
              change={(v) =>
                updateAppearance({
                  motion: (v === '减少' ? 'reduced' : 'standard') as AppearanceMotion,
                })
              }
            />
          </div>
        </div>
      )}
    </div>
  )
}
