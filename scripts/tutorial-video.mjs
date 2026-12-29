import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const frameRate = 25
const timestamp = (s) => new Date(s * 1000).toISOString().slice(11, 23)

// 独立画布只处理已脱敏的本机录屏。按控件位置取景，为下方的可关闭字幕留出空间。
async function prepareShot({ source, logo, scene, chapter, count }) {
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  canvas.width = 1920
  canvas.height = 1080
  async function decode(src) {
    const image = new Image()
    image.src = src
    await image.decode()
    return image
  }
  const [image, mark] = await Promise.all([decode(source), decode(logo)])
  const { box, panel, title, width } = scene
  const rect = (x, y, w, h, r) => {
    ctx.beginPath()
    ctx.roundRect(x, y, w, h, r)
  }
  function label(text, x, y, size, color, weight = 600) {
    ctx.font =
      weight + ' ' + size + 'px "Segoe UI", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif'
    ctx.fillStyle = color
    ctx.textBaseline = 'middle'
    ctx.fillText(text, x, y)
  }
  const gradient = ctx.createLinearGradient(0, 0, 1920, 1080)
  gradient.addColorStop(0, '#f2f5ff')
  gradient.addColorStop(1, '#dfe6fb')
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, 1920, 1080)
  ctx.drawImage(mark, 42, 32, 48, 48)
  label('RouterAPI', 105, 55, 35, '#172341', 700)
  ctx.fillStyle = '#c0cbe7'
  ctx.fillRect(311, 35, 2, 42)
  label(title, 350, 56, 40, '#172341')
  const number = String(scene.chapter + 1).padStart(2, '0')
  ctx.textAlign = 'right'
  label(number + ' / ' + count + '    ' + chapter.name, 1640, 56, 30, '#42559a')
  ctx.textAlign = 'left'
  rect(1680, 31, 195, 50, 25)
  ctx.fillStyle = '#dae3fd'
  ctx.fill()
  label('本机模拟演示', 1700, 56, 25, '#354577')
  const left = 40,
    top = 114,
    w = 1840,
    h = 858
  const vw = image.width / 2,
    vh = image.height / 2
  const cropWidth = Math.min(
    vw,
    Math.max(width, (panel?.width ?? box.width) + 64, ((box.height + 70) * w) / h),
  )
  const cropHeight = (cropWidth * h) / w
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
  const centerX = panel ? panel.x + panel.width / 2 : box.x + box.width / 2
  const centerY = box.y + box.height / 2
  const x = clamp(centerX - cropWidth / 2, 0, vw - cropWidth)
  const y = clamp(
    panel
      ? clamp(
          centerY - cropHeight * 0.68,
          Math.min(panel.y - 16, panel.bottom + 16 - cropHeight),
          Math.max(panel.y - 16, panel.bottom + 16 - cropHeight),
        )
      : centerY - cropHeight * 0.55,
    0,
    vh - cropHeight,
  )
  ctx.save()
  rect(left, top, w, h, 24)
  ctx.shadowColor = '#10276c26'
  ctx.shadowBlur = 28
  ctx.shadowOffsetY = 10
  ctx.fillStyle = '#fff'
  ctx.fill()
  ctx.restore()
  ctx.save()
  ctx.clip()
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(image, x * 2, y * 2, cropWidth * 2, cropHeight * 2, left, top, w, h)
  const scale = w / cropWidth
  const bx = left + (box.x - x) * scale,
    by = top + (box.y - y) * scale
  const bw = box.width * scale,
    bh = box.height * scale
  rect(bx - 10, by - 10, bw + 20, bh + 20, 19)
  ctx.strokeStyle = '#ffffff'
  ctx.lineWidth = 11
  ctx.stroke()
  ctx.strokeStyle = '#3856ed'
  ctx.lineWidth = 6
  ctx.stroke()
  ctx.restore()
  const still = ctx.getImageData(0, 0, canvas.width, canvas.height)
  // 指针落在控件右侧，尽量避免遮住文字。点击波纹只在确实发生点击的步骤播放。
  const px = bx + bw * 0.87,
    py = by + bh * 0.72
  window.drawFrame = (travel, press) => {
    ctx.putImageData(still, 0, 0)
    if (!scene.click) return canvas.toDataURL('image/png').split(',')[1]
    ctx.save()
    const d = (1 - travel) ** 3
    ctx.translate(px + (px > 1450 ? -140 : 140) * d, py + (py > 750 ? -90 : 90) * d)
    if (press > 0) {
      ctx.beginPath()
      ctx.arc(0, 0, 20 + 54 * press, 0, Math.PI * 2)
      ctx.strokeStyle = 'rgba(62,93,255,' + (1 - press) + ')'
      ctx.lineWidth = 9
      ctx.stroke()
      const s = 1 - 0.19 * Math.sin(Math.PI * press)
      ctx.scale(s, s)
    }
    ctx.beginPath()
    ctx.moveTo(0, 0)
    ctx.lineTo(3, 47)
    ctx.lineTo(16, 35)
    ctx.lineTo(27, 56)
    ctx.lineTo(38, 50)
    ctx.lineTo(26, 29)
    ctx.lineTo(44, 28)
    ctx.closePath()
    ctx.fillStyle = '#142040'
    ctx.lineJoin = 'round'
    ctx.strokeStyle = '#ffffff'
    ctx.lineWidth = 5
    ctx.stroke()
    ctx.fill()
    ctx.restore()
    return canvas.toDataURL('image/png').split(',')[1]
  }
}

