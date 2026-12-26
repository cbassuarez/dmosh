// Pick the mascot for the machine: Pocket on phones, Lid on laptops, Flatline on desktops.
//
// Desktop app: ask the OS (src-tauri/src/form_factor.rs) — chassis type / internal battery.
// Web: there is no "is this a laptop" API, so weigh evidence, strongest first:
//   1. Battery Status API (Chromium): any sign of a system battery — not full, discharging,
//      or a finite charge/discharge time — is decisive, and is remembered (sticky) so a
//      laptop seen once on battery stays a laptop even when later plugged in at 100%.
//   2. GPU renderer string: laptop-variant discrete GPU (Laptop GPU / Max-Q / Mobile) is
//      strong; an integrated GPU leans laptop (Intel-iGPU desktops, Mac minis exist);
//      a desktop discrete GPU leans desktop.
//   3. Touch on a desktop-class OS leans laptop (convertibles).
// An explicit override always wins: localStorage['dmosh.sprite'] = 'lid' | 'flatline' | 'phone'.
import type { RigName } from './engine'

export interface RigChoice { rig: RigName; reason: string; evidence: string[] }
export type FormFactor = 'laptop' | 'desktop' | 'unknown'

const LAPTOP_DGPU = /\b(laptop gpu|max-q|mobile|notebook)\b|\b(rtx|gtx|mx)\s?\d{3,4}m\b|\bradeon\b.*\b\d{3,4}m\b/i
// Intel: everything that isn't Arc is integrated ("Mesa Intel(R) Graphics (RPL-S)" has no UHD/Iris/Xe in it).
const INTEGRATED = /\bintel\b(?!.*\barc\b)|\bapple\s+(m\d|gpu)\b|\bradeon(\(tm\))?\s+(\d{3}m\s+)?graphics\b|\bvega\s+\d+\s+graphics\b|\bradeon\s+vega\b(?!\s+(56|64|frontier))|\badreno\b|\bmali\b|\bpowervr\b/i
const DISCRETE = /\b(nvidia|geforce|quadro|titan|radeon\s+(rx|pro|vii)|arc(\(tm\))?\s+[ab]\d+|firepro)\b/i
const SOFTWARE = /swiftshader|llvmpipe|softpipe|microsoft basic render/i
// WebKit masks the renderer as "Apple GPU" everywhere — including WebKitGTK on Linux PCs
// (measured: the desktop app's webview on an Intel+NVIDIA laptop says "Apple GPU").
const MASKED = /^apple gpu$/i

export function gpuEvidence(renderer: string | null, isMac = false): { score: number; note: string } {
  if (!renderer) return { score: 0, note: 'no GPU string' }
  if (SOFTWARE.test(renderer)) return { score: 0, note: 'software renderer' }
  if (MASKED.test(renderer.trim())) return isMac ? { score: 1, note: 'masked GPU on a Mac (most are portable)' } : { score: 0, note: 'masked GPU string' }
  if (LAPTOP_DGPU.test(renderer)) return { score: 3, note: 'laptop-variant GPU' }
  if (INTEGRATED.test(renderer)) return { score: 1, note: 'integrated GPU' }
  if (DISCRETE.test(renderer)) return { score: -2, note: 'desktop discrete GPU' }
  return { score: 0, note: 'unrecognised GPU' }
}

export interface BatteryLike { charging: boolean; level: number; chargingTime: number; dischargingTime: number }
/** true = a system battery is evidently present; null = can't tell (desktops look like a full laptop on AC). */
export function batteryEvidence(b: BatteryLike | null): boolean | null {
  if (!b) return null
  if (!b.charging || b.level < 0.999 || Number.isFinite(b.dischargingTime) || (b.chargingTime > 0 && Number.isFinite(b.chargingTime))) return true
  return null
}

