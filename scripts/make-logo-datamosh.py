#!/usr/bin/env python3
"""Transport the flower logo's RGBA with motion measured from its source video.

This is motion-compensated pixel prediction, not a claim of bitstream corruption:
the donor supplies vectors only. Every visible color comes from the logo. Alpha
travels in the same premultiplied buffer, so corruption changes the silhouette.
"""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import platform

import cv2
import numpy as np
from PIL import Image, ImageDraw, __version__ as pillow_version


def premultiply(image: Image.Image) -> np.ndarray:
    rgba = np.asarray(image.convert("RGBA"), dtype=np.float32) / 255.0
    rgba[..., :3] *= rgba[..., 3:4]
    return rgba


def unpremultiply(rgba: np.ndarray) -> Image.Image:
    result = np.clip(rgba.copy(), 0.0, 1.0)
    result[..., :3] = np.divide(result[..., :3], result[..., 3:4],
                               out=np.zeros_like(result[..., :3]),
                               where=result[..., 3:4] > 0.00001)
    return Image.fromarray(np.uint8(np.clip(result * 255.0 + 0.5, 0, 255)))


def source_vectors(video: Path, size: int) -> tuple[list[np.ndarray], dict]:
    capture = cv2.VideoCapture(str(video))
    frames = []
    while True:
        ok, frame = capture.read()
        if not ok:
            break
        frames.append(cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY))
    capture.release()
    if len(frames) < 40:
        raise ValueError("Source video has too few frames for a motion donor")
    height, width = frames[0].shape
    # The large foreground flower, including its mobile petals and stem.
    crop = (300, 160, 320, 380)
    x, y, w, h = crop
    border = np.ones((height, width), bool)
    border[125:height, 275:650] = False
    fields = []
    energies = []
    for index in range(0, min(len(frames) - 2, 132), 2):
        flow = cv2.calcOpticalFlowFarneback(frames[index], frames[index + 2],
                                           None, .5, 4, 25, 4, 7, 1.5, 0)
        camera = np.median(flow[border], axis=0)
        flow -= camera
        region = flow[y:y+h, x:x+w]
        field = cv2.resize(region, (size, size), interpolation=cv2.INTER_AREA)
        field[..., 0] *= size / w
        field[..., 1] *= size / h
        # Averages within codec-sized blocks preserve coherent motion without
        # introducing artificial grain. Repeat fields emulate repeated P frames.
        field = cv2.resize(cv2.resize(field, (size // 8, size // 8),
                                     interpolation=cv2.INTER_AREA),
                           (size, size), interpolation=cv2.INTER_NEAREST)
        fields.append(field)
        energies.append(float(np.percentile(np.linalg.norm(field, axis=2), 80)))
    return fields, {"crop": list(crop), "source_frames": len(frames),
                    "motion_energy": energies}


def file_hash(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def render(logo: Path, donor: Path, output: Path, size: int,
           still: Path | None = None) -> None:
    output.mkdir(parents=True, exist_ok=True)
    proof = output / "proof"
    proof.mkdir(exist_ok=True)
    source = Image.open(logo).convert("RGBA")
    # Resize premultiplied pixels to avoid dark fringes from transparent RGB.
    if still is not None:
        still_image = Image.open(still).convert("RGBA")
        if still_image.size != (size, size):
            raise ValueError(f"--still must be exactly {size} by {size}")
        base = premultiply(still_image)
    else:
        base = cv2.resize(premultiply(source), (size, size),
                         interpolation=cv2.INTER_AREA)
    fields, metadata = source_vectors(donor, size)
    yy, xx = np.mgrid[:size, :size].astype(np.float32)
    bx, by = (xx // 8).astype(int), (yy // 8).astype(int)
    # Deterministic skip macroblocks hold their previous prediction, as a codec
    # would. No random color/opacity is ever generated.
    block_code = (bx * 17 + by * 29 + (bx ^ by) * 7) % 23
    # An intact cluster of right-hand petal macroblocks anchors the identity.
    # Other blocks carry alpha freely beyond the original silhouette.
    anchored = (xx >= size * .625) & (yy >= size * .40625) & (yy < size * .65625)
    # Outer skip blocks retain the transparent safety margin rather than letting
    # predicted ribbons hit the canvas edge. This does not mask the flower.
    outer = (xx < 8) | (yy < 8) | (xx >= size - 8) | (yy >= size - 8)
    frames = [base.copy() for _ in range(10)]
    state = base.copy()
    # Repeating a short group of source P-vector fields makes errors accumulate
    # into long texture-carrying ribbons rather than a smooth elastic wobble.
    selections = [8, 10, 12, 31, 33, 35, 43, 45, 47, 20]
    for tick in range(60):
        burst = tick // 6
        field = fields[min(selections[burst], len(fields) - 1)].copy()
        magnitude = np.linalg.norm(field, axis=2)
        scale = 1.4 + 0.2 * (burst % 3)
        field *= scale
        field *= np.minimum(1.0, 5.0 / np.maximum(magnitude * scale, .001))[..., None]
        # Half of the blocks predict on every tick, others skip/repeat. The
        # cadence changes only at P-group boundaries, producing persistent tears.
        active = ((block_code + burst * 3) % 23 < 18).astype(np.float32)
        active[anchored] = 0
        active[outer] = 0
        field *= active[..., None]
        predicted = cv2.remap(state, xx - field[..., 0], yy - field[..., 1],
                              interpolation=cv2.INTER_NEAREST,
                              borderMode=cv2.BORDER_CONSTANT, borderValue=0)
        state = predicted
        frames.append(state.copy())
    frames.extend(state.copy() for _ in range(5))
    frames.extend(base.copy() for _ in range(9))
    images = []
    for index, rgba in enumerate(frames):
        image = unpremultiply(rgba)
        image.save(proof / f"frame-{index:03d}.png")
        images.append(image)
    # Contact proof has both backgrounds, and the actual Dock-scale silhouette.
    indexes = [0, 10, 16, 22, 28, 34, 40, 46, 52, 58, 64, 69, 74, 75]
    sheet = Image.new("RGB", (7 * 160, 4 * 186), "#18191b")
    draw = ImageDraw.Draw(sheet)
    for j, index in enumerate(indexes):
        for row_offset, color in [(0, "#18191b"), (2, "#ecece9")]:
            x, y = j % 7 * 160, (j // 7 + row_offset) * 186
            cell = Image.new("RGB", (160, 160), color)
            icon = images[index].resize((128, 128), Image.Resampling.LANCZOS)
            cell.paste(icon, (16, 16), icon)
            sheet.paste(cell, (x, y))
            draw.text((x + 8, y + 164), f"{index:02d} / 24fps", fill="#989894")
    sheet.save(output / "contact-sheet.jpg", quality=92)
    preview = []
    dock = []
    for image in images:
        bg = Image.new("RGB", (256, 256), "#1c1d20")
        bg.paste(image, (0, 0), image)
        preview.append(bg)
        small = Image.new("RGB", (96, 96), "#202225")
        icon = image.resize((64, 64), Image.Resampling.LANCZOS)
        small.paste(icon, (16, 16), icon)
        dock.append(small)
    for name, sequence in [("preview.gif", preview), ("dock-64.gif", dock)]:
        sequence[0].save(output / name, save_all=True, append_images=sequence[1:],
                         duration=1000 / 24, loop=0, optimize=False)
    metadata.update({"method": "Source optical flow, camera median removed; 8px macroblock quantization; repeated nearest-neighbor motion-compensated RGBA prediction with skip blocks and an anchored petal cluster; exact-logo I-frame refresh.",
                     "logo": str(logo), "donor": str(donor), "size": size,
                     "logo_sha256": file_hash(logo),
                     "donor_sha256": file_hash(donor),
                     "still": str(still) if still else None,
                     "still_sha256": file_hash(still) if still else None,
                     "tools": {"python": platform.python_version(),
                               "opencv": cv2.__version__,
                               "numpy": np.__version__, "pillow": pillow_version},
                     "fps": 24, "frames": len(images),
                     "still_frames": [0, 9], "predicted_frames": [10, 69],
                     "damage_hold": [70, 74], "keyframe_refresh": [75, 83],
                     "source_colors_used": False})
    (output / "metadata.json").write_text(json.dumps(metadata, indent=2) + "\n")
    print(json.dumps({"frames": len(images), "proof": str(proof),
                      "contact_sheet": str(output / "contact-sheet.jpg")}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--logo", type=Path,
                        default=Path("assets/brand/flower-transparent.png"))
    parser.add_argument("--donor", type=Path,
                        default=Path("public/examples/flower-source.mp4"))
    parser.add_argument("--output", type=Path,
                        default=Path("/private/tmp/dmosh-logo-motion"))
    parser.add_argument("--still", type=Path,
                        help="Optional exact canonical RGBA PNG at --size")
    parser.add_argument("--size", type=int, default=256)
    args = parser.parse_args()
    if args.size % 8:
        parser.error("--size must be divisible by 8")
    render(args.logo, args.donor, args.output, args.size, args.still)