export async function renderTutorial(browser, temp, { chapters, scenes, duration }) {
  const page = await browser.newPage()
  const logo = 'data:image/svg+xml;base64,' + (await readFile('src/mark.svg', 'base64'))
  const captions = ['WEBVTT', '']
  const frames = ['ffconcat version 1.0']
  let index = 0
  async function frame(travel, press, ticks = 1) {
    const png = await page.evaluate(([t, p]) => window.drawFrame(t, p), [travel, press])
    const file = index++ + '.png'
    await writeFile(join(temp, file), Buffer.from(png, 'base64'))
    frames.push('file ' + file, 'duration ' + ticks / frameRate)
  }
  for (const { image, ...scene } of scenes) {
    const chapter = chapters[scene.chapter]
    console.log(timestamp(scene.time).slice(3, 8), scene.title)
    await page.evaluate(prepareShot, {
      source: 'data:image/png;base64,' + image.toString('base64'),
      logo,
      scene,
      chapter,
      count: chapters.length,
    })
    const move = scene.click ? 10 : 0,
      press = scene.click ? 8 : 0
    for (let i = 0; i < move; i++) await frame(i / move, 0)
    await frame(1, 0, scene.seconds * frameRate - move - press)
    for (let i = 1; i <= press; i++) await frame(1, i / press)
    captions.push(
      timestamp(scene.time) + ' --> ' + timestamp(scene.time + scene.seconds),
      scene.caption,
      '',
    )
  }
  await page.close()
  // concat 需要额外一帧确定最后一个静止镜头的时长。按总时长裁切，章节起点强制关键帧。
  frames.push('file ' + (index - 1) + '.png')
  await writeFile(join(temp, 'shots.ffconcat'), frames.join('\n') + '\n')
  await writeFile(join(temp, 'tutorial.vtt'), captions.join('\n'))
  await writeFile(
    join(temp, 'tutorial.json'),
    JSON.stringify({ duration, chapters }, null, 2) + '\n',
  )
  console.log('编码 VP9 视频…')
  execFileSync(
    process.env.FFMPEG_PATH ?? 'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'concat',
      '-i',
      'shots.ffconcat',
      '-vf',
      'fps=' + frameRate,
      '-t',
      String(duration),
      '-pix_fmt',
      'yuv420p',
      '-c:v',
      'libvpx-vp9',
      '-crf',
      '26',
      '-b:v',
      '0',
      '-threads',
      '8',
      '-row-mt',
      '1',
      '-speed',
      '4',
      '-force_key_frames',
      chapters.map(({ time }) => time).join(','),
      'tutorial.webm',
    ],
    { cwd: temp, windowsHide: true },
  )
}
