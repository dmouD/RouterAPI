function promotePaintVars(svg: string) {
  return svg.replace(
    /\s(stop-color|fill|stroke)="((?:var\(|color-mix\()[^"]*)"/g,
    (_match, prop: string, value: string) => ` style="${prop}:${value}"`,
  )
}

export function colorizeLogo(svg: string, prefix: string) {
  const colored = svg
    .replaceAll('#557BFF', 'var(--ink)')
    .replaceAll('#2445E0', 'var(--ink)')
    .replaceAll('#BFD7FF', '#d9d9d9')
  return promotePaintVars(colored)
    .replaceAll('id="', `id="${prefix}-`)
    .replaceAll('url(#', `url(#${prefix}-`)
    .replaceAll('href="#', `href="#${prefix}-`)
}

export function colorizeRouter(svg: string, prefix: string) {
  const colored = svg.replace(/#[\da-fA-F]{6}/g, (hex) => {
    if (hex.toLowerCase() === '#64ffe9') return 'var(--lamp)'
    const r = parseInt(hex.slice(1, 3), 16)
    return r < 55
      ? `color-mix(in srgb, var(--ink) ${50 + r}%, black)`
      : `color-mix(in srgb, var(--ink) ${Math.round((255 - r) / 2.1)}%, white)`
  })
  return promotePaintVars(colored)
    .replaceAll('id="', `id="${prefix}-`)
    .replaceAll('url(#', `url(#${prefix}-`)
    .replaceAll('href="#', `href="#${prefix}-`)
}