// The screen's short edge is stable across rotation and split-screen resizing.
// A narrow browser window by itself doesn't make a laptop a phone.
export function isPhone(nav: Pick<Navigator, 'maxTouchPoints' | 'userAgent'> & { userAgentData?: { mobile: boolean } },
  size: Pick<Screen, 'width' | 'height'>, coarse: boolean): boolean {
  // Some WebKit views report zero touch points even with a coarse pointer.
  if ((!coarse && !nav.maxTouchPoints) || /iPad|Tablet/i.test(nav.userAgent)) return false
  if (/iPhone|iPod|Android.+Mobile/i.test(nav.userAgent) || nav.userAgentData?.mobile) return true
  const shortEdge = Math.min(size.width, size.height)
  return coarse && shortEdge > 0 && shortEdge < 600
}

export function decide(e: { override?: string | null; phone?: boolean; sticky?: boolean; battery?: boolean | null; gpu?: string | null; touch?: boolean; native?: FormFactor; isMac?: boolean }): RigChoice {
  const ev: string[] = []
  if (e.override === 'lid' || e.override === 'flatline' || e.override === 'phone') return { rig: e.override, reason: 'override', evidence: ['override'] }
  if (e.native === 'laptop' || e.native === 'desktop') return { rig: e.native === 'laptop' ? 'lid' : 'flatline', reason: `OS reports ${e.native}`, evidence: [`native:${e.native}`] }
  if (e.phone) return { rig: 'phone', reason: 'phone browser', evidence: ['phone'] }
  if (e.sticky) return { rig: 'lid', reason: 'battery seen before', evidence: ['sticky battery'] }
  if (e.battery) return { rig: 'lid', reason: 'system battery', evidence: ['battery'] }
  let score = 0
  const g = gpuEvidence(e.gpu ?? null, e.isMac); score += g.score; ev.push(`${g.note} (${g.score >= 0 ? '+' : ''}${g.score})`)
  if (e.touch) { score += 1; ev.push('touch on desktop OS (+1)') }
  return score >= 1 ? { rig: 'lid', reason: g.note, evidence: ev } : { rig: 'flatline', reason: score < 0 ? g.note : 'no laptop evidence', evidence: ev }
}

export function gpuRenderer(): string | null {
  try {
    const c = document.createElement('canvas')
    const gl = (c.getContext('webgl2') ?? c.getContext('webgl')) as WebGLRenderingContext | null
    if (!gl) return null
    const ext = gl.getExtension('WEBGL_debug_renderer_info')
    const r = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER))
    gl.getExtension('WEBGL_lose_context')?.loseContext() // don't hold a GL context for a canvas2d sprite
    return r
  } catch { return null }
}

const store = {
  get: (k: string) => { try { return localStorage.getItem(k) } catch { return null } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v) } catch { /* ignore */ } },
}

/** Resolves once; never swaps the character mid-session. Late battery evidence is saved for next time. */
export async function chooseRig(native?: () => Promise<FormFactor>): Promise<RigChoice> {
  const override = store.get('dmosh.sprite')
  if (!native && isPhone(navigator, window.screen, !!window.matchMedia?.('(pointer: coarse)').matches)) {
    return decide({ override, phone: true })
  }
  let nat: FormFactor | undefined
  if (!override && native) { try { nat = await native() } catch { nat = undefined } }
  const sticky = store.get('dmosh.sprite.battery') === '1'
  let battery: boolean | null = null
  const nav = navigator as Navigator & { getBattery?: () => Promise<BatteryLike & EventTarget> }
  if (!override && !nat && !sticky && nav.getBattery) {
    try {
      const b = await nav.getBattery()
      battery = batteryEvidence(b)
      if (battery) store.set('dmosh.sprite.battery', '1')
      else for (const ev of ['chargingchange', 'levelchange', 'dischargingtimechange']) {
        b.addEventListener(ev, () => { if (batteryEvidence(b)) store.set('dmosh.sprite.battery', '1') })
      }
    } catch { /* blocked by permissions policy etc. */ }
  }
  const touch = navigator.maxTouchPoints > 0 && typeof matchMedia === 'function' && matchMedia('(any-hover: hover)').matches
  const isMac = /Mac/.test(navigator.platform) || /Mac OS X/.test(navigator.userAgent) && !/Mobile/.test(navigator.userAgent)
  return decide({ override, native: nat, sticky, battery, gpu: override || nat || sticky || battery ? null : gpuRenderer(), touch, isMac })
}
