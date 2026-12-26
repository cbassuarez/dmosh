// The encoder also produces an unmodified reference on the same 120-frame clock.
// Keep it off the network until the first comparison.
const result = document.querySelector('#result')
const player = document.querySelector('.player')
const frame = document.querySelector('#frame')
const time = document.querySelector('#time')
const play = document.querySelector('#play')
const captions = document.querySelector('#captions')
const clean = document.querySelector('#clean')
const mosh = document.querySelector('#mosh')
const message = document.querySelector('#message')
const fps = 24
const cut = 38
let current = result
let reference
let tick

function draw() {
  const n = Math.min(Number(frame.max), Math.floor(current.currentTime * fps))
  frame.value = String(n)
  frame.setAttribute('aria-valuetext', 'Frame ' + (n + 1) + ' of 120, clip ' + (n < cut ? 'A' : 'B'))
  time.textContent = (n / fps).toFixed(2) + ' s'
}

function animate() {
  draw()
  if (!current.paused) tick = requestAnimationFrame(animate)
}

function sync() {
  cancelAnimationFrame(tick)
  play.toggleAttribute('data-playing', !current.paused)
  play.setAttribute('aria-label', current.paused ? 'Play' : 'Pause')
  animate()
}

function start() {
  current.play().catch(() => {
    // Autoplay can be blocked, and pausing an in-flight play is legitimate.
    sync()
  })
}

function toggle() {
  if (current.paused) start()
  else current.pause()
}

function prepare(video) {
  video.muted = true
  video.controls = false
  video.addEventListener('click', toggle)
  for (const event of ['play', 'pause', 'seeked', 'loadedmetadata']) {
    video.addEventListener(event, () => { if (video === current) sync() })
  }
  video.addEventListener('error', () => {
    if (video === current) message.textContent = 'Video unavailable. Use the MP4 download links below.'
  })
}

function switchTo(video) {
  if (current === video) return
  const playing = !current.paused
  const position = current.currentTime
  current.pause()
  current.hidden = true
  current = video
  current.hidden = false
  current.currentTime = position
  current.textTracks[0].mode = captions.getAttribute('aria-pressed') === 'true' ? 'showing' : 'disabled'
  clean.setAttribute('aria-pressed', String(current === reference))
  mosh.setAttribute('aria-pressed', String(current === result))
  player.toggleAttribute('data-original', current === reference)
  message.textContent = current.error ? 'Video unavailable. Use the MP4 download links below.' : ''
  if (playing) start()
  sync()
}

clean.addEventListener('click', () => {
  if (!reference) {
    reference = result.cloneNode(true)
    reference.id = 'reference'
    reference.setAttribute('aria-label', 'Clean cut')
    reference.removeAttribute('poster')
    for (const node of reference.querySelectorAll('[src]')) {
      node.src = node.getAttribute('src').replace('transition.', 'original.')
    }
    reference.querySelector('a').href = 'original.mp4'
    prepare(reference)
    result.after(reference)
  }
  switchTo(reference)
})
mosh.addEventListener('click', () => switchTo(result))
play.addEventListener('click', toggle)
function pauseAt(n) {
  current.pause()
  // Seek inside the frame to avoid rounding onto the preceding one.
  current.currentTime = (n + 0.25) / fps
  draw()
}
frame.addEventListener('input', () => pauseAt(frame.valueAsNumber))
document.querySelector('#freeze').addEventListener('click', () => {
  pauseAt(3 * fps)
  player.scrollIntoView({ block: 'nearest' })
})
document.querySelector('#replay').addEventListener('click', () => {
  current.currentTime = cut / fps - 0.5
  start()
})
captions.addEventListener('click', () => {
  const show = current.textTracks[0].mode !== 'showing'
  current.textTracks[0].mode = show ? 'showing' : 'disabled'
  captions.setAttribute('aria-pressed', String(show))
})

prepare(result)
document.querySelector('.transport').hidden = false
document.querySelector('.compare').hidden = false
document.querySelector('.compare-hint').hidden = false
sync()
if (matchMedia('(prefers-reduced-motion: reduce)').matches) pauseAt(75)
else start()
