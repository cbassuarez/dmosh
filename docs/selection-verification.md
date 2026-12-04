# Comparison viewer and effect selections

## Single-clip Section contract

Section selects a half-open frame interval on the full source timeline. The default export retains the whole clip and applies the effect only inside that interval. **Trim export to selection** retains only the selected source span. **Invert section** affects the complement, so trimming an inverted selection exports clean footage. Preview and export use the same interval and output clock.

Repeats carry the original frame's duration, reordering carries each frame's duration with it, and removed frames omit their duration. Audio keeps source order within each run. A run can cut its audio or pad it with silence to fit, then the next clean run resumes at its matching source timestamp. A mask is anchored to full-source frame indices. Bypassing it keeps its shape or tracked frames and its inversion.

## v0.3.0 verification record

Implemented and checked locally on 2026-12-03. The implementation checks below preceded deployment. Version 0.3.0 was subsequently published through the verified release workflow; see [desktop release verification](desktop-releases.md#published-030-2026-12-03). No customer contact or license-state changes were made.

## Behavior

The automatic preview has a before/after divider, shared playback and a fitted stage that does not depend on the encoded preview's small intrinsic size. The last completed source/result pair remains visible while its replacement renders and decodes. Switching to a take does not destroy the completed preview. Status is below the image. The editor's existing surrounding layout is retained.

One rectangle, ellipse, polygon or selected tracked subject can mask the effect. Geometry uses normalized source-image coordinates. The modal draws on the same prepared SDR source used for processing, avoiding raw HEVC playback and HDR-display mismatches. Masks are composited into encoded pixels on browser, GPU and native paths. They are not just viewer clipping. Each selection supports inversion.

“Limit effect to frames” is a native checkbox, initially unchecked. Unchecked sends no temporal restriction, including previously stored values or inversion. Checked uses integer section-frame indexes: In is included and Out is excluded. `[0, 1)` and `[N-1, N)` are valid. Inversion affects the complement. Section trimming remains independent. The first frame supplies the effect's seed, so a first-frame-only interval may look unchanged.

The frame map is established before repetition/reordering/removal. Browser sample CTS/duration comes from the prepared section's actual MP4 samples; codec cadence comes from the AVI stream's rational rate/scale. This does not infer indexes from an assumed 24/30fps. The existing source preparation can normalize variable-rate footage: these are decoded **prepared section** frames, not a promise of one-to-one original camera sample numbering for every format.

Clean background follows each output picture's input-frame origin: repetitions freeze that source picture, reordering moves it, and removed frames omit it. This preserves the existing effects' duration policy. Audio keeps its existing source-section timing and pads longer effects with silence. Lossless independent clean pictures permit correct background reconstruction despite corrupted predicted-frame dependencies. Composition happens before the final H.264 encode.

Masking and the exact interval are single-clip controls. Two-clip transitions get a matched A→B reference when frame clocks agree. Existing mixed-clock transition decoding can drop pictures; those outputs retain existing behavior and explicitly disable the comparison instead of showing A as B's “original.” No new duration policy was imposed on that legacy case.

## Baseline and acceptance method

Primary source: `/Users/seb/Downloads/IMG_0456.MOV`, 3840×2160 HEVC/HLG, about 10.42 seconds. The earlier saved browser baseline showed a 360×202 preview displayed at 360×202, 53.405 seconds to first preview, 9.690 seconds for a warm adjustment and another render after returning from Source. These timings are observations, not performance targets or a claim that model tracking is fast.

Acceptance uses actual Playwright interactions, browser performance tracing, FFmpeg logs, `ffprobe` frame/PTS/color inspection and independent full FFmpeg RGB decoding. The clean and unrestricted outputs are baselines. For partial selections, the actual browser filter was also captured to lossless FFV1 **before H.264**, then compared with the matched clean pictures. This distinguishes effect leakage from final encoding differences. Tests inspect both inside and outside the promised boundaries.

## Reproduced results

| Check | Observed result |
| --- | --- |
| Stable viewer during parameter update | Stage stayed exactly x=356, y=173.875, width=1068, height=600.75 at a 1440×1000 viewport; old result URL remained displayed until replacement decode. |
| Divider and UI | Pointer drag, Home/End, shared transport, source-coordinate shape drawing, independent inversion, default-off checkbox and `[42,43)` input passed. 390px viewport fit passed. Modal anchoring fixes a reproduced drag-coordinate shift when controls appeared. |
| Empty/full mask, browser codec path | Empty mask decoded identically to its clean reference; full mask decoded identically to unrestricted effect. RGB mean/max difference 0 in both comparisons. |
| Remaining codec effects | Empty masks matched clean references exactly for peak repeat, interval repeat, shuffle, sort and reversal. Baseline/empty/reference counts agreed: 40, 28, 24, 24 and 24 frames respectively on the tested one-second section. |
| Exact frame intervals | On the first 24 flower frames with 2× P-frame duplication: unrestricted 47 output frames; `[4,12)` 32; inverted `[4,12)` 39; first-only 24; last-only 25. Actual decoded timing matched those effects' existing frame-count behavior. |
| Before final compression | Partial rectangle plus `[4,12)`: every decoded RGB sample outside the spatial or temporal selection matched lossless clean pictures exactly (mean/max 0); selected pixels changed substantially (mean 22.40/255). |
| After H.264 | The same partial selection had outside RGB mean difference 3.05/255, 95th percentile 9, max 63. Its inverted counterpart had mean 4.16, percentile 12, max 122. These exports are lossy; encoded outside pixels are not promised byte-identical. |
| Actual tracked flower in encoded output | The first second's real tracked masks produced 47 frames, 1.958333 seconds, 24fps and BT.709 at both 360×202 preview and 960×540 export. Outside mean differences versus their clean encodes were 3.34 and 2.30/255; inside were 45.27 and 41.38. Hard mask edges also expose YUV420 chroma reconstruction differences (outside maxima 231/229), so inspect boundaries rather than relying only on means. |
| GPU path | Empty mask matched clean reference exactly. Last-frame-only affected the last frame (RGB mean change 25.23) while all earlier frames matched clean exactly. Masked/inverted results retained 24 frames, one second, audio and BT.709 tags. |
| GPU geometry correction | Full source frames are explicitly resized before texture upload. The previous explicit-width upload cropped the input instead; fixing it is necessary for reference/mask alignment and changes that defective old behavior even with selections off. |
| Transition reference | Same-clock flower A→B output and reference both decoded to 499 frames, 20.791667 seconds at 24fps. Mixed-clock unavailability has native decoded regression coverage. |
| Native original MOV | A 2–3 second section with shuffle, rectangle and `[4,20)` produced 640×360, 24 frames, one second, matching actual reference PTS and BT.709. Outside spatial/temporal RGB means were 2.80/2.98; selected-region mean was 15.59. |

Subject model selection, real-motion quality, controlled occlusion/exit results, download size, licensing, measured latency and memory limits are in [subject-tracking-evaluation.md](subject-tracking-evaluation.md). In particular, the tested model needs WebGPU/16-bit shader support, downloads about 83 MB plus about 27 MB of runtime, and took 30.6–39.3 seconds to track the ten-second clip after source preparation. Uncertain tracked frames and manual clean-frame overrides stay clean even when inverted.

## Evidence and limits

Evidence is local under `/private/tmp/dmosh-selection-verification/`: `chrome-trace.json`, render logs, `geometry.json`, `ui-results.json`, screenshots, MP4/FFV1 outputs, `pixel-results.json`, `pre-encode-pixel-results.json`, `gpu-pixel-results.json`, `subject-pixel-results.json` and `native-flower-summary.json`. The latter records the native recipe, output hashes, per-frame PTS and decode checks. Model evidence is under `/private/tmp/dmosh-subject-evaluation/`. Temporary directories may be cleared by the OS; the conclusions and persistent regression tests are in the repository.

Source-level and unit checks establish option gating, boundary validation, immutable take recipes, source-coordinate rasterization, stale-pair ownership and native protocol behavior. The runtime checks above establish the listed exports and interactions. They do not establish arbitrary subject identity through cuts, full resident/GPU memory use, mobile model support, installed Tauri WebGPU support or cross-platform GUI acceptance. Native core rendering and both Tauri build configurations were checked; an installed desktop app was not exercised for this change. No first-download speed claim is made.

Final checks passed: ESLint, TypeScript/production build, 222 JavaScript tests (including 14 native IPC tests), 26 native core tests, and default/licensed Tauri compile checks with Rust 1.98.1. Rust incremental caching was disabled for the final native checks after clearing only regenerable incremental caches to resolve a disk-full condition.

Preview and export retain their existing resolution caps. Mask placement, frame rules, duration and color policy agree; resolution-dependent codec motion and fine boundaries can differ. This work does not make the 360px automatic preview a pixel-exact predictor of a 960/1280px export.
