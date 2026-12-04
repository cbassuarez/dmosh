# Changelog

## v0.6.0 - 2026-12-04

- Replace the empty preview's mascot with a live character instead of a
  looping sprite. Laptops get Lid, a little laptop; desktops get Flatline, a
  little monitor. It breathes, glances and blinks on its own, follows your
  cursor, and looks toward Source when you drag a file in. Click it, or leave
  it idle until it falls asleep. Its glitches are real datamosh moves (bloom,
  stutter, shuffle, reverse) driven by its own motion. It pauses when hidden
  and holds still under reduced motion. The desktop app asks the operating
  system whether it is running on a laptop.
- On phones, the web editor becomes a full-bleed preview. A Clip / Effect /
  Tune / Section dock raises its panel, and Download sits in thumb reach. The
  Effect tab shows each effect's hover film at its current setting.
- Previews update automatically as you change settings.
- The mask and side-by-side buttons are now latching keys in the Export key's
  style, with a shared hover and focus tooltip.
- Slider labels no longer overlap on narrow tracks.
- Never show the previous effect's length or keep playing it while a new
  effect renders: the preview dims, holds and blanks its clock until the new
  result is ready. The quick opening sample is gone for the same reason.
- Explain why Bloom, Stutter and Peak-frame repeat make the preview longer
  than the source, and that the Original is held frame-for-frame to match.
- Faster previews. The desktop app sends each clip to the native engine once
  instead of re-encoding it into every request, reuses its effect-independent
  transcodes, and cancels a render as soon as another effect is chosen. In the
  browser, previews reuse the same transcodes and bake with faster settings.
- Add Playwright checks for preview timing (`npm run test:e2e`).

## v0.5.0 - 2026-12-04

- Add Motion lens to reveal movement and changes in light between frames.
  Choose mid-gray or black, and preview each setting on the flower clip.
- Preview all six codec compression settings from the slider in the sidebar.
- Explain the mask button on hover or keyboard focus before a clip is loaded.

## v0.4.1 - 2026-12-04

- Keep effect hover previews compact and inside the controls sidebar so the
  main video stays visible.

## v0.4.0 - 2026-12-04

- Set a frame-accurate effect range with Section while exporting the full
  clip by default. Optionally trim to the range or invert where the effect applies.
- Preserve variable frame timing and keep clean footage in sync with its audio
  after effects that add, remove or reorder frames.
- Toggle the effect mask with an icon button and edit or invert the saved mask
  separately.
- Compare eight effects on the flower clip and preview 34 labeled settings by
  hovering an effect or its slider. Previewing a setting leaves the slider value
  unchanged.
- Show the MP4 export format in Output and recover browser renders after a WASM
  worker memory fault.

## v0.3.0 - 2026-12-03

- Compare the original and processed video with a draggable divider and shared
  playback. Keep the viewer size stable and retain the last preview while a
  replacement renders and decodes.
- Mask an effect with one editable rectangle, ellipse or polygon, or track a
  selected subject locally with SAM 2.1 on supported WebGPU browsers.
- Review tracked masks frame by frame, flag uncertain tracking and leave selected
  frames clean. Model downloads are cached; video stays on the device.
- Optionally restrict an effect to exact section-frame In/Out boundaries, with an
  inclusive In and exclusive Out. Invert the mask and frame interval separately.
- Composite masks and clean frames into actual browser and native exports, with
  matched comparison references that follow repeated and reordered source frames.
- Preserve color, duration and audio policy. Fix cropped GPU previews and use
  actual source timestamps for selected GPU exports.
- Document model size, performance, memory limits and decoded-output verification.

## v0.2.3 - 2026-12-03

- Fix argument forwarding in the cross-platform release workflow. The v0.2.2
  build attempt did not publish any installers or change the update feed.
- Choose a video section before rendering, keep a preferred take while trying
  another, compare both results and export the selected take for further editing.
- Label effect controls with actual units and useful slider marks, keep audio on
  by default, and fix file browsing and internal navigation in the browser.
- Add a first-time guide and a flower before/after example, preserving the source
  color and frame rate. Refine page titles and the datamoshing guide.
- Give the desktop flower icon a transparent background. On macOS, corrupt the
  logo itself with repeated motion prediction, then refresh the resting flower;
  add replay and reduced motion.
- Official desktop builds check for signed updates, download them in the
  background, and offer installation once processing is idle and results are saved.
- Show the installed desktop version and add a native Check for Updates command.
- Publish complete, validated cross-platform update feeds with the release;
  retain license activation and keep source-built copies on their own update path.

## v0.2.1 - 2026-06-06

- Ship prebuilt desktop binaries: a CI release matrix (macOS/Windows/Linux) builds
  the trial-then-key app and attaches the bundles to the release.
- Move the site to the **dmosh.com** custom domain (apex hosting).
- Brand icons from the datamosh art: rounded squircle on macOS, square on
  Windows/Linux; plus a designed DMG install background.
- Native app menu + keyboard shortcuts; native Save dialog on desktop; an
  About/Sponsor modal; a faster bake; and a small mosh sprite.

## v0.2.0 - 2026-06-06

- Add a native **desktop app** (Tauri): the same UI backed by a Rust engine
  (`dmosh-core`, a port of the AVI/ops code) running native ffmpeg — much faster,
  no browser memory ceiling, built for large files.
- Bundle ffmpeg as a Tauri sidecar (static fetch on win/linux; `DMOSH_FFMPEG_BIN`
  drop-in on macOS).
- Add trial-then-key **license gating** for official builds (offline Ed25519 keys,
  `licctl` keygen/sign tool); self-compiled builds are fully unlocked.
- Add a `/buy` page and a header desktop modal (buy prebuilt, or compile free).
- Redesign the UI: light, research-grade theme with a real-time GPU effect
  preview, technical effect names, a mosh-range scrubber, keep-audio, and a
  per-load accent colour.
- Make the header release badge auto-update from the latest GitHub release.
- Fix a "stuck at 100%" hang by patching AVI header frame counts after moshing.

## v0.1.0 - 2026-06-06

- Establish the first public dmosh release for the browser datamosher.
- Add codec-backed effects for P-frame duplication, peak-frame repeat, interval repeat, shuffle, residual sort, reversal, and two-clip transition moshing.
- Add the GPU optical-flow warp path for a browser-native smear effect.
- Add exact baked previews that use the same backend options as final export.
- Add release metadata in the app header, a GitHub repo link, and a custom SVG favicon.
- Document the release with README badges, GitHub Pages deployment context, and release notes.
