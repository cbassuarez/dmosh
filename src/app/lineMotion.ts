// Bloom strength for the progress line, independent of the video effect.
export const BLOOM_MIX = 0.6
const block = 8
const rate = 1000 / 12
type Paint = CanvasRenderingContext2D

function ink(ctx: Paint, color: string, alpha: number, x: number, y: number, w: number, h: number) {
  ctx.fillStyle = color
  ctx.globalAlpha = alpha
  ctx.fillRect(x, y, w, h)
}

// Feed the previous frame back in 8px strips. Each row repeats its own
// displacement, leaving short prediction trails behind the advancing cap.
function bloom(ctx: Paint, frame: number, hue: string, mix: number) {
  const { canvas } = ctx
  const head = canvas.width
  const rowSpeed = [2, 6, 4, 8, 3, 5, 2]
  for (let i = 0; i < rowSpeed.length; i++) {
    const y = 1 + i * 2
    const step = Math.max(1, Math.round(rowSpeed[i] * (.35 + mix)))
    ctx.globalCompositeOperation = 'copy'
    ctx.save()
    ctx.beginPath()
    ctx.rect(0, y, head, 2)
    ctx.clip()
    ctx.globalAlpha = .78 + mix * .14
    ctx.drawImage(canvas, -step, 0)
    ctx.restore()
    ctx.globalCompositeOperation = 'source-over'
    if (i === 3 || (frame + 2 * i) % 7 > (i % 3 === 0 ? 0 : 2)) continue
    const offset = ((i * 3 + Math.floor(frame / 8)) % 4) * 2
    const alpha = 1 - Math.abs(i - 3) * .19
    ink(ctx, (frame + i) % 5 === 0 ? '#fff' : hue, alpha, head - offset - block, y, block, 1 + i % 2)
  }
}

export function animateBloom(canvas: HTMLCanvasElement) {
  if (typeof CanvasRenderingContext2D === 'undefined' || typeof matchMedia === 'undefined') return
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const hue = getComputedStyle(canvas).getPropertyValue('--accent').trim() || '#f28231'
  const motion = matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)')
  let frame = 0
  let timer: number | undefined
  let visible = true
  const update = () => {
    clearTimeout(timer)
    if (!visible || document.hidden || motion.matches) return
    bloom(ctx, frame++, hue, BLOOM_MIX)
    timer = window.setTimeout(update, rate)
  }
  const observer = typeof IntersectionObserver === 'undefined' ? undefined :
    new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; update() })
  observer?.observe(canvas)
  motion.addEventListener('change', update)
  document.addEventListener('visibilitychange', update)
  update()
  return () => {
    visible = false
    clearTimeout(timer)
    observer?.disconnect()
    motion.removeEventListener('change', update)
    document.removeEventListener('visibilitychange', update)
  }
}
