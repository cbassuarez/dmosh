import { useEffect, useState } from 'react'
import pkg from '../../package.json'

// Shows the live latest GitHub release tag so the header never needs a hand-edited
// version. Falls back to the bundled package version offline, and caches the tag
// (6h) to stay well under GitHub's unauthenticated rate limit.

const REPO = 'cbassuarez/dmosh'
const CACHE_KEY = 'dmosh:latest-release'
const TTL_MS = 6 * 60 * 60 * 1000

export function useLatestRelease(): string {
  const [version, setVersion] = useState(`v${pkg.version}`)

  useEffect(() => {
    let cancelled = false

    // An installed app must report its own version, even when GitHub has a
    // newer release (or the web release cache was copied into this webview).
    if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
      void import('@tauri-apps/api/app').then(({ getVersion }) => getVersion()).then((installed) => {
        if (!cancelled) setVersion(`v${installed}`)
      }).catch(() => { /* Keep the bundled version if the native bridge is unavailable. */ })
      return () => { cancelled = true }
    }

    try {
      const cached = localStorage.getItem(CACHE_KEY)
      if (cached) {
        const { tag, at } = JSON.parse(cached) as { tag?: string; at?: number }
        if (tag) setVersion(tag)
        if (at && Date.now() - at < TTL_MS) return // fresh enough; skip the fetch
      }
    } catch {
      /* ignore cache errors */
    }

    fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json' },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { tag_name?: string } | null) => {
        const tag = data?.tag_name
        if (!tag || cancelled) return
        setVersion(tag)
        try {
          localStorage.setItem(CACHE_KEY, JSON.stringify({ tag, at: Date.now() }))
        } catch {
          /* ignore */
        }
      })
      .catch(() => {
        /* offline — keep the fallback */
      })

    return () => {
      cancelled = true
    }
  }, [])

  return version
}
