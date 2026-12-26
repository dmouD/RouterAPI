import { describe, expect, it } from 'vitest'
import { colorizeLogo, colorizeRouter } from '../../src/lib/art'
import {
  appearanceThemes,
  defaultAppearance,
  linearThemeIndex,
  parseAppearance,
  resolveDarkMode,
} from '../../src/lib/appearance'

describe('外观偏好解析与主题默认', () => {
  it('默认主题为 Linear 且跟随系统', () => {
    expect(linearThemeIndex).toBe(2)
    expect(appearanceThemes[linearThemeIndex].key).toBe('linear')
    expect(appearanceThemes).toHaveLength(8)
    expect(parseAppearance(null)).toEqual(defaultAppearance)
    expect(parseAppearance(null, 'dark')).toEqual({
      ...defaultAppearance,
      mode: 'dark',
    })
    expect(parseAppearance(null, 'light').mode).toBe('light')
  })

  it('读取合法偏好并拒绝越界或损坏字段', () => {
    const raw = JSON.stringify({
      theme: 4,
      mode: 'dark',
      density: 'compact',
      motion: 'reduced',
    })
    expect(parseAppearance(raw)).toEqual({
      theme: 4,
      mode: 'dark',
      density: 'compact',
      motion: 'reduced',
    })

    const mixed = JSON.stringify({
      theme: 99,
      mode: 'blue',
      density: 'wide',
      motion: null,
    })
    expect(parseAppearance(mixed)).toEqual(defaultAppearance)

    const partial = JSON.stringify({ theme: 2.5, mode: 'light' })
    expect(parseAppearance(partial, 'dark')).toEqual({
      ...defaultAppearance,
      theme: linearThemeIndex,
      mode: 'light',
    })
    expect(parseAppearance('not json', 'dark')).toEqual({
      ...defaultAppearance,
      mode: 'dark',
    })
  })

  it('按模式与系统明暗解析最终深色状态', () => {
    expect(resolveDarkMode('dark', false)).toBe(true)
    expect(resolveDarkMode('light', true)).toBe(false)
    expect(resolveDarkMode('system', true)).toBe(true)
    expect(resolveDarkMode('system', false)).toBe(false)
  })

  it('插画与图标按主题变量重新着色并隔离渐变 id', () => {
    const logo = colorizeLogo(
      '<svg><defs><linearGradient id="ink"><stop stop-color="#557BFF"/></linearGradient></defs><rect fill="url(#ink)"/></svg>',
      'l1',
    )
    expect(logo).toContain('style="stop-color:var(--ink)"')
    expect(logo).toContain('id="l1-ink"')
    expect(logo).toContain('url(#l1-ink)')
    expect(colorizeRouter('<g id="rack"></g><use href="#rack"/>', 'r1')).toContain(
      'href="#r1-rack"',
    )

    const art = colorizeRouter('<stop stop-color="#0a0b0c"/><path fill="#64ffe9"/>', 'a1')
    expect(art).toContain('style="fill:var(--lamp)"')
    expect(art).toContain('color-mix(in srgb, var(--ink)')
    expect(art).not.toContain('#0a0b0c')
  })
})
