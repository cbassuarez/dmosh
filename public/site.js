// Match the editor's release label and six-hour cache. Links work without JS.
const labels = document.querySelectorAll('[data-release-label]');
const cacheKey = 'dmosh:latest-release';
const ttl = 6 * 60 * 60 * 1000;

function showRelease(tag) {
  if (typeof tag !== 'string' || !tag.trim()) return;
  labels.forEach((label) => { label.textContent = `release ${tag}`; });
}

async function loadRelease() {
  try {
    const cached = JSON.parse(localStorage.getItem(cacheKey) || 'null');
    if (cached?.tag) showRelease(cached.tag);
    if (cached?.at && Date.now() - cached.at < ttl) return;
  } catch { /* Storage may be unavailable. */ }

  try {
    const response = await fetch('https://api.github.com/repos/cbassuarez/dmosh/releases/latest', {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!response.ok) return;
    const { tag_name: tag } = await response.json();
    if (typeof tag !== 'string' || !tag.trim()) return;
    showRelease(tag);
    try {
      localStorage.setItem(cacheKey, JSON.stringify({ tag, at: Date.now() }));
    } catch { /* The release link remains usable without storage. */ }
  } catch { /* Keep the static release link offline. */ }
}

if (labels.length) void loadRelease();
