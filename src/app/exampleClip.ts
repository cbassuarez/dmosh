// Browsers without an H.264 decoder (Chromium builds without proprietary codecs,
// such as stock CEF) get the VP9 copy that sits beside each example MP4.
// scripts/make-webm-fallbacks.mjs makes those copies.
export function exampleClip(path: string) {
  const probe = document.createElement('video')
  const h264 = probe.canPlayType('video/mp4; codecs="avc1.64001F"')
  return !h264 && probe.canPlayType('video/webm; codecs="vp9"') ? path.replace(/\.mp4$/, '.webm') : path
}
