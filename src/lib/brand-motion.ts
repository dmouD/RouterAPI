const easing = 'cubic-bezier(.25,.7,.25,1)'

export function animateBrandIcon(mode: 'hover' | 'click', root: HTMLElement | null) {
  if (!root || document.documentElement.dataset.still === 'yes') return
  const svg = root.querySelector('svg')
  if (!svg) return
  const rect = svg.querySelector('rect')
  const paths = [...svg.querySelectorAll('path')]
  if (mode === 'hover') {
    const targets: Array<{ el: SVGElement; frames: Keyframe[] }> = []
    if (rect) {
      targets.push({
        el: rect,
        frames: [
          { transform: 'scale(1)' },
          { transform: 'scale(1.05)' },
          { transform: 'scale(1)' },
        ],
      })
    }
    paths.forEach((p, i) => {
      const dy = i === 0 ? '1.3px' : '-2.2px'
      targets.push({
        el: p,
        frames: [
          { transform: 'translateY(0)' },
          { transform: `translateY(${dy})` },
          { transform: 'translateY(0)' },
        ],
      })
    })
    targets.forEach(({ el, frames }, i) => {
      el.getAnimations().forEach((a) => a.cancel())
      el.style.transformBox = 'fill-box'
      el.style.transformOrigin = 'center'
      el.animate(frames, { duration: 420, delay: i * 24, easing })
    })
    return
  }
  const shapes = [...svg.querySelectorAll<SVGElement>('rect, path')]
  shapes.forEach((el, i) => {
    el.getAnimations().forEach((a) => a.cancel())
    el.style.transformBox = 'fill-box'
    el.style.transformOrigin = 'center'
    const frames: Keyframe[] =
      rect === el
        ? [
            { transform: 'scale(1)' },
            { transform: 'scale(.87)' },
            { transform: 'scale(1.06)' },
            { transform: 'scale(1)' },
          ]
        : [
            { transform: 'translateY(0)' },
            { transform: 'translateY(2px)' },
            { transform: 'translateY(-1.4px)' },
            { transform: 'translateY(0)' },
          ]
    el.animate(frames, { duration: 360, delay: i * 18, easing })
  })
}
