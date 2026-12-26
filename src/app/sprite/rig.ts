// Planar-part renderer that mirrors blender/build_sprite.py exactly: same boxes,
// same hierarchy, same orthographic cameras. Every visible box face is a rounded
// rect in its own plane; an orthographic projection of a plane is affine, so a
// face is drawn with one ctx.setTransform and its true motion is analytic.

export type Vec3 = [number, number, number]
type M = number[] // 3x4 row-major affine: [r00 r01 r02 tx, r10 .. ty, r20 .. tz]

export const SIZE = 168

const mul = (a: M, b: M): M => {
  const o = new Array(12)
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4; c++) {
      o[r * 4 + c] = a[r * 4] * b[c] + a[r * 4 + 1] * b[4 + c] + a[r * 4 + 2] * b[8 + c] + (c === 3 ? a[r * 4 + 3] : 0)
    }
  }
  return o
}
// Blender object basis: T * Rz * Ry * Rx * S (Euler XYZ)
const trs = (loc: Vec3 = [0, 0, 0], rot: Vec3 = [0, 0, 0], scl: Vec3 = [1, 1, 1]): M => {
  const [x, y, z] = rot
  const cx = Math.cos(x), sx = Math.sin(x), cy = Math.cos(y), sy = Math.sin(y), cz = Math.cos(z), sz = Math.sin(z)
  const r = [
    cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx,
    sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx,
    -sy, cy * sx, cy * cx,
  ]
  return [
    r[0] * scl[0], r[1] * scl[1], r[2] * scl[2], loc[0],
    r[3] * scl[0], r[4] * scl[1], r[5] * scl[2], loc[1],
    r[6] * scl[0], r[7] * scl[1], r[8] * scl[2], loc[2],
  ]
}
const apply = (m: M, p: Vec3): Vec3 => [
  m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3],
  m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7],
  m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11],
]
const dir = (m: M, v: Vec3): Vec3 => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[4] * v[0] + m[5] * v[1] + m[6] * v[2], m[8] * v[0] + m[9] * v[1] + m[10] * v[2]]
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const norm = (a: Vec3): Vec3 => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l] }
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]

export interface Camera { right: Vec3; up: Vec3; fwd: Vec3; target: Vec3; k: number }
export function camera(yawDeg: number, pitchDeg: number, scale: number, target: Vec3): Camera {
  const y = yawDeg * Math.PI / 180, p = pitchDeg * Math.PI / 180
  const pos: Vec3 = [Math.sin(y) * Math.cos(p), -Math.cos(y) * Math.cos(p), Math.sin(p)]
  const fwd = norm([-pos[0], -pos[1], -pos[2]])
  const right = norm(cross(fwd, [0, 0, 1]))
  const up = cross(right, fwd)
  return { right, up, fwd, target, k: SIZE / scale }
}

/** Fill: a literal sRGB color, 'accent', or 'body' (3-tone toon by world normal, as in Blender). */
export type Fill = string
/** only: faces this part may ever show, as `${axis}${sign}` (e.g. '1-' = front −Y, '2+' = top). */
export interface BoxSpec { name: string; size: Vec3; loc: Vec3; fill: Fill; bevel?: number; only?: string[] }
export interface Face {
  name: string
  color: string
  depth: number
  radius: number
  rpx: number
  w: number
  h: number
  /** screen = A·(u,v,1); [a,b,c,d,e,f] in canvas setTransform order */
  A: [number, number, number, number, number, number]
  /** same plane basis, translated to the outer (visible) surface; motion is read here */
  Aout: [number, number, number, number, number, number]
}

const BODY = { top: '#71717a', lit: '#52525b', dark: '#3f3f46' }

