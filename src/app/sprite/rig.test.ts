import { describe, expect, it } from 'vitest'
import { REST, RIGS, drawList, motionAt } from './rig'

const faces = (rig: keyof typeof RIGS, p = {}) => drawList(RIGS[rig], { ...REST[rig], ...p }, '#bc2958')
const byName = (fs: ReturnType<typeof faces>) => new Map(fs.map((f) => [f.name, f]))
// centre of a face in screen space
const centre = (f: ReturnType<typeof faces>[number]) => [f.A[4], f.A[5]] as const

describe('sprite rig', () => {
  it('draws both eyes in front of the screen at every gaze (layer order, not depth sort)', () => {
    for (const rig of ['flatline', 'lid', 'phone'] as const) {
      const range = rig === 'phone' ? 0.133 : 0.4
      for (const faceX of [-range, 0, range]) {
        const names = faces(rig, { faceX }).map((f) => f.name.split(':')[0])
        expect(names).toContain('screen')
        expect(names.indexOf('eyeL')).toBeGreaterThan(names.lastIndexOf('screen'))
        expect(names.indexOf('eyeR')).toBeGreaterThan(names.lastIndexOf('screen'))
      }
    }
  })

  it('reports a face slide as exactly the motion that happened', () => {
    const prev = byName(faces('flatline', { faceX: 0 }))
    const now = faces('flatline', { faceX: 0.2 })
    const eye = now.find((f) => f.name.startsWith('eyeL'))!
    const [x, y] = centre(eye)
    const m = motionAt(now, prev, x, y)!
    const dx = prev.get(eye.name)!.A[4] - x
    expect(m[0]).toBeCloseTo(dx, 6)
    expect(m[1]).toBeCloseTo(0, 6)
  })

  it('keeps the lid hinge still when only the face moves (Lid looks without leaning)', () => {
    const a = byName(faces('lid', { faceX: -0.4 })), b = byName(faces('lid', { faceX: 0.4 }))
    const lid = [...a.keys()].filter((k) => k.startsWith('lidback'))
    expect(lid.length).toBeGreaterThan(0)
    for (const k of lid) expect(b.get(k)!.A).toEqual(a.get(k)!.A)
  })
})
