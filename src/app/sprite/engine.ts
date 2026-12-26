// Live procedural mascot: springs + seeded noise drive a rig; a small behavior
// state machine reacts to the app; mosh episodes are computed live from the rig's
// analytic motion (8px macroblock prediction), named after dmosh's own effects.
import { RIGS, REST, SIZE, drawList, motionAt, paint, type Face, type Pose } from './rig'

export type RigName = keyof typeof RIGS
export type Effect = 'bloom' | 'stutter' | 'shuffle' | 'reverse'
export type Mood = 'idle' | 'attend' | 'eager' | 'sleep'
export interface Options {
  rig: RigName
  seed?: number
  fps?: number
  accent?: () => string
  /** Element whose centre the sprite looks at when a file is dragged in. */
  dropTarget?: () => DOMRect | null
  reducedMotion?: boolean
  /** Test mode: no timers, no DOM listeners; drive with step(). */
  manual?: boolean
  sleepAfterMs?: number
}

const BLOCK = 8
const NB = SIZE / BLOCK

function mulberry32(a: number) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Critically damped spring, closed-form step: stable for any omega·dt
 *  (semi-implicit Euler at 12 fps blew up for omega > ~12). */
class Spring {
  v = 0
  constructor(public x: number, public target: number, public omega: number) {}
  step(dt: number) {
    const w = this.omega, c1 = this.x - this.target, c2 = this.v + w * c1, e = Math.exp(-w * dt)
    this.x = this.target + (c1 + c2 * dt) * e
    this.v = (c2 - w * (c1 + c2 * dt)) * e
  }
}

export class MoshSprite {
  readonly canvas: HTMLCanvasElement
  readonly ok: boolean
  readonly stats = { ticks: 0, drawn: 0, moshTicks: 0, tickMs: [] as number[], episodes: [] as string[] }
  mood: Mood = 'idle'
  private ctx: CanvasRenderingContext2D
  private rnd: () => number
  private t = 0
  private dt: number
  private s: Record<keyof Pose, Spring>
  private prevFaces = new Map<string, Face>()
  private state: ImageData | null = null
  private episode: { fx: Effect; left: number; hold: number; field?: Float32Array; history: Float32Array[]; perm?: Int32Array } | null = null
  private nextGlance = 0
  private nextBlink = 0
  private blinkUntil = -1
  private lastMosh = -99
  private lastInput = 0
  private pointer: { x: number; y: number } | null = null
  private timer: number | undefined
  private visible = true
  private cleanup: (() => void)[] = []
  private dragDepth = 0

  constructor(canvas: HTMLCanvasElement, private o: Options) {
    this.canvas = canvas
    canvas.width = canvas.height = SIZE
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    // No 2D canvas (e.g. jsdom, locked-down webviews): stay inert rather than break the empty state.
    this.ok = !!ctx
    this.ctx = ctx as CanvasRenderingContext2D
    this.rnd = mulberry32(o.seed ?? 0x6d6f7368)
    this.dt = 1 / (o.fps ?? 12)
    const r = REST[o.rig]
    const sp = (k: keyof Pose, w: number) => new Spring(r[k], r[k], w)
    this.s = { lean: sp('lean', 9), bob: sp('bob', 6), faceX: sp('faceX', 16), faceZ: sp('faceZ', 14), faceSZ: sp('faceSZ', 12),
      eyeOpen: sp('eyeOpen', 60), eyeWide: sp('eyeWide', 18), hinge: sp('hinge', 7) }
    this.nextGlance = 1 + this.rnd() * 2
    this.nextBlink = 2 + this.rnd() * 3
    if (!this.ok) return
    this.render(true)
    if (!o.manual && !o.reducedMotion) this.attach()
  }

