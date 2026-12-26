// Use only the two files published with the guide. No URL or options from a
// shared link are passed through to fetch or to the renderer.
async function readClip(name: 'clip-a.mp4' | 'clip-b.mp4', signal: AbortSignal): Promise<File> {
  const response = await fetch(`/datamosh-transition/${name}`, { mode: 'same-origin', redirect: 'error', signal })
  if (!response.ok) throw new Error(`Could not load ${name} (HTTP ${response.status})`)
  const bytes = await response.arrayBuffer()
  // These examples start with an MP4 file type box. A static host may return
  // its HTML fallback with a 200 status when a clip is missing.
  if (bytes.byteLength <= 8 || new DataView(bytes).getUint32(4) !== 0x66747970) {
    throw new Error(`Expected MP4 data for ${name}`)
  }
  return new File([bytes], name, { type: 'video/mp4' })
}

export function loadTransitionExample(signal: AbortSignal) {
  return Promise.all([readClip('clip-a.mp4', signal), readClip('clip-b.mp4', signal)])
}
