// Before and after share one encoded frame. The divider only crops that snapshot.
// Browsers without an H.264 decoder (Chromium builds without proprietary codecs,
// such as stock CEF) get the VP9 copy of each clip instead.
const probe = document.createElement('video');
const clipExtension = !probe.canPlayType('video/mp4; codecs="avc1.64001F"') && probe.canPlayType('video/webm; codecs="vp9"') ? 'webm' : 'mp4';

function initComparison(figure) {
  const initialVideo = figure.querySelector('[data-comparison-video]');
  const canvas = figure.querySelector('[data-comparison-canvas]');
  const range = figure.querySelector('[data-comparison-range]');
  const divider = figure.querySelector('[data-comparison-divider]');
  const select = figure.querySelector('[data-comparison-effect]');
  const status = figure.querySelector('[data-comparison-status]');
  const transitionNote = figure.querySelector('[data-comparison-transition-note]');
  const poster = figure.querySelector('.comparison-stage img');
  const stage = figure.querySelector('.comparison-stage');
  if (!initialVideo || !canvas || !range || !divider || !select || !status || !poster || !stage) return;
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) return;
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const bounds = stage.getBoundingClientRect();
  let visible = bounds.bottom > 0 && bounds.top < window.innerHeight;
  let wantsPlayback = !motion.matches;
  let video = null, frame = null, frameContext = null;
  let current = '', pending = null, request = 0;
  let callback = null, callbackVideo = null, pointer = null;

  function label(id) {
    return Array.from(select.options).find(option => option.value === id)?.textContent || 'example';
  }
  function announce(message) {
    status.textContent = message;
  }
  function draw() {
    if (!frame) return;
    const width = canvas.width, height = canvas.height;
    const split = Number(range.value) / 100;
    context.drawImage(frame, 0, 0, width, height, 0, 0, width, height);
    if (split < 1) {
      context.save();
      context.beginPath();
      context.rect(width * split, 0, width * (1 - split), height);
      context.clip();
      context.drawImage(frame, width, 0, width, height, 0, 0, width, height);
      context.restore();
    }
  }
  function setPosition(value) {
    const position = Math.round(Math.max(0, Math.min(100, value)));
    range.value = String(position);
    range.setAttribute('aria-valuetext', `${position}% before, ${100 - position}% after`);
    figure.style.setProperty('--comparison-position', `${position}%`);
    draw();
  }
  function cancelFrame() {
    if (callback === null) return;
    if (typeof callbackVideo?.cancelVideoFrameCallback === 'function') callbackVideo.cancelVideoFrameCallback(callback);
    else cancelAnimationFrame(callback);
    callback = callbackVideo = null;
  }
  function sample() {
    if (!video || !frameContext || video.readyState < 2) return;
    try { frameContext.drawImage(video, 0, 0); draw(); }
    catch {
      video.pause();
      announce(`Could not play ${label(current)}. The last frame is still shown.`);
    }
  }
  function nextFrame() {
    callback = callbackVideo = null;
    sample();
    if (!video || video.paused || document.hidden || !visible) return;
    callbackVideo = video;
    callback = typeof video.requestVideoFrameCallback === 'function'
      ? video.requestVideoFrameCallback(nextFrame) : requestAnimationFrame(nextFrame);
  }
  function updatePlayback() {
    if (!video) return;
    if (!wantsPlayback || !visible || document.hidden) {
      video.pause(); cancelFrame(); return;
    }
    const playingVideo = video;
    void playingVideo.play().catch(() => {
      if (video === playingVideo && wantsPlayback && visible && !document.hidden) {
        announce('Focus the comparison and press Space to play.');
      }
    });
  }
  function release(item) {
    item.pause();
    item.removeAttribute('src');
    item.querySelectorAll('source').forEach(source => source.remove());
    item.load();
    item.remove();
  }
  function load(id, candidate = null) {
    const token = ++request;
    if (pending) { pending.cancel(); pending = null; }
    figure.dataset.comparisonRequested = id;
    if (current === id) {
      select.value = current;
      figure.removeAttribute('aria-busy');
      announce(''); updatePlayback(); return;
    }
    const next = candidate || document.createElement('video');
    const cue = Number(select.selectedOptions[0]?.dataset.exampleCue);
    next.muted = next.defaultMuted = true;
    next.loop = next.playsInline = true;
    next.preload = 'none';
    next.dataset.comparisonVideo = '';
    next.setAttribute('aria-hidden', 'true');
    next.tabIndex = -1;
    figure.setAttribute('aria-busy', 'true');
    announce(`Loading ${label(id)}…`);
    let settled = false, seekStarted = false, waitingForSeek = false, timeout;
    // A skipped <source> fires error too, so only the last one means nothing could load.
    const lastSource = next.querySelector('source:last-of-type');
    function detach() {
      clearTimeout(timeout);
      next.removeEventListener('loadeddata', ready);
      next.removeEventListener('canplay', ready);
      next.removeEventListener('seeked', seeked);
      next.removeEventListener('error', fail);
      lastSource?.removeEventListener('error', fail);
    }
    function cancel() { settled = true; detach(); release(next); }
    function fail() {
      if (settled || token !== request) return;
      cancel(); pending = null;
      figure.removeAttribute('aria-busy');
      select.value = current || 'shuffle';
      figure.dataset.comparisonRequested = select.value;
      announce(`Could not load ${label(id)}. ${current ? `${label(current)} is still shown.` : 'The poster is still shown.'}`);
    }
    function seeked() { waitingForSeek = false; ready(); }
    function ready() {
      if (settled || token !== request || waitingForSeek || next.readyState < 2) return;
      if (!next.videoWidth || next.videoWidth % 2 || !next.videoHeight) { fail(); return; }
      // Start near a cut or limited warp. Other examples keep elapsed capture time
      // while the original clip still has footage left to show.
      if (!seekStarted) {
        seekStarted = true;
        let time = current === 'transition' ? 0 : video?.currentTime ?? 0;
        if (Number.isFinite(cue)) time = cue;
        if (time > 0.04 && time < Math.min(10.42, next.duration) - 0.04) {
          waitingForSeek = true;
          try { next.currentTime = time; } catch { fail(); }
          return;
        }
      }
      // Decode separately before replacing the committed frame or dimensions.
      const decoded = document.createElement('canvas');
      decoded.width = next.videoWidth; decoded.height = next.videoHeight;
      const decodedContext = decoded.getContext('2d', { alpha: false });
      if (!decodedContext) { fail(); return; }
      try { decodedContext.drawImage(next, 0, 0); } catch { fail(); return; }
      settled = true; detach(); pending = null; cancelFrame();
      const previous = video;
      video = next; frame = decoded; frameContext = decodedContext; current = id;
      next.dataset.comparisonActive = '';
      canvas.width = decoded.width / 2; canvas.height = decoded.height;
      draw();
      canvas.hidden = false; poster.hidden = true; divider.hidden = false; range.hidden = false;
      canvas.setAttribute('aria-label', `Flower footage before and after ${label(id)}`);
      figure.dataset.comparisonCurrent = id;
      select.value = id;
      if (transitionNote) transitionNote.hidden = id !== 'transition';
      figure.removeAttribute('aria-busy'); announce('');
      next.addEventListener('playing', () => {
        if (video === next) { cancelFrame(); nextFrame(); }
      });
      next.addEventListener('pause', () => { if (video === next) cancelFrame(); });
      next.addEventListener('seeked', () => { if (video === next) sample(); });
      next.addEventListener('error', () => {
        if (video === next) {
          next.pause();
          announce(`Could not play ${label(id)}. The last frame is still shown.`);
        }
      });
      if (previous) release(previous);
      updatePlayback();
    }
    pending = { cancel };
    next.addEventListener('loadeddata', ready);
    next.addEventListener('canplay', ready);
    next.addEventListener('seeked', seeked);
    next.addEventListener('error', fail);
    lastSource?.addEventListener('error', fail);
    timeout = setTimeout(fail, 20000);
    if (!candidate) { next.src = `/examples/effects/${id}-comparison.${clipExtension}`; stage.prepend(next); }
    next.preload = 'auto';
    next.load(); ready();
  }
  function positionFromPointer(event) {
    const bounds = stage.getBoundingClientRect();
    setPosition((event.clientX - bounds.left) / bounds.width * 100);
  }
  range.addEventListener('input', () => setPosition(Number(range.value)));
  range.addEventListener('pointerdown', event => {
    if (!event.isPrimary || (event.pointerType === 'mouse' && event.button !== 0)) return;
    event.preventDefault(); pointer = event.pointerId;
    range.focus({ preventScroll: true }); range.setPointerCapture(pointer);
    positionFromPointer(event);
  });
  range.addEventListener('pointermove', event => { if (event.pointerId === pointer) positionFromPointer(event); });
  range.addEventListener('pointerup', () => { pointer = null; });
  range.addEventListener('pointercancel', () => { pointer = null; });
  range.addEventListener('lostpointercapture', () => { pointer = null; });
  range.addEventListener('keydown', event => {
    if (event.code !== 'Space') return;
    event.preventDefault();
    if (event.repeat) return;
    wantsPlayback = video ? video.paused : !wantsPlayback;
    announce(''); updatePlayback();
  });
  select.addEventListener('change', () => {
    wantsPlayback = true; // Explicit selection can start a reduced-motion example.
    load(select.value);
  });
  document.addEventListener('visibilitychange', updatePlayback);
  motion.addEventListener('change', () => { wantsPlayback = !motion.matches; updatePlayback(); });
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(entries => {
      visible = entries[0].isIntersecting; updatePlayback();
    }, { threshold: 0.01 }).observe(stage);
  }
  setPosition(Number(range.value));
  select.disabled = false;
  load(select.value, initialVideo);
}

document.querySelectorAll('[data-video-comparison]').forEach(figure => {
  try { initComparison(figure); } catch { /* Keep the poster and tutorial links usable. */ }
});
