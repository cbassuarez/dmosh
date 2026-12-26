# Empty-state mascot

With no clip loaded, the preview well shows a small live character. Phones get
**Pocket**, a tilted handset. Laptops get **Lid**, a three-quarter laptop.
Desktops get **Flatline**, a front-on
monitor. There is no loop or sprite sheet: `src/app/sprite` draws a rig on an
84px canvas (168px backing) at 12 fps.

## How it works

- **Rig** (`rig.ts`). The boxes, hierarchy and orthographic cameras mirror the
  Blender reference rigs in `scripts/make-sprite-reference.py`. Each visible box
  face is a planar quad. An orthographic projection of a plane is affine, so each
  face draws with one transform. Bevelled boxes are an inner box swept by a
  sphere: fill plus a round-joined stroke. Parts paint in an explicit layer
  order. Sorting nearly coplanar parts by depth hid an eye behind Lid's screen.
- **Motion and mosh** (`engine.ts`). Because every face is affine, the true
  motion of any pixel is analytic. A mosh episode stops refreshing the image and
  predicts each frame from the last, moving 8px macroblocks by that motion, like
  P-frames with the I-frame dropped. A clean frame then cuts back in. Episodes are
  named after dmosh's effects: **bloom** (accumulate), **stutter** (repeat the
  strongest motion frame), **shuffle** (blocks take a neighbour's motion) and
  **reverse** (play the motion backwards).
- **Behaviour.** Critically damped springs use a closed-form step, which is stable
  at any frame rate. Seeded noise drives two out-of-step breathing rhythms,
  Poisson glances and blinks, and occasional blooms.
  - **Attend:** the characters follow a moving pointer anywhere in the window.
    Pocket sways, Flatline leans and Lid moves only its face.
  - **Eager:** when a file is dragged in, the character looks at the Source drop
    zone with a stutter. If the drag leaves without a drop, the motion plays in
    reverse.
  - **Poke:** tapping or clicking the character triggers a shuffle.
  - **Sleep:** after 45 s idle, or 3 s after the window loses focus, it blooms
    into sleep. Pocket tilts and dozes, Flatline closes its eyes and Lid closes its lid. Any input wakes
    it.
- **Cost.** It pauses offscreen and in hidden tabs, and draws a single still
  frame under reduced motion. The accent follows the session's `--accent`.

## Choosing a character

- **Desktop app.** The `form_factor` command asks the OS:
  - **Linux:** SMBIOS chassis type, then a system battery (scope ≠ Device, so mice
    and headsets don't count).
  - **macOS:** `pmset` lists an InternalBattery.
  - **Windows:** `GetSystemPowerStatus` battery flag.
  - **Unknown:** falls back to the web evidence below.
- **Phones.** The web editor recognizes touchscreen phones from browser hints
  or a coarse pointer on a screen whose shorter edge is under 600 CSS pixels.
  This check happens before battery and GPU detection.
- **Other browsers.** There is no laptop API, so the browser weighs evidence:
  - **Battery (Chromium only):** any sign of a system battery is decisive and is
    remembered.
  - **GPU name:** a laptop-variant GPU is strong evidence; an integrated GPU leans
    laptop; a desktop discrete GPU leans desktop. WebKit reports `Apple GPU` on
    every platform, including WebKitGTK on PCs, so off a Mac it counts as no
    evidence.
  - **Known web misses:** desktops with only an integrated GPU, and Mac minis.
- **Override:** `localStorage['dmosh.sprite'] = 'lid' | 'flatline' | 'phone'`.

## Verification (2026-12-04)

Measured against Blender 5.3 renders of the same poses (four per rig), with the
engine running in Chrome. All checks passed.

| Check | Pass | Flatline | Lid |
| --- | --- | --- | --- |
| Silhouette IoU | ≥ 0.95 | ≥ 0.997 | ≥ 0.987 |
| Colour class, region interiors | ≥ 95% | ≥ 99.97% | ≥ 97.6% |
| Motion vs Blender Vector pass, median | < 0.5 px | ≤ 0.002 px | ≤ 0.016 px |
| 5 simulated minutes: frame-change autocorrelation, 1–60 s | < 0.8 | 0.09 | 0.07 |
| Repeated 4 s windows | 0 | 0 | 0 |
| Live app tick, median | < 0.5 ms | 0.3 ms | 0.3 ms |
| Ticks while hidden; under reduced motion | 0 | 0 · 0 | 0 · 0 |
| Real file drag → eyes toward Source | ≤ 150 ms | 1–2 ms | 1–4 ms |
| Cursor follow, left↔right / up↔down (backing px) | ≥ 8 / ≥ 6 | 52 / 15 | 38 / 22 |

Including antialiased edges, colour agreement was 94% for Flatline and 89–92% for
Lid. Blender shades Lid's bevel chamfer as "top"; the engine shades it "front".
Lid's 90th-percentile motion error is about 1 px at its rounded rims. In
WebKitGTK (an offscreen webview), the engine drew identical silhouettes at
0.25–0.32 ms per tick. That webview exposes no Battery API and a masked GPU
string, which is why the desktop app asks the OS. The native check returned
`laptop` on a hybrid Intel + NVIDIA notebook. Its Linux fixture tests are in
`form_factor.rs`. The macOS and Windows paths compile for their targets but were
not run on that hardware.
