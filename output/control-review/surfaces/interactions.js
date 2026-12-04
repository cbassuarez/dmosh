const drawing = document.getElementById('drawing')
const parameter = document.getElementById('parameter')
const rows = document.querySelectorAll('#rows input')
const download = document.getElementById('save')
const status = document.getElementById('status')
const platform = document.getElementById('platform')
const { effects, layout, render, save, file } = window.DmoshFace
const values = Object.fromEntries(Object.entries(effects).map(([id, spec]) => [id, spec.defaultValue]))
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)')
let effect = 'motionExtraction'
let hover = null
let armedItem = null
let rowPointer = null
let drag = null
let keyPhase = 'flush'
let exportState = 'idle'
let contact = null
let releaseTimer

function paint() {
  render(drawing, { effect, value: values[effect], hover, armedItem, dragging: !!drag, keyPhase, platform: platform.value, exportState })
}
function updateRange() {
  const spec = effects[effect]
  parameter.min = spec.min
  parameter.max = spec.max
  parameter.value = values[effect]
  parameter.setAttribute('aria-label', spec.label)
  parameter.setAttribute('aria-valuetext', spec.format(values[effect]))
  paint()
}
function primary(event) { return event.isPrimary && event.button === 0 }
function trackHover(element, name) {
  element.addEventListener('pointerenter', event => {
    if (event.pointerType === 'mouse') { hover = name; paint() }
  })
  element.addEventListener('pointerleave', () => {
    if (hover === name) { hover = null; paint() }
  })
}

for (const input of rows) {
  trackHover(input, input.value)
  input.addEventListener('pointerdown', event => {
    if (!primary(event)) return
    rowPointer = event.pointerId
    armedItem = input.value
    paint()
  })
  input.addEventListener('pointerleave', () => {
    if (armedItem === input.value && rowPointer !== null) { armedItem = null; paint() }
  })
  input.addEventListener('keydown', event => {
    if (event.key === ' ') { armedItem = input.value; paint() }
  })
  input.addEventListener('keyup', event => { if (event.key === ' ' && armedItem === input.value) clearItem() })
  input.addEventListener('blur', () => { if (armedItem === input.value) clearItem() })
  input.addEventListener('change', () => {
    if (!input.checked) return
    if (drag) endDrag(true)
    effect = input.value
    updateRange()
  })
}
function clearItem() {
  if (rowPointer === null && !armedItem) return
  rowPointer = null
  armedItem = null
  paint()
}

// A narrow gap between forward and reverse thresholds prevents the thumb
// from chattering when the pointer rests between adjacent detents.
trackHover(parameter, 'slider')
function railPosition(clientX) {
  const bounds = drawing.getBoundingClientRect()
  const x = (clientX - bounds.left) / bounds.width * layout.width
  return (x - layout.slider.x) / layout.slider.width
}
function scrub(clientX) {
  const spec = effects[effect]
  const fraction = Math.max(0, Math.min(1, railPosition(clientX) - drag.offset))
  const raw = spec.min + fraction * (spec.max - spec.min)
  const previous = values[effect]
  if (raw >= previous + .55) values[effect] = Math.floor(raw + .45)
  if (raw <= previous - .55) values[effect] = Math.ceil(raw - .45)
  parameter.value = values[effect]
  parameter.setAttribute('aria-valuetext', spec.format(values[effect]))
  paint()
}
function endDrag(revert = false) {
  if (!drag) return
  const { pointer, start } = drag
  if (revert) values[effect] = start
  drag = null
  if (parameter.hasPointerCapture(pointer)) parameter.releasePointerCapture(pointer)
  updateRange()
}
parameter.addEventListener('pointerdown', event => {
  if (!primary(event) || drag) return
  event.preventDefault()
  parameter.focus({ preventScroll: true })
  const thumb = drawing.querySelector('#part-thumb')
  const x = thumb.transform.baseVal.consolidate().matrix.e
  const distance = railPosition(event.clientX) - (x - layout.slider.x) / layout.slider.width
  // Grabbing the thumb by its edge should keep that edge under the pointer.
  drag = { pointer: event.pointerId, start: values[effect], offset: Math.abs(distance * layout.slider.width) <= 8 ? distance : 0 }
  parameter.setPointerCapture(event.pointerId)
  scrub(event.clientX)
})
parameter.addEventListener('pointermove', event => { if (drag?.pointer === event.pointerId) scrub(event.clientX) })
parameter.addEventListener('pointerup', event => {
  if (drag?.pointer !== event.pointerId) return
  scrub(event.clientX)
  endDrag()
})
parameter.addEventListener('lostpointercapture', event => { if (drag?.pointer === event.pointerId) endDrag(true) })
parameter.addEventListener('pointercancel', event => { if (drag?.pointer === event.pointerId) endDrag(true) })
parameter.addEventListener('keydown', event => { if (event.key === 'Escape') endDrag(true) })
parameter.addEventListener('blur', () => endDrag(true))
parameter.addEventListener('input', () => {
  if (!drag) values[effect] = parameter.valueAsNumber
  updateRange()
})