export function facesOf(box: BoxSpec, world: M, cam: Camera, accent: string): Face[] {
  const out: Face[] = []
  const m = mul(world, trs(box.loc))
  const [sx, sy, sz] = box.size
  const axes: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
  for (let k = 0; k < 3; k++) {
    for (const sign of [-1, 1]) {
      const n = norm(dir(m, axes[k].map((v) => v * sign) as Vec3))
      if (dot(n, cam.fwd) > -1e-3) continue // back-facing or edge-on
      if (box.only && !box.only.includes(`${k}${sign > 0 ? '+' : '-'}`)) continue
      const i = (k + 1) % 3, j = (k + 2) % 3
      // Bevelled box = inner box swept by a sphere of radius r (exact silhouette at any angle).
      const r = Math.min(box.bevel ?? 0, sx / 2, sy / 2, sz / 2) * 0.999
      const half = [sx / 2 - r, sy / 2 - r, sz / 2 - r]
      const c: Vec3 = [0, 0, 0]; c[k] = sign * half[k]
      const eu: Vec3 = [0, 0, 0]; eu[i] = 1
      const ev: Vec3 = [0, 0, 0]; ev[j] = 1
      const P0 = apply(m, c), Pu = apply(m, [c[0] + eu[0], c[1] + eu[1], c[2] + eu[2]]), Pv = apply(m, [c[0] + ev[0], c[1] + ev[1], c[2] + ev[2]])
      const s0 = project(cam, P0), su = project(cam, Pu), sv = project(cam, Pv)
      const co: Vec3 = [0, 0, 0]; co[k] = sign * (half[k] + r) // visible surface plane, for motion
      const so = project(cam, apply(m, co))
      let color = box.fill
      if (box.fill === 'accent') color = accent
      else if (box.fill === 'body') color = n[2] > 0.6 ? BODY.top : n[1] < -0.5 ? BODY.lit : BODY.dark
      const w = Math.max(0.001, 2 * half[i]), h = Math.max(0.001, 2 * half[j])
      const det = Math.abs(m[0] * (m[5] * m[10] - m[6] * m[9]) - m[1] * (m[4] * m[10] - m[6] * m[8]) + m[2] * (m[4] * m[9] - m[5] * m[8]))
      out.push({
        name: `${box.name}:${k}${sign > 0 ? '+' : '-'}`, color, w, h,
        radius: r, rpx: r * Math.cbrt(det) * cam.k,
        depth: dot([P0[0] - cam.target[0], P0[1] - cam.target[1], P0[2] - cam.target[2]], cam.fwd),
        A: [su[0] - s0[0], su[1] - s0[1], sv[0] - s0[0], sv[1] - s0[1], s0[0], s0[1]],
        Aout: [su[0] - s0[0], su[1] - s0[1], sv[0] - s0[0], sv[1] - s0[1], so[0], so[1]],
      })
    }
  }
  return out.sort((a, b) => b.depth - a.depth) // within one convex box only
}

export function project(cam: Camera, P: Vec3): [number, number] {
  const d: Vec3 = [P[0] - cam.target[0], P[1] - cam.target[1], P[2] - cam.target[2]]
  return [SIZE / 2 + dot(d, cam.right) * cam.k, SIZE / 2 - dot(d, cam.up) * cam.k]
}

// ------------------------------------------------------------------ rigs
export interface Pose { lean: number; bob: number; faceX: number; faceZ: number; faceSZ: number; eyeOpen: number; eyeWide: number; hinge: number }
export const REST: Record<keyof typeof RIGS, Pose> = {
  phone: { lean: 0, bob: 0, faceX: 0, faceZ: 0, faceSZ: 1, eyeOpen: 1, eyeWide: 1, hinge: 0 },
  flatline: { lean: 0, bob: 0, faceX: 0, faceZ: 0, faceSZ: 1, eyeOpen: 1, eyeWide: 1, hinge: 0 },
  lid: { lean: 0, bob: 0, faceX: 0, faceZ: 0, faceSZ: 1, eyeOpen: 1, eyeWide: 1, hinge: -12 },
}
const rad = (d: number) => d * Math.PI / 180

export interface Rig { cam: Camera; faces(p: Pose, accent: string): Face[] }

const flatCam = camera(0, 0, 2.6, [0, 0, 0.05])
const flatline: Rig = {
  cam: flatCam,
  faces(p, accent) {
    const rig = trs([0, 0, -0.85 + p.bob], [0, rad(p.lean), 0])
    const body = mul(rig, trs([0, 0, 0.85]))
    const face = mul(body, trs([p.faceX, -0.1, 0.2 + p.faceZ]))
    const eye = (x: number) => mul(face, trs([x, 0, 0.1], [0, 0, 0], [p.eyeWide, 1, p.eyeOpen * p.eyeWide]))
    const f = (b: BoxSpec, m: M) => facesOf({ ...b, loc: [0, 0, 0] }, mul(m, trs(b.loc)), flatCam, accent)
    const FRONT = ['1-']
    return [
      ...f({ name: 'neck', size: [0.2, 0.08, 0.3], loc: [0, 0.02, -0.62], fill: 'accent' }, body),
      ...f({ name: 'base', size: [0.9, 0.08, 0.1], loc: [0, 0.02, -0.8], fill: '#52525b', bevel: 0.04 }, body),
      ...f({ name: 'frame', size: [1.9, 0.1, 1.35], loc: [0, 0, 0.2], fill: 'accent', bevel: 0.2 }, body),
      ...f({ name: 'screen', size: [1.6, 0.1, 1.05], loc: [0, -0.02, 0.2], fill: '#121214', bevel: 0.12, only: FRONT }, body),
      ...f({ name: 'eyeL', size: [0.18, 0.04, 0.28], loc: [0, 0, 0], fill: '#e5e5e5', bevel: 0.05, only: FRONT }, eye(-0.28)),
      ...f({ name: 'eyeR', size: [0.18, 0.04, 0.28], loc: [0, 0, 0], fill: '#e5e5e5', bevel: 0.05, only: FRONT }, eye(0.28)),
      ...f({ name: 'mouth', size: [0.34, 0.04, 0.07], loc: [0, 0, -0.2], fill: '#a1a1aa', bevel: 0.03, only: FRONT }, face),
    ]
  },
}

