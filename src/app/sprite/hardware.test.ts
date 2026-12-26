import { describe, expect, it } from 'vitest'
import { batteryEvidence, decide, isPhone } from './hardware'

// [renderer string, true form factor]. Two strings were captured on a hybrid Intel + RTX 5060 Max-Q laptop:
// Chrome's real GPU string and WebKitGTK's masked one (the desktop app's Linux webview).
const laptops = [
  'ANGLE (Intel, Mesa Intel(R) Graphics (RPL-S), OpenGL ES 3.2)',
  'ANGLE (Intel, Intel(R) UHD Graphics 620 (0x00005917) Direct3D11 vs_5_0 ps_5_0, D3D11)',
  'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x00009A49) Direct3D11 vs_5_0 ps_5_0, D3D11)',
  'ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Laptop GPU (0x000028A0) Direct3D11 vs_5_0 ps_5_0, D3D11)',
  'NVIDIA GeForce RTX 5060 Laptop GPU/PCIe/SSE2',
  'ANGLE (NVIDIA, NVIDIA GeForce GTX 1050 Ti with Max-Q Design (0x00001C8C) Direct3D11 vs_5_0 ps_5_0, D3D11)',
  'ANGLE (AMD, AMD Radeon(TM) Graphics (0x00001681) Direct3D11 vs_5_0 ps_5_0, D3D11)',
  'ANGLE (AMD, AMD Radeon 780M Graphics (0x000015BF) Direct3D11 vs_5_0 ps_5_0, D3D11)',
  'AMD Radeon Graphics (radeonsi, rembrandt, LLVM 17.0.6, DRM 3.57, 6.8.0)',
  'ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)',
  'AMD Radeon Pro 5500M OpenGL Engine',
]
const desktops = [
  'ANGLE (NVIDIA, NVIDIA GeForce RTX 3080 (0x00002206) Direct3D11 vs_5_0 ps_5_0, D3D11)',
  'NVIDIA GeForce RTX 4090/PCIe/SSE2',
  'ANGLE (AMD, AMD Radeon RX 6800 XT (0x000073BF) Direct3D11 vs_5_0 ps_5_0, D3D11)',
  'AMD Radeon RX 7900 XTX (radeonsi, navi31, LLVM 17.0.6, DRM 3.54, 6.5.0)',
  'ANGLE (Intel, Intel(R) Arc(TM) A770 Graphics (0x000056A0) Direct3D11 vs_5_0 ps_5_0, D3D11)',
  'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)',
]

describe('mascot hardware choice', () => {
  it('keeps Pocket on phones across rotation, even with a remembered battery', () => {
    for (const userAgent of ['iPhone', 'Android 14 Mobile', 'generic touch browser']) {
      const nav = { userAgent, maxTouchPoints: 5 }
      expect(isPhone(nav, { width: 390, height: 844 }, true)).toBe(true)
      expect(isPhone(nav, { width: 844, height: 390 }, true)).toBe(true)
    }
    expect(decide({ phone: true, sticky: true }).rig).toBe('phone')
    expect(decide({ override: 'flatline', phone: true }).rig).toBe('flatline')
    expect(decide({ native: 'laptop', phone: true }).rig).toBe('lid')
    expect(isPhone({ userAgent: 'iPhone', maxTouchPoints: 0 }, { width: 390, height: 844 }, true)).toBe(true)
  })

  it('leaves tablets and desktop browsers on their existing rigs', () => {
    const tablet = { width: 768, height: 1024 }
    for (const userAgent of ['iPad Mobile', 'Macintosh', 'Android 14']) {
      expect(isPhone({ userAgent, maxTouchPoints: 5 }, tablet, true)).toBe(false)
    }
    expect(isPhone({ userAgent: 'desktop', maxTouchPoints: 0 }, { width: 390, height: 844 }, false)).toBe(false)
  })

  it.each(laptops)('laptop GPU → Lid: %s', (gpu) => expect(decide({ gpu }).rig).toBe('lid'))
  it.each(desktops)('desktop GPU → Flatline: %s', (gpu) => expect(decide({ gpu }).rig).toBe('flatline'))

  it('documents the GPU-only misses the native check exists for', () => {
    expect(decide({ gpu: 'ANGLE (Intel, Intel(R) UHD Graphics 770 (0x00004680) Direct3D11 vs_5_0 ps_5_0, D3D11)' }).rig).toBe('lid') // iGPU desktop
    expect(decide({ gpu: 'Apple GPU' }).rig).toBe('flatline') // WebKit mask off a Mac carries no evidence
    expect(decide({ gpu: 'Apple GPU', isMac: true }).rig).toBe('lid')
    expect(decide({ native: 'desktop', gpu: 'Apple M2 Pro' }).rig).toBe('flatline') // Mac mini via the OS
  })

  it('treats any sign of a system battery as decisive, and a full battery on AC as unknown', () => {
    expect(batteryEvidence({ charging: true, level: 1, chargingTime: 0, dischargingTime: Infinity })).toBeNull()
    expect(batteryEvidence({ charging: false, level: 0.71, chargingTime: Infinity, dischargingTime: 9000 })).toBe(true)
    expect(batteryEvidence({ charging: true, level: 0.92, chargingTime: 898, dischargingTime: Infinity })).toBe(true)
    expect(decide({ battery: true, gpu: 'NVIDIA GeForce RTX 4090/PCIe/SSE2' }).rig).toBe('lid')
    expect(decide({ sticky: true }).rig).toBe('lid')
  })

  it('lets an override and the OS answer win over evidence', () => {
    expect(decide({ override: 'flatline', battery: true }).rig).toBe('flatline')
    expect(decide({ native: 'laptop', gpu: 'NVIDIA GeForce RTX 4090/PCIe/SSE2' }).rig).toBe('lid')
  })
})
