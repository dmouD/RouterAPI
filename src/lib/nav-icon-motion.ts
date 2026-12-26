const iconMotions: Record<string, string> = {
  'lucide-layout-grid': 'tile',
  'lucide-network': 'signal',
  'lucide-users': 'bounce',
  'lucide-key-round': 'unlock',
  'lucide-message-square': 'bubble',
  'lucide-chart-column': 'bars',
  'lucide-activity': 'draw',
  'lucide-square-terminal': 'cursor',
  'lucide-user-plus': 'join',
  'lucide-circle-play': 'play',
  'lucide-play': 'play',
  'lucide-rotate-ccw-clock': 'time',
  'lucide-settings': 'turn',
  'lucide-log-in': 'door',
}

const peaks: Partial<Record<string, (index: number) => string>> = {
  tile: () => 'scale(.52)',
  signal: () => 'translateY(-2px) scale(1.13)',
  bounce: () => 'translateY(-2.8px)',
  unlock: () => 'translate(2px,-1px) rotate(-24deg)',
  bubble: () => 'scale(1.18)',
  bars: () => 'scaleY(.18)',
  cursor: () => 'translateX(3px)',
  join: (i) => (i < 2 ? 'translateY(-2px)' : 'rotate(90deg)'),
  play: () => 'translateX(2px) scale(1.1)',
  time: () => 'rotate(-42deg)',
  turn: () => 'rotate(60deg)',
  door: () => 'translateX(3px)',
}

export function animateNavIcon(event: {
  target: EventTarget | null
  relatedTarget?: EventTarget | null
}) {
  if (document.documentElement.dataset.still === 'yes') return
  const target = event.target as Element | null
  const link = target?.closest?.('.rail a, .rail .navlink')
  if (!link) return
  const related = event.relatedTarget as Node | null | undefined
  if (related && link.contains(related)) return
  const svg = link.querySelector('svg')
  if (!svg) return
  const cls = Object.values(svg.classList).find((c) => iconMotions[c])
  const kind = (cls && iconMotions[cls]) || 'bounce'
  const peak = Object.hasOwn(peaks, kind) ? peaks[kind] : undefined
  ;[...svg.children].forEach((part, index) => {
    if (!(part instanceof SVGElement)) return
    part.getAnimations().forEach((a) => a.cancel())
    let frames: Keyframe[] | undefined
    if (kind === 'draw' || (kind === 'signal' && part.tagName === 'path')) {
      if (part instanceof SVGGeometryElement) {
        const length = part.getTotalLength()
        frames = [
          { strokeDasharray: `${length}px`, strokeDashoffset: `${length}px` },
          { strokeDasharray: `${length}px`, strokeDashoffset: '0px' },
        ]
      }
    }
    if (!frames && peak) {
      part.style.transformBox = 'fill-box'
      part.style.transformOrigin = kind === 'bars' ? 'center bottom' : 'center'
      frames =
        kind === 'turn'
          ? [{ transform: 'none' }, { transform: peak(index) }]
          : [{ transform: 'none' }, { transform: peak(index) }, { transform: 'none' }]
    }
    if (!frames) return
    part.animate(frames, {
      duration: kind === 'draw' ? 620 : 520,
      delay: Math.min(index * 40, 140),
      easing: 'cubic-bezier(.22,.7,.25,1)',
    })
  })
}

export function animateSettingsGear(link: HTMLElement, mode: 'hover' | 'click') {
  if (document.documentElement.dataset.still === 'yes') return
  const svg = link.querySelector('svg')
  if (!svg) return
  svg.getAnimations().forEach((a) => a.cancel())
  svg.style.transformBox = 'fill-box'
  svg.style.transformOrigin = 'center'
  const frames =
    mode === 'hover'
      ? [
          { transform: 'rotate(0deg)' },
          { transform: 'rotate(55deg)' },
          { transform: 'rotate(0deg)' },
        ]
      : [
          { transform: 'rotate(0deg)' },
          { transform: 'rotate(375deg)' },
          { transform: 'rotate(360deg)' },
        ]
  svg.animate(frames, {
    duration: mode === 'hover' ? 480 : 560,
    easing: 'cubic-bezier(.22,.7,.25,1)',
  })
}