  // ------------------------------------------------------------ lifecycle
  private attach() {
    const on = <E extends Event>(t: EventTarget, ev: string, fn: (e: E) => void) => {
      const h = fn as unknown as EventListener
      t.addEventListener(ev, h, { passive: true }); this.cleanup.push(() => t.removeEventListener(ev, h))
    }
    on(window, 'pointermove', (e: PointerEvent) => { this.pointer = { x: e.clientX, y: e.clientY }; this.pointerAt = this.t; this.input() })
    on(window, 'pointerdown', (e: PointerEvent) => {
      const r = this.canvas.getBoundingClientRect()
      if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) this.poke()
      this.input()
    })
    on(window, 'dragenter', (e: DragEvent) => { if (e.dataTransfer?.types.includes('Files')) { this.dragDepth++; this.setMood('eager') } })
    on(window, 'dragleave', () => { this.dragDepth = Math.max(0, this.dragDepth - 1); if (!this.dragDepth) this.dragLeft() })
    on(window, 'drop', () => { this.dragDepth = 0; this.setMood('idle') })
    on(window, 'blur', () => { this.sleepAt = this.t + 3 })
    on(window, 'focus', () => this.input())
    on(document, 'visibilitychange', () => this.schedule())
    if (typeof IntersectionObserver === 'function') {
      const io = new IntersectionObserver(([en]) => { this.visible = en.isIntersecting; this.schedule() })
      io.observe(this.canvas)
      this.cleanup.push(() => io.disconnect())
    }
    this.schedule()
  }
  private sleepAt = Infinity
  private pointerAt = -99
  destroy() { clearTimeout(this.timer); this.cleanup.forEach((f) => f()) }
  private schedule() {
    clearTimeout(this.timer)
    if (!this.visible || document.hidden) return
    this.timer = window.setTimeout(() => { this.step(); this.schedule() }, this.dt * 1000)
  }

  // ------------------------------------------------------------ inputs
  input() {
    this.lastInput = this.t
    this.sleepAt = Infinity
    if (this.mood === 'sleep') this.wake()
  }
  setMood(m: Mood) {
    if (m === this.mood) return
    const was = this.mood
    this.mood = m
    if (m === 'eager') { // snap toward the drop zone immediately, then let the stutter repeat that motion
      this.input()
      const tr = this.o.dropTarget?.(), r = this.canvas.getBoundingClientRect()
      const side = tr ? Math.sign(tr.left + tr.width / 2 - (r.left + r.width / 2)) || -1 : -1
      this.s.faceX.v += side * 5; this.s.lean.v += side * 60; this.s.hinge.v -= 40
      this.mosh('stutter', 7)
      this.tickNow()
    }
    if (m === 'sleep') this.mosh('bloom', 14)
    if (was === 'eager' && m === 'idle') this.s.eyeWide.target = 1
  }
  /** Drive a reaction directly (gallery buttons, or app state the DOM events don't show). */
  react(ev: 'drag' | 'leave' | 'poke' | 'sleep' | 'wake') {
    if (ev === 'drag') this.setMood('eager')
    else if (ev === 'leave') { this.dragDepth = 0; this.dragLeft(); this.tickNow() }
    else if (ev === 'poke') this.poke()
    else if (ev === 'sleep') { this.setMood('sleep'); this.tickNow() }
    else { this.input(); this.tickNow() }
  }
  poke() { this.s.bob.v -= 2.2; this.s.eyeWide.v += 6; this.mosh('shuffle', 4); this.tickNow() }
  /** Reactions land on the next frame, not the next 83ms tick boundary. */
  private tickNow() { if (this.o.manual || this.o.reducedMotion || !this.visible) return; clearTimeout(this.timer); this.step(); this.schedule() }
  private dragLeft() { if (this.mood === 'eager') { this.mood = 'idle'; this.mosh('reverse', 6) } }
  private wake() { this.mood = 'idle'; this.mosh('shuffle', 3); this.s.eyeWide.v += 8 }

  // ------------------------------------------------------------ behavior
  private behave() {
    const s = this.s, rig = this.o.rig, t = this.t, R = this.rnd
    const sleepAfter = (this.o.sleepAfterMs ?? 45000) / 1000
    if (this.mood !== 'sleep' && this.mood !== 'eager' && (t - this.lastInput > sleepAfter || t > this.sleepAt)) this.setMood('sleep')
    // attend: follow the cursor anywhere in the window while it is moving; a parked
    // cursor gets ignored after 5s and the idle glances take over again.
    let gaze: [number, number] | null = null
    if (this.mood !== 'sleep' && this.pointer && !this.o.manual && t - this.pointerAt < 5) {
      const r = this.canvas.getBoundingClientRect()
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2
      const dx = this.pointer.x - cx, dy = this.pointer.y - cy, d = Math.hypot(dx, dy)
      const k = Math.max(0.65, Math.min(1, 1.15 - d / 1600)) / Math.max(d, 60) // nearer = fuller look
      gaze = [dx * k, dy * k]
      if (this.mood === 'idle') this.mood = 'attend'
    } else if (this.mood === 'attend') this.mood = 'idle'
    if (this.mood === 'eager') {
      const tr = this.o.dropTarget?.(), r = this.canvas.getBoundingClientRect()
      gaze = tr ? [Math.sign(tr.left + tr.width / 2 - (r.left + r.width / 2)) || -1, -0.2] : [-1, -0.2]
      s.eyeWide.target = 1.22
    }
    // breathing: two incommensurate sines → never a fixed period
    const breath = Math.sin(t * 1.7) * 0.6 + Math.sin(t * 0.61 + 1.3) * 0.4
    if (this.mood === 'sleep') {
      s.bob.target = rig === 'phone' ? -0.122 + breath * 0.024 : -0.03 + breath * 0.008
      s.eyeOpen.target = 0.12; s.faceZ.target = -0.08; s.faceX.target = 0
      s.lean.target = rig === 'flatline' ? 4 : rig === 'phone' ? -21 : 0
      s.hinge.target = rig === 'lid' ? 58 : rig === 'phone' ? 19 : 0
      return
    }
    s.bob.target = breath * (rig === 'phone' ? 0.065 : 0.012)
    s.hinge.target = rig === 'lid' ? -12 + (this.mood === 'eager' ? -6 : 0) : 0
    // glances (idle only): exponential inter-arrival, sometimes a big look + lean
    if (!gaze && t >= this.nextGlance) {
      const big = R() < 0.18
      const gx = (R() * 2 - 1) * (big ? 1 : 0.5), gz = (R() * 2 - 1) * 0.5
      this.glance = [gx, gz]
      this.nextGlance = t + 0.8 - Math.log(1 - R()) * 2.2
      if (big && t - this.lastMosh > 16 && R() < 0.5) this.mosh('bloom', 8)
    }
    const [gx, gz] = gaze ?? this.glance
    // Lid's face travels further across its screen: it can't lean, so the look must read from the face alone at 84px
    const range = rig === 'phone' ? [0.133, 0.228] : rig === 'flatline' ? [0.32, 0.12] : [0.4, 0.2]
    s.faceX.target = gx * range[0]
    s.faceZ.target = -gz * range[1]
    s.lean.target = rig === 'phone' ? gx * 8 + 2.75 * Math.sin(t * 1.25) : rig === 'flatline' ? gx * 5 : 0 // +lean tips the top toward +x: lean into the look
    // blinks: Poisson, 15% doubles
    if (t >= this.nextBlink) {
      this.blinkUntil = t + 0.1
      this.nextBlink = t + (R() < 0.15 ? 0.25 : 1.2 - Math.log(1 - R()) * 2.8)
    }
    s.eyeOpen.target = t < this.blinkUntil ? 0.12 : 1
  }
  private glance: [number, number] = [0, 0]

  // ------------------------------------------------------------ mosh
  mosh(fx: Effect, ticks: number) {
    if (this.o.reducedMotion) return
    if (this.episode && fx !== 'shuffle') return
    this.lastMosh = this.t
    this.episode = { fx, left: ticks, hold: fx === 'reverse' ? 0 : 2, history: [] }
    this.stats.episodes.push(`${this.t.toFixed(2)}:${fx}`)
  }

  private blockField(now: Face[]): Float32Array {
    const out = new Float32Array(NB * NB * 2)
    const offs = [[2, 2], [6, 2], [2, 6], [6, 6]]
    for (let by = 0; by < NB; by++) {
      for (let bx = 0; bx < NB; bx++) {
        let sx = 0, sy = 0, n = 0
        for (const [ox, oy] of offs) {
          const m = motionAt(now, this.prevFaces, bx * BLOCK + ox, by * BLOCK + oy)
          if (m) { sx += m[0]; sy += m[1]; n++ }
        }
        if (n >= 2) { out[(by * NB + bx) * 2] = sx / n; out[(by * NB + bx) * 2 + 1] = sy / n }
      }
    }
    return out
  }

  private predict(field: Float32Array, gain: number, skip: number) {
    const src = this.state!.data, dst = new Uint8ClampedArray(src.length)
    for (let by = 0; by < NB; by++) {
      for (let bx = 0; bx < NB; bx++) {
        const i = (by * NB + bx) * 2
        const code = (bx * 17 + by * 29 + (bx ^ by) * 7 + skip) % 23
        const vx = code < 19 ? Math.round(field[i] * gain) : 0
        const vy = code < 19 ? Math.round(field[i + 1] * gain) : 0
        for (let y = by * BLOCK; y < by * BLOCK + BLOCK; y++) {
          const sy = y + vy
          for (let x = bx * BLOCK; x < bx * BLOCK + BLOCK; x++) {
            const sx = x + vx, d = (y * SIZE + x) * 4
            if (sx < 0 || sy < 0 || sx >= SIZE || sy >= SIZE) { dst[d + 3] = 0; continue }
            const s = (sy * SIZE + sx) * 4
            dst[d] = src[s]; dst[d + 1] = src[s + 1]; dst[d + 2] = src[s + 2]; dst[d + 3] = src[s + 3]
          }
        }
      }
    }
    this.state = new ImageData(dst, SIZE, SIZE)
  }

  // ------------------------------------------------------------ tick
  step() {
    if (!this.ok) return
    const t0 = performance.now()
    this.t += this.dt
    this.stats.ticks++
    this.behave()
    for (const k in this.s) this.s[k as keyof Pose].step(this.dt)
    this.render(false)
    this.stats.tickMs.push(performance.now() - t0)
    if (this.stats.tickMs.length > 2000) this.stats.tickMs.shift()
  }

  pose(): Pose {
    const p = {} as Pose
    for (const k in this.s) p[k as keyof Pose] = this.s[k as keyof Pose].x
    return p
  }

  /** Draw the clean rig for an explicit pose (used by checks). */
  renderPose(p: Pose) {
    const faces = drawList(RIGS[this.o.rig], p, this.accent())
    paint(this.ctx, faces)
    return faces
  }
  setPrevPose(p: Pose) { this.prevFaces = new Map(drawList(RIGS[this.o.rig], p, this.accent()).map((f) => [f.name, f])) }
  pixelMotion(p: Pose, x: number, y: number) { return motionAt(drawList(RIGS[this.o.rig], p, this.accent()), this.prevFaces, x, y) }

  private accent() {
    const color = this.o.accent?.() ?? (getComputedStyle(this.canvas).getPropertyValue('--accent').trim() || '#bc2958')
    if (this.o.rig !== 'phone') return color
    // The editor uses HSL. Canvas normalizes opaque sRGB to hex for the case shading.
    this.ctx.fillStyle = color
    return this.ctx.fillStyle
  }

  private render(first: boolean) {
    const faces = drawList(RIGS[this.o.rig], this.pose(), this.accent())
    const ep = this.episode
    if (!ep || first) {
      paint(this.ctx, faces)
      this.state = null
    } else {
      if (!this.state) this.state = this.ctx.getImageData(0, 0, SIZE, SIZE) // last shown frame = reference
      if (ep.left > 0) {
        let field = this.blockField(faces)
        if (ep.fx === 'stutter') { // repeat one P-frame: the strongest motion seen so far in the episode
          const energy = (f: Float32Array) => f.reduce((a, v) => a + v * v, 0)
          if (!ep.field || energy(field) > energy(ep.field)) ep.field = field
          field = ep.field
        }
        if (ep.fx === 'shuffle') {
          // shuffle: a scattered third of the blocks predict from a neighbouring block (±1 block)
          if (!ep.perm) { ep.perm = new Int32Array(NB * NB * 2); for (let i = 0; i < NB * NB; i++) { const on = this.rnd() < 0.33; ep.perm[i * 2] = on ? Math.round(this.rnd() * 2 - 1) : 0; ep.perm[i * 2 + 1] = on ? Math.round(this.rnd() * 2 - 1) : 0 } }
          const f2 = new Float32Array(field.length)
          for (let i = 0; i < NB * NB; i++) {
            f2[i * 2] = ep.perm[i * 2] * BLOCK * 0.5 + field[i * 2]
            f2[i * 2 + 1] = ep.perm[i * 2 + 1] * BLOCK * 0.5 + field[i * 2 + 1]
          }
          field = f2
        }
        if (ep.fx === 'reverse') for (let i = 0; i < field.length; i++) field[i] = -field[i] // rewind: play the motion backwards
        ep.history.push(field)
        this.predict(field, ep.fx === 'bloom' ? 1.5 : ep.fx === 'stutter' ? 1.8 : 1.2, ep.history.length * 3)
        ep.left--
        this.stats.moshTicks++
      } else if (ep.hold > 0) {
        ep.hold--
      } else {
        this.episode = null
        paint(this.ctx, faces) // hard keyframe refresh, no fade
        this.state = null
        this.prevFaces = new Map(faces.map((f) => [f.name, f]))
        this.stats.drawn++
        return
      }
      this.ctx.putImageData(this.state!, 0, 0)
    }
    this.prevFaces = new Map(faces.map((f) => [f.name, f]))
    this.stats.drawn++
  }
}
