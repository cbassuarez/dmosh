# Local subject tracking evaluation

Evaluated 2026-12-03. The selected subject is the large foreground flower at the left of the first frame of `IMG_0456.MOV`, followed as it moves towards the lower middle of the image. The original clip stays local.

## Model choice

| Candidate | Artifact size | License | Decision |
| --- | ---: | --- | --- |
| [MobileSAM](https://github.com/ChaoningZhang/MobileSAM) | Official `mobile_sam.pt`: 40,728,226 bytes | Apache-2.0 | Image segmentation; it would need a separate tracking system to follow a flower through time. |
| [SAM 2.1 Tiny full video ONNX, fp32](https://huggingface.co/square-zero-labs/sam2.1-tiny-video-onnx) | Five graphs plus constants: 190,082,794 bytes | Apache-2.0 | Genuine temporal tracker, but larger 1024-pixel input and download. Not benchmarked here. |
| [SAM 2.1 Tiny full video ONNX, fp16](https://huggingface.co/diffusionstudio/sam2.1-tiny-video-onnx-fp16) | Five graphs plus constants: 83,165,390 bytes | Apache-2.0 | Selected and tested at 512-pixel input. |

The selected export includes the image encoder, mask decoder, memory encoder, memory attention and object-pointer positional encoder. It uses [Meta's SAM 2.1 weights, explicitly released under Apache-2.0](https://github.com/facebookresearch/sam2#license); the export's own model card also declares Apache-2.0. This is the video model, rather than repeated image segmentation or a person-only foreground model.

The revision is pinned to `66673b5db39371b7dd7847f4d3bc0d4f4179b79e`. Every downloaded file is checked against its SHA-256. Cache API storage is optional. ONNX Runtime Web 1.30.0 is pinned; its matching `asyncify` JavaScript/WASM assets are served with the application. The WASM binary is another 26,781,914 bytes, so model plus WASM downloads total approximately 110 MB, before other JavaScript. See [ONNX Runtime's deployment guidance](https://onnxruntime.ai/docs/tutorials/web/deploy.html).

Tracking requires an available WebGPU adapter with `shader-f16`. Unsupported browsers keep rectangle, ellipse and polygon tools and show the reason subject tracking is unavailable. Safari, installed Tauri webviews, mobile devices and other GPUs have not been accepted by this test.

## Actual clip and controlled failures

An isolated Chromium 149.0.7827.55 instance used the application's `extractSourceFrames` on the full original: 250 actual frames, 512 × 288 RGB, ending at 10.4167 seconds. The WebGPU adapter reported vendor `apple`, architecture `metal-3`, and empty device/description fields; an exact GPU model was not exposed. HDR normalization and extraction took 46.0–53.1 seconds. The editor uses these same SDR pixels for drawing and prompting, including when the browser cannot play the original HEVC file.

Full tracking took 39.34 seconds in the initial measured run and 30.60 seconds in the guarded rerun; these include model session setup, exclude source extraction, and use locally supplied/cached model bytes. They do not measure first-download network time. The mask followed the same flower across the clip. Rough polygon references drawn from source images before viewing the corrected-seed prediction gave mask IoUs of 0.814, 0.804 and 0.661 at frames 0, 110 and 249. These are approximate annotations, not independently adjudicated ground truth. Thin petals and gaps remain imperfect.

The controlled fixture modifies the extracted RGB frames: it covers the left 55% at frames 70–99, then translates the image 85% to the right with gray padding at frames 150–199. This is a synthetic occlusion/exit test, not additional natural footage. Raw SAM 2 generated small masks on other flower fragments in 14 absent frames.

A conservative application guard now rejects a reappearance after absence when its area is below 25% of the last accepted visible area and its normalized centroid jumps more than 0.2. It retains the last accepted observation. All 14 false selections in this fixture are now blank and explicitly marked uncertain: frames 75–80 and 172–179. All 30 occluded frames and all 50 exit frames are clean; recovery occurs at 100 and 200. The original clip's 250 masks are byte-identical before and after the guard, with no uncertainty flags. The guarded fixture took 28.87 seconds. This bounded result does not guarantee identity after arbitrary cuts or occlusions.

The editor lists exact uncertain frame indexes and offers a review jump and “Leave this frame clean.” `uncertainFrames` and manually confirmed `clearedFrames` override inversion and leave the source frame unaffected. A normal, confidently absent subject still has an empty mask: inverting that selection intentionally affects the whole image.

## Memory, privacy and evidence limits

Across the guarded two-run harness, 140 CDP samples observed peak main-page V8 used heap of 35,278,592 bytes, heap capacity 79,298,560 bytes and backing storage 362,361,741 bytes. These are separate counters, not a sum or total resident-memory estimate. The harness retained both results and sample canvases. FFmpeg worker memory, process RSS and GPU allocations were not measured. The source RGB alone occupies 110,592,000 bytes; one base64 mask sequence contains 49,152,000 characters. A safe mobile memory budget has not been established.

The recorded harness made 292 GET requests: 286 to localhost and six pinned model-asset requests fulfilled from the already downloaded local files. There were no POSTs or video uploads. This proves the tested local inference path; the harness's model routing does not establish first-download speed.

Evidence remains under `/private/tmp/dmosh-subject-evaluation/`: `summary.json`, `memory-and-network.json`, raw and guarded masks, source-first-frame image, before/after proof images, reference polygons and the exact harness scripts. Focused tests cover source preparation gating, geometry pointer mapping/cancellation, keyboard-created masks, clean-frame review, unsupported GPU behavior and RGB/mask conversions. Browser and native export acceptance are separate from these model-quality results.