const lidCam = camera(-28, 22, 3.0, [0, 0.05, 0.35])
const lid: Rig = {
  cam: lidCam,
  faces(p, accent) {
    const f = (b: BoxSpec, m: M) => facesOf({ ...b, loc: [0, 0, 0] }, mul(m, trs(b.loc)), lidCam, accent)
    const base = trs([0, 0, 0])
    // breathing: the lid rocks on its hinge and the face floats a little
    const hinge = trs([0, 0.62, 0.06], [rad(p.hinge + p.bob * 60), 0, 0])
    const face = mul(hinge, trs([p.faceX, -0.08, 0.68 + p.faceZ + p.bob * 0.6], [0, 0, 0], [1, 1, p.faceSZ]))
    const eye = (x: number) => mul(face, trs([x, 0, 0.1], [0, 0, 0], [p.eyeWide, 1, p.eyeOpen * p.eyeWide]))
    const FRONT = ['1-'], TOP = ['2+']
    return [
      ...f({ name: 'base', size: [1.9, 1.3, 0.12], loc: [0, 0, 0], fill: 'body', bevel: 0.05 }, base),
      ...f({ name: 'keys', size: [1.6, 0.7, 0.02], loc: [0, -0.02, 0.07], fill: '#1f1f23', only: TOP }, base),
      ...f({ name: 'pad', size: [0.5, 0.3, 0.02], loc: [0, -0.48, 0.07], fill: '#27272a', only: TOP }, base),
      ...f({ name: 'led', size: [0.1, 0.03, 0.04], loc: [0.78, -0.66, 0.02], fill: 'accent', only: FRONT }, base),
      ...f({ name: 'lidback', size: [1.9, 0.08, 1.3], loc: [0, 0.02, 0.65], fill: 'accent', bevel: 0.05 }, hinge),
      ...f({ name: 'screen', size: [1.66, 0.04, 1.08], loc: [0, -0.04, 0.66], fill: '#121214', bevel: 0.04, only: FRONT }, hinge),
      ...f({ name: 'eyeL', size: [0.17, 0.03, 0.26], loc: [0, 0, 0], fill: '#e5e5e5', bevel: 0.04, only: FRONT }, eye(-0.27)),
      ...f({ name: 'eyeR', size: [0.17, 0.03, 0.26], loc: [0, 0, 0], fill: '#e5e5e5', bevel: 0.04, only: FRONT }, eye(0.27)),
      ...f({ name: 'mouth', size: [0.32, 0.03, 0.07], loc: [0, 0, -0.2], fill: '#a1a1aa', bevel: 0.03, only: FRONT }, face),
    ]
  },
}

