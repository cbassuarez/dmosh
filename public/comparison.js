// Both views are encoded in one frame: original on the left, dmosh on the right.
// Snapshot that frame once so moving the divider never compares different times.
function initComparison(figure) {
  const video = figure.querySelector('[data-comparison-video]');
  const canvas = figure.querySelector('[data-comparison-canvas]');
  const range = figure.querySelector('[data-comparison-range]');
  const divider = figure.querySelector('[data-comparison-divider]');
  const playButton = figure.querySelector('[data-comparison-play]');
  const poster = figure.querySelector('.comparison-stage img');
  const stage = figure.querySelector('.comparison-stage');
  if (!video || !canvas || !range || !divider || !playButton || !poster || !stage) return;

  const context = canvas.getContext('2d', { alpha: false });
  const frame = document.createElement('canvas');
  const frameContext = frame.getContext('2d', { alpha: false });
  if (!context || !frameContext) return;

  let hasFrame = false;
  let callback = null;
  let pointer = null;
  let resumePlayback = false;
  let failed = false;
  const useVideoFrames = typeof video.requestVideoFrameCallback === 'function';

  function draw() {
    if (!hasFrame) return;
    const width = canvas.width;
    const height = canvas.height;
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
    range.setAttribute('aria-valuetext', `${position}% original, ${100 - position}% dmosh`);
    figure.style.setProperty('--comparison-position', `${position}%`);
    draw();
  }

  function sample() {
    if (video.readyState < 2 || !video.videoWidth || failed) return;
    const width = video.videoWidth / 2;
    const height = video.videoHeight;
    if (!Number.isInteger(width)) { fail(); return; }
    if (frame.width !== video.videoWidth || frame.height !== height) {
      frame.width = video.videoWidth;
      frame.height = height;
      canvas.width = width;
      canvas.height = height;
    }
    frameContext.drawImage(video, 0, 0);
    hasFrame = true;
    draw();
    canvas.hidden = false;
    poster.hidden = true;
    divider.hidden = false;
    range.hidden = false;
  }

  function cancelFrame() {
    if (callback === null) return;
    if (useVideoFrames) video.cancelVideoFrameCallback(callback);
    else cancelAnimationFrame(callback);
    callback = null;
  }

  function nextFrame() {
    callback = null;
    sample();
    if (video.paused || document.hidden || failed) return;
    callback = useVideoFrames
      ? video.requestVideoFrameCallback(nextFrame)
      : requestAnimationFrame(nextFrame);
  }

  async function play() {
    if (failed) return;
    try {
      await video.play();
      updatePlaybackLabel();
    } catch {
      updatePlaybackLabel();
    }
  }

  function updatePlaybackLabel() {
    if (failed) return;
    playButton.textContent = video.paused ? 'play' : 'pause';
    playButton.setAttribute('aria-label', video.paused ? 'Play example' : 'Pause example');
    playButton.hidden = false;
  }

  function fail() {
    failed = true;
    cancelFrame();
    video.pause();
    canvas.hidden = true;
    poster.hidden = false;
    range.hidden = true;
    divider.hidden = true;
    playButton.hidden = true;
  }

  function positionFromPointer(event) {
    const bounds = stage.getBoundingClientRect();
    setPosition((event.clientX - bounds.left) / bounds.width * 100);
  }

  range.addEventListener('input', () => setPosition(Number(range.value)));
  range.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || (event.pointerType === 'mouse' && event.button !== 0)) return;
    event.preventDefault();
    pointer = event.pointerId;
    range.focus({ preventScroll: true });
    range.setPointerCapture(pointer);
    positionFromPointer(event);
  });
  range.addEventListener('pointermove', (event) => {
    if (event.pointerId === pointer) positionFromPointer(event);
  });
  range.addEventListener('pointerup', () => { pointer = null; });
  range.addEventListener('pointercancel', () => { pointer = null; });
  range.addEventListener('lostpointercapture', () => { pointer = null; });
  video.addEventListener('loadeddata', sample);
  video.addEventListener('seeked', sample);
  video.addEventListener('playing', () => {
    updatePlaybackLabel();
    cancelFrame();
    nextFrame();
  });
  video.addEventListener('pause', () => {
    cancelFrame();
    if (!failed) updatePlaybackLabel();
  });
  video.addEventListener('error', fail);
  video.querySelectorAll('source').forEach((source) => source.addEventListener('error', fail));
  playButton.addEventListener('click', () => {
    resumePlayback = false;
    if (video.paused) void play();
    else video.pause();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      resumePlayback = !video.paused;
      video.pause();
    } else if (resumePlayback) {
      resumePlayback = false;
      void play();
    }
  });

  setPosition(Number(range.value));
  sample();
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    updatePlaybackLabel();
  } else {
    void play();
  }
}

document.querySelectorAll('[data-video-comparison]').forEach((figure) => {
  try { initComparison(figure); } catch { /* Keep the poster and download links usable. */ }
});