// The cap rises on approach. After activation it sits flush until the next
// approach. A quick tap still reaches the contact point before returning.
function clearKey() {
  clearTimeout(releaseTimer)
  releaseTimer = undefined
  contact = null
  keyPhase = 'flush'
  paint()
}
function pressKey(source) {
  clearTimeout(releaseTimer)
  releaseTimer = undefined
  contact = { source, started: performance.now() }
  keyPhase = 'down'
  paint()
}
function releaseKey() {
  if (!contact) return
  const remaining = reducedMotion.matches ? 0 : 85 - (performance.now() - contact.started)
  contact = null
  if (remaining > 0) releaseTimer = setTimeout(clearKey, remaining)
  else clearKey()
}
download.addEventListener('pointerenter', event => {
  if (event.pointerType !== 'mouse') return
  hover = 'download'
  if (!contact && !releaseTimer) keyPhase = 'proud'
  paint()
})
download.addEventListener('pointerleave', () => {
  if (hover === 'download') hover = null
  if (contact && typeof contact.source === 'number') clearKey()
  else if (!contact && !releaseTimer) clearKey()
  else paint()
})
download.addEventListener('focus', () => {
  if (!contact && !releaseTimer && download.matches(':focus-visible')) { keyPhase = 'proud'; paint() }
})
download.addEventListener('blur', clearKey)
download.addEventListener('pointerdown', event => { if (primary(event)) pressKey(event.pointerId) })
download.addEventListener('keydown', event => {
  if (event.key !== ' ' && event.key !== 'Enter') return
  if (event.repeat) { event.preventDefault(); return }
  pressKey(event.key)
})
download.addEventListener('keyup', event => { if (contact?.source === event.key) releaseKey() })
window.addEventListener('pointerup', event => {
  if (rowPointer === event.pointerId) clearItem()
  if (contact?.source === event.pointerId) releaseKey()
})
window.addEventListener('pointercancel', event => {
  if (rowPointer === event.pointerId) clearItem()
  if (contact?.source === event.pointerId) clearKey()
})
function cancelGestures() {
  hover = null
  endDrag(true)
  clearItem()
  clearKey()
}
window.addEventListener('blur', cancelGestures)
document.addEventListener('visibilitychange', () => { if (document.hidden) cancelGestures() })
function setPlatform() {
  exportState = 'idle'
  status.textContent = ''
  const desktop = platform.value === 'desktop'
  download.setAttribute('aria-label', desktop ? 'Export' : 'Download')
  document.getElementById('save-hint').textContent = desktop
    ? 'Export this control face as an editable SVG.' : 'Download the current controls as an editable SVG.'
  clearKey()
}
platform.addEventListener('change', setPlatform)
download.addEventListener('click', async event => {
  // Assistive technologies can activate a button without a down/up pair.
  if (!event.detail && !contact && !releaseTimer && keyPhase !== 'down' && !download.matches(':focus-visible')) {
    pressKey('activation')
    releaseKey()
  }
  const desktop = platform.value === 'desktop'
  if (!desktop || !window.showSaveFilePicker) {
    const name = save(drawing)
    status.textContent = 'Downloaded ' + name
    return
  }
  const { blob, filename } = file(drawing)
  download.disabled = true
  platform.disabled = true
  try {
    const handle = await window.showSaveFilePicker({ suggestedName: filename,
      types: [{ description: 'Editable SVG', accept: { 'image/svg+xml': ['.svg'] } }] })
    exportState = 'exporting'
    status.textContent = 'Saving…'
    paint()
    const output = await handle.createWritable()
    await output.write(blob)
    await output.close()
    status.textContent = 'Saved ' + handle.name
  } catch (error) {
    if (error.name === 'AbortError') status.textContent = ''
    else if (error.name === 'SecurityError') status.textContent = 'Downloaded ' + save(drawing)
    else status.textContent = 'Could not save the SVG. Try Export again.'
  } finally {
    platform.disabled = false
    download.disabled = false
    exportState = 'idle'
    paint()
  }
})
setPlatform()
updateRange()

const movie = document.getElementById('travel')
const movieButton = document.getElementById('show-motion')
const still = document.getElementById('still')
function showStill() {
  movie.pause()
  movie.hidden = true
  still.hidden = false
  movieButton.textContent = 'Play motion'
}
movieButton.addEventListener('click', async () => {
  if (!movie.hidden) { showStill(); return }
  movie.hidden = false
  still.hidden = true
  movieButton.textContent = 'Show still'
  movie.currentTime = 0
  try { await movie.play() } catch (error) {
    if (error.name !== 'AbortError') { showStill(); status.textContent = 'Could not play the motion film.' }
  }
})
movie.addEventListener('ended', showStill)
