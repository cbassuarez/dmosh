# dmosh

dmosh is a free online video datamosher with open-source desktop software for creating melting glitches and transitions.

[Open the free browser datamosher](https://dmosh.com/) · [About dmosh and how to use it](https://dmosh.com/about/)

[![Release](https://img.shields.io/github/v/release/cbassuarez/dmosh?style=flat-square&color=ff5135)](https://github.com/cbassuarez/dmosh/releases/latest)
[![CI and Deploy](https://github.com/cbassuarez/dmosh/actions/workflows/ci.yml/badge.svg)](https://github.com/cbassuarez/dmosh/actions/workflows/ci.yml)
[![dmosh.com](https://img.shields.io/badge/dmosh.com-live-37f5a5?style=flat-square)](https://dmosh.com/)
[![License: MIT](https://img.shields.io/badge/license-MIT-111111?style=flat-square)](LICENSE)

https://github.com/user-attachments/assets/fe8353ba-561d-4892-bb0e-ac85cd3c0c10

dmosh transcodes video to MPEG-4/AVI with [ffmpeg.wasm](https://ffmpegwasm.netlify.app/),
edits the raw frame stream, re-encodes to MP4. 

It runs the single-threaded ffmpeg core, self-hosted from `public/ffmpeg/`, so it
works on static hosting (GitHub Pages) with no special headers. Short clips
(a few seconds, ≤~720p) mosh fastest; the engine is memory-bound in the browser.
The `MoshBackend` seam in `src/mosh/backend.ts` is where a future native
server-side "heavy mode" would plug in.

## Release

Current release: [v0.2.2](https://github.com/cbassuarez/dmosh/releases/tag/v0.2.2).

Official desktop builds support signed in-app updates from v0.2.2. See
[desktop release and signing instructions](docs/desktop-releases.md) for setup,
validation, and the one-time manual upgrade from older versions.

v0.2.0 added the **native desktop app** (Tauri + a Rust engine, with an ffmpeg
sidecar and trial/license gating), a refined light-theme UI with a real-time
effect preview, technical effect names, a mosh-range scrubber, keep-audio, and an
auto-updating release badge. See [CHANGELOG.md](CHANGELOG.md) for full notes.

## How it works

| File | Role |
| --- | --- |
| `src/mosh/ffmpeg.ts` | Loads + caches the ffmpeg.wasm singleton |
| `src/mosh/avi.ts` | Parses/writes AVI and classifies MPEG-4 I/P frames |
| `src/mosh/ops.ts` | Pure bloom / stutter / transition transforms |
| `src/mosh/datamosh.ts` | Orchestrates transcode -> mosh -> re-encode |
| `src/mosh/backend.ts` | Routes to the browser, native (Tauri), or server engine |
| `src/app/MoshApp.tsx` | The single-screen UI |
| `crates/dmosh-core/` | Native engine (Rust port of `avi`/`ops` + ffmpeg) |
| `src-tauri/` | The desktop app shell |

The ffmpeg core is copied from `node_modules` into `public/ffmpeg/` by
`scripts/copy-ffmpeg-core.mjs` (runs automatically on `predev`/`prebuild`); it is
gitignored, not committed.

## Desktop app

The web app is free and always will be. The **desktop app** is the same thing,
native: it uses your machine's ffmpeg instead of the in-browser WebAssembly one —
so it's much faster and handles large files the browser can't. Two ways to get
it, same code either way:

### Free (DIY)

A self-built copy is fully featured, with no license key. Get the latest stable release [here](https://github.com/cbassuarez/dmosh/releases/latest). You need
[Node](https://nodejs.org), the [Rust toolchain](https://rustup.rs), and
`ffmpeg`.

```bash
npm install
npm run tauri:build     # → src-tauri/target/release/bundle/
# or: npm run tauri:dev to run it without packaging
```

### Paid - prebuilt download

Don't want to install a toolchain? **[Buy the prebuilt desktop app](https://dmosh.com/buy/)**.
It starts with a 10-mosh trial; a one-time license key unlocks continued use.
Paying saves the build step and funds development.

---

Under the hood: the codec effects run through the Rust `dmosh-core` crate (a port
of `avi.ts`/`ops.ts`); the GPU Flow effect runs in the webview. Routing is
automatic (`src/mosh/backend.ts` detects the Tauri runtime), so the UI is
identical to the web app. 

**Packaging notes.** `ffmpeg` is bundled as a Tauri sidecar
(`scripts/fetch-ffmpeg-sidecar.mjs`): win/linux fetch a static build
automatically; on **macOS** there's no stable static-build URL, so a release
build must supply one via `DMOSH_FFMPEG_BIN=/path/to/static/ffmpeg`
(e.g. from [osxexperts.net](https://www.osxexperts.net/) or a self-build) — a
plain system `ffmpeg` is not portable. Official paid builds also bake an Ed25519
public key into `src-tauri/src/license.rs` (`cargo run -p licctl -- keygen`) and
compile with `--features licensed`; self-compiled builds skip all of that.
