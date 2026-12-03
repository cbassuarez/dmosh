# Transparent flower Dock icon

The existing corrupted flower remains the identity. Its baked white background
was removed into `assets/brand/flower-transparent.png`; the original
`assets/brand/source.png` is preserved. Desktop PNGs, ICO and every ICNS
representation retain alpha. The master includes its safe margin, so neither
the static icon nor animation trims or recenters it.

On macOS the logo plays a finite 3.5-second introduction at 24fps. The flower's
own petals, stem, texture **and alpha** move through repeated 8px prediction
blocks. It never transitions between different flower photographs. The menu
offers **Replay Flower Animation**. Windows and Linux use the static icon.

The 84-frame sequence is:

- 0–9: the exact resting logo.
- 10–69: accumulating motion prediction, carrying the logo's own RGBA pixels.
- 70–74: hold the damaged prediction.
- 75–83: refresh the exact original logo as a new keyframe; no fade or morph.

The user-owned `public/examples/flower-source.mp4` supplies optical flow only.
The generator removes median camera motion, quantizes local flow to 8px blocks,
and repeatedly predicts from the previous RGBA image with nearest-neighbor
sampling. Some macroblocks skip; a small right-petal cluster anchors the
identity. There are no donor-image colors, opacity fades or fixed flower mask.
This recreates the texture transport of broken P-frame prediction; it is not
codec-bitstream corruption or a playback of the source footage. Source, artwork,
generator hashes, crop and tool versions are recorded in `dock-motion.json`.

## macOS registration

`npm run brand` stages the installed Tauri icon generator's desktop output and
normalizes ICNS representation ordering. A content-hashed ICNS basename in
`tauri.conf.json` makes Tauri set **CFBundleIconFile** to the new resource before
signing. The alpha is in the artwork itself. The existing DMG background and
mobile/web artwork are preserved.

macOS26 can wrap a freeform ICNS in a background plate. The running app therefore
decodes the raw multi-resolution ICNS for its resting image, rather than
requesting a system-rendered default. Apple's documented **NSDockTilePlugIn**
key registers a static plug-in under `Contents/PlugIns` for the closed-app Dock
tile. It draws the same raw artwork once through an NSImageView. It has no timers,
network, observers, background jobs or runtime writes. The build hook compiles
both Mac architectures and signs the nested bundle before Tauri signs the app.
Release certificates use a temporary private keychain and are removed afterward.

Apple loads Dock tile plug-ins at login or when a tile is added. An existing
pinned tile may need re-adding after this upgrade. The plug-in customizes the
Dock; Finder, Spotlight and Launchpad may still apply macOS's icon treatment.
System icon caches, preferences and signed app contents are left intact.
See Apple's [protocol](https://developer.apple.com/documentation/appkit/nsdocktileplugin)
and [plist key](https://developer.apple.com/documentation/bundleresources/information-property-list/nsdocktileplugin).

## Regeneration

The committed frame bank is embedded in the native executable, so users need
no Python, video decoder or source footage. Generating new artwork requires
Node dependencies, FFmpeg and Python with OpenCV, NumPy and Pillow. Versions
used for the current bank are in `dock-motion.json`.

```sh
python3 -m venv /private/tmp/dmosh-brand-env
/private/tmp/dmosh-brand-env/bin/pip install opencv-python-headless==5.1.0.95 numpy==2.5.5 Pillow==13.0.0
npm run brand
DMOSH_PYTHON=/private/tmp/dmosh-brand-env/bin/python npm run brand:dock
```

Use `DMOSH_FFMPEG` to select an explicit FFmpeg executable. The generator verifies
the shared still matches the transparent master before packing the bank. Its
initial and final holds are byte-identical to `dock-still.png`. The preview GIF
retains palette transparency; MP4 uses a dark display background. The native
PNG bank retains full alpha, including antialiased edges.

## Native behavior

AppKit updates run on the main thread. A bounded worker selects frames by elapsed
time; callbacks do not accumulate. Replay requests coalesce and invalidate the
previous generation. Completion schedules the canonical still even after a main
thread stall. No timer runs while idle. PNG images use a 128pt logical size for
their 256px Retina representation.

The macOS reduced-motion preference skips animation; a change during playback
ends it. Completion and quit submit the raw canonical multi-resolution bundle
icon. Passing nil would reconstruct the macOS26 plate; re-submitting its already
rendered default would apply the treatment again. The Dock tile plug-in takes
over after exit. Unbundled development runs retain their supplied development
icon. The signed bundle is never rewritten.

## Acceptance

`scripts/dock-flower-assets.test.mjs` checks production hashes, transparent
corners, moving alpha, retained opacity and exact keyframe/hold pixels.

`src-tauri/examples/dock_native_check.rs` exercises the real native module in an
isolated windowless Tauri/AppKit app, requests rapid replays and exits through
`RunEvent::Exit`. An existing fresh directory under `/private/tmp` supplied as
`DMOSH_DOCK_CAPTURE_DIR` receives native TIFF readbacks and timing events.
`DMOSH_DOCK_REDUCE_MOTION=1` forces the quiet test path without changing or
overriding the user's accessibility preference.

`scripts/check-dock-icon.swift` normalizes native images through the same
premultiplied sRGB CGContext, including float/display-space TIFFs. Its `--bundle`
mode checks packaged icon metadata and the ICNS, and separately diagnoses
NSWorkspace's system file icon. That system file icon does not represent
NSApplication's runtime image or the Dock tile plug-in:

```sh
swift -module-cache-path /private/tmp/dmosh-swift-cache scripts/check-dock-icon.swift \
  --bundle target/release/bundle/macos/dmosh.app assets/brand/dock-still.png \
  --output /private/tmp/dmosh-icon-proof
```

`scripts/check-dock-plugin.swift` loads the actual signed plug-in and renders
its NSImageView into a native bitmap. It checks transparent pixels, repeated
attach/detach, nil handling and release of detached tiles without changing Dock
settings. Run it against the **packaged** plug-in:

```sh
swift -module-cache-path /private/tmp/dmosh-plugin-swift-cache scripts/check-dock-plugin.swift \
  target/release/bundle/macos/dmosh.app/Contents/PlugIns/DmoshDockTile.docktileplugin \
  assets/brand/dock-still.png --output /private/tmp/dmosh-plugin-proof
```

Machine-readable native results are in `assets/brand/dock-validation.json`.
Native readback and the plug-in harness establish images and lifecycle. Actual
closed-app Dock discovery/reload and the full on-screen compositor still require
visual acceptance; the harness does not claim them. Release artifacts retain
the project's existing ad-hoc macOS signing; Apple notarization is separate.