// Pocket uses the same camera model and articulated face as the other two rigs.
const phoneCam = camera(-20, 9, 2.53, [0, 0, 0])
const phone: Rig = {
  cam: phoneCam,
  faces(p, accent) {
    const flick = Math.min(1, Math.max(0, (p.eyeWide - 1) * 4))
    const body = trs([0.002 * p.lean, 0, p.bob], [
      rad(3 - p.hinge - 10 * p.faceZ), rad(8 + p.lean + 12 * p.bob), rad(8 + p.faceX * 24),
    ])
    const face = mul(body, trs([p.faceX, -0.157, 0.062 + p.faceZ + 0.14 * p.bob]))
    const rgb = parseInt(accent.slice(1), 16)
    const tint = (v: number) => {
      const tone = (c: number) => Math.round(v > 0 ? c + v * (255 - c) : c * (1 + v))
      return 'rgb(' + [tone(rgb >> 16), tone((rgb >> 8) & 255), tone(rgb & 255)].join(',') + ')'
    }
    // Parallel slices with different corner radii form the rounded case.
    const layer = (name: string, width: number, height: number, depth: number, x: number, z: number, fill: string, radius: number, m = body) =>
      facesOf({ name, size: [width, radius * 2 + 0.001, height], loc: [x, -depth, z], fill, bevel: radius, only: ['1-'] }, m, phoneCam, accent)
    const key = (name: string, z: number) => [
      ...layer(name + 'base', 0.081, 0.19, 0, -0.557, z, tint(-0.53), 0.022),
      ...layer(name, 0.045, 0.17, -0.01, -0.58, z + 0.008, tint(0.28), 0.021),
    ]
    const eye = (x: number, name: string) => layer(name, 0.129 * p.eyeWide, 0.227 * p.eyeOpen * p.eyeWide,
      0.014, x, 0.048, '#f3f3f1', Math.min(0.039, 0.107 * p.eyeOpen), face)
    const smile = (side: number) => layer('smile' + side, 0.148, 0.046, 0, 0, 0, '#b6b6bf', 0.02,
      mul(face, trs([side * 0.061, 0.001, -0.17 + 0.008 * flick], [0, rad(-side * (6 + 11 * flick)), 0])))
    return [
      ...layer('case-back', 1.11, 1.9, -0.108, 0, 0, tint(-0.6), 0.191),
      ...layer('case-wall', 1.12, 1.91, -0.061, 0, 0, tint(-0.48), 0.19),
      ...layer('case-flank', 1.12, 1.91, -0.013, 0, 0, tint(-0.44), 0.19),
      ...layer('case-lip', 1.12, 1.91, 0.061, 0, 0, tint(-0.29), 0.19),
      ...key('louder', 0.325), ...key('quieter', 0.081),
      ...layer('power', 0.084, 0.299, 0.012, 0.547, 0.18, tint(-0.28), 0.027),
      ...layer('rim', 1.119, 1.907, 0.091, 0, 0.006, tint(0.31), 0.19),
      ...layer('case', 1.113, 1.895, 0.099, 0, -0.001, 'accent', 0.186),
      ...layer('edge', 0.969, 1.753, 0.102, 0, -0.003, tint(-0.25), 0.134),
      ...layer('screen', 0.946, 1.73, 0.108, 0, -0.002, '#101014', 0.128),
      ...layer('speaker', 0.226, 0.039, 0.11, -0.008, 0.753, '#60616b', 0.019),
      ...layer('lens', 0.053, 0.053, 0.11, 0.17, 0.751, '#404149', 0.026),
      ...layer('lens-glint', 0.019, 0.018, 0.111, 0.179, 0.76, '#9798a1', 0.009),
      ...layer('home', 0.34, 0.035, 0.114, 0, -0.754, tint(-0.08), 0.016),
      ...eye(-0.175, 'eyeL'), ...eye(0.175, 'eyeR'),
      ...smile(-1), ...smile(1),
    ]
  },
}
export const RIGS = { flatline, lid, phone }

/** Faces sorted far→near (painter's order). Names are stable across poses. */
export function drawList(rig: Rig, p: Pose, accent: string): Face[] {
  // Parts are listed in explicit layer order (back to front). Sorting stacked, nearly
  // coplanar parts by face-centre depth hid an eye behind the screen when the face slid sideways.
  return rig.faces(p, accent)
}

export function paint(ctx: CanvasRenderingContext2D, faces: Face[]) {
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, SIZE, SIZE)
  for (const f of faces) {
    ctx.fillStyle = ctx.strokeStyle = f.color
    ctx.beginPath()
    for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const [x, y] = tx(f.A, u * f.w / 2, v * f.h / 2)
      ctx.lineTo(x, y)
    }
    ctx.closePath()
    ctx.fill()
    if (f.rpx > 0.05) { ctx.lineJoin = 'round'; ctx.lineWidth = 2 * f.rpx; ctx.stroke() }
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0)
}

const inv = (A: Face['A']) => {
  const [a, b, c, d, e, f] = A
  const det = a * d - b * c
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det] as Face['A']
}
function distToQuad(f: Face, x: number, y: number) {
  const pts = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => tx(f.A, u * f.w / 2, v * f.h / 2))
  let best = Infinity
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % 4]
    const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy || 1
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L))
    best = Math.min(best, Math.hypot(x - ax - t * dx, y - ay - t * dy))
  }
  return best
}
const tx = (A: Face['A'], x: number, y: number): [number, number] => [A[0] * x + A[2] * y + A[4], A[1] * x + A[3] * y + A[5]]

/**
 * Analytic motion at screen point (x,y): find the topmost face covering it now,
 * map back to that face's (u,v), and forward through the previous pose's affine.
 * Returns [dx,dy] = previous position − current position (rows down), or null.
 */
export function motionAt(now: Face[], prev: Map<string, Face>, x: number, y: number): [number, number] | null {
  for (let i = now.length - 1; i >= 0; i--) {
    const f = now[i]
    const [u, v] = tx(inv(f.A), x, y)
    if (Math.abs(u) > f.w / 2 || Math.abs(v) > f.h / 2) {
      // outside the inner quad: hit only if within the painted round stroke (screen space)
      if (f.rpx <= 0.05 || distToQuad(f, x, y) > f.rpx) continue
    }
    const fp = prev.get(f.name)
    if (!fp) return [0, 0]
    const [uo, vo] = tx(inv(f.Aout), x, y)
    const [px, py] = tx(fp.Aout, uo, vo)
    return [px - x, py - y]
  }
  return null
}
