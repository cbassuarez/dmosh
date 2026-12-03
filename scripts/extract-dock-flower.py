#!/usr/bin/env python3
"""Prepare the clean flower passage used by the native Dock codec animation.

Requires OpenCV, NumPy, Pillow and ffmpeg. This is footage-specific matting,
not a general background remover. The committed first-frame matte is authored
against frame36 of the approved source. No original artwork or video is edited.

Example:
  python scripts/extract-dock-flower.py --output /tmp/dmosh-clean-flower

Only18 source frames are used: later wind/camera poses are deliberately left
out because their occlusion does not support this matte. Frame17 is held for
the remaining30 prepared frames; the downstream codec animation remains48
frames. Placement has one fixed scale and translation stabilization only.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

import cv2
import numpy as np
from PIL import Image, ImageDraw, __version__ as pillow_version


ROOT = Path(__file__).resolve().parents[1]
SOURCE_SHA256 = "6ec0d143f9e9dda46d0700271e4788369cabff4779407e6f90b1345a42714c6f"
START_SECONDS = 1.5
FPS = 24
ACTUAL_FRAMES = 18
TOTAL_FRAMES = 48
OUTPUT_SIZE = 512
CONTENT_HEIGHT = 300


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def write_json_atomic(destination: Path, value: dict) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf8", dir=destination.parent,
                                         prefix=f".{destination.name}.", delete=False) as handle:
            temporary = Path(handle.name)
            handle.write(json.dumps(value, indent=2) + "\n")
        os.replace(temporary, destination)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def prepare(source: Path, matte_path: Path, output: Path) -> dict:
    if sha256(source) != SOURCE_SHA256:
        raise ValueError("Source footage changed; review and reauthor the matte before regenerating")
    output.mkdir(parents=True, exist_ok=True)
    cv2.setRNGSeed(0)
    cv2.setNumThreads(1)
    with tempfile.TemporaryDirectory(prefix="dmosh-flower-source-") as directory:
        decoded = Path(directory)
        subprocess.run([
            "ffmpeg", "-hide_banner", "-loglevel", "error", "-ss", str(START_SECONDS),
            "-i", str(source), "-map", "0:v:0", "-frames:v", str(ACTUAL_FRAMES),
            "-vsync", "0", str(decoded / "%03d.png"),
        ], check=True)
        paths = sorted(decoded.glob("*.png"))
        if len(paths) != ACTUAL_FRAMES:
            raise ValueError("Source did not decode to the required18 frames")
        base = cv2.imread(str(paths[0]))
        matte = cv2.imread(str(matte_path), cv2.IMREAD_GRAYSCALE)
        if base is None or matte is None or base.shape[:2] != (540, 960) or matte.shape != (540, 960):
            raise ValueError("The source and authored matte must both be960x540")
        return render(paths, base, matte, output, source, matte_path)


def render(paths: list[Path], base: np.ndarray, matte: np.ndarray, output: Path,
           source: Path, matte_path: Path) -> dict:
    base_gray = cv2.cvtColor(base, cv2.COLOR_BGR2GRAY)
    previous_gray = base_gray.copy()
    head_matte = matte.copy()
    head_matte[400:] = 0
    stem_points = np.array([(257, 350), (245, 385), (226, 427), (207, 475), (184, 536)], np.float32).reshape(-1, 1, 2)
    ys, xs = np.where(matte > 127)
    bbox = [int(xs.min()), int(ys.min()), int(xs.max() + 1), int(ys.max() + 1)]
    scale = CONTENT_HEIGHT / (bbox[3] - bbox[1])
    tx = 253.5 - (bbox[0] + bbox[2]) / 2 * scale
    ty = 106 - bbox[1] * scale
    feature_mask = cv2.erode(matte, np.ones((5, 5), np.uint8))
    feature_mask[390:] = 0
    reference_points = cv2.goodFeaturesToTrack(base_gray, maxCorners=120, qualityLevel=.015, minDistance=5, mask=feature_mask)
    if reference_points is None or len(reference_points) < 8:
        raise ValueError("Insufficient flower features for stabilization")
    previous_points = reference_points.copy()
    ids = np.arange(len(reference_points))
    xx, yy = np.meshgrid(np.arange(base.shape[1], dtype=np.float32), np.arange(base.shape[0], dtype=np.float32))
    srgb = np.arange(256, dtype=np.float32) / 255
    linear = np.where(srgb <= .04045, srgb / 12.92, ((srgb + .055) / 1.055) ** 2.4)
    frames = []
    records = []

    for index, path in enumerate(paths):
        image = cv2.imread(str(path))
        gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
        delta = np.zeros(2, np.float32)
        if index:
            following, status, error = cv2.calcOpticalFlowPyrLK(previous_gray, gray, previous_points, None, winSize=(25, 25), maxLevel=3, criteria=(cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 30, .01))
            keep = status[:, 0].astype(bool) & (error[:, 0] < 35)
            previous_points = following[keep]
            ids = ids[keep]
            if len(ids) < 8:
                raise ValueError(f"Flower tracking failed at frame{index}")
            movement = previous_points[:, 0] - reference_points[ids, 0]
            delta = np.median(movement, axis=0)
            inliers = np.linalg.norm(movement - delta, axis=1) < 8
            if inliers.sum() > 6:
                delta = np.median(movement[inliers], axis=0)
            flow = cv2.calcOpticalFlowFarneback(gray, base_gray, None, .5, 5, 31, 5, 7, 1.5, 0)
            alpha = cv2.remap(head_matte.astype(np.float32) / 255, xx + flow[:, :, 0], yy + flow[:, :, 1], cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT)
        else:
            alpha = head_matte.astype(np.float32) / 255

        # Retain warm petals and their central receptacle, excluding green
        # meadow and pale field flecks at moving foreground edges.
        hsv = cv2.cvtColor(image, cv2.COLOR_BGR2HSV)
        retain = (hsv[:, :, 0] < 31) & (hsv[:, :, 1] > 65) & (hsv[:, :, 2] > 38)
        core = np.zeros(gray.shape, np.uint8)
        cv2.ellipse(core, (int(257 + delta[0]), int(337 + delta[1])), (25, 29), 0, 0, 360, 255, -1)
        retain |= core > 0
        binary = ((alpha > .20) & retain).astype(np.uint8) * 255
        binary = cv2.morphologyEx(binary, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
        contours, _ = cv2.findContours(binary, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        trimmed = np.zeros_like(binary)
        for contour in contours:
            if cv2.contourArea(contour) > 50:
                cv2.drawContours(trimmed, [contour], -1, 255, cv2.FILLED)
        alpha = cv2.GaussianBlur(trimmed, (3, 3), .6).astype(np.float32) / 255

        tracked_stem, status, error = cv2.calcOpticalFlowPyrLK(base_gray, gray, stem_points, None, winSize=(31, 31), maxLevel=4, criteria=(cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 40, .005))
        fallback = stem_points[:, 0] + delta
        for point in range(len(stem_points)):
            if not status[point, 0] or error[point, 0] > 50:
                tracked_stem[point, 0] = fallback[point]
            drift = tracked_stem[point, 0] - fallback[point]
            limit = 12 + 3 * point
            tracked_stem[point, 0] = fallback[point] + drift * min(1, limit / max(float(np.linalg.norm(drift)), 1e-6))
        stem = np.zeros(gray.shape, np.uint8)
        cv2.polylines(stem, [np.rint(tracked_stem[:, 0]).astype(np.int32)], False, 255, 6, cv2.LINE_AA)
        stem = cv2.GaussianBlur(stem, (5, 5), .65).astype(np.float32) / 255
        support = np.argwhere(alpha > .5)
        root = tracked_stem[0, 0]
        nearest = support[np.argmin((support[:, 1] - root[0]) ** 2 + (support[:, 0] - root[1]) ** 2)]
        bridge = np.zeros(gray.shape, np.uint8)
        cv2.line(bridge, (int(nearest[1]), int(nearest[0])), tuple(np.rint(root).astype(int)), 255, 6, cv2.LINE_AA)
        alpha = np.maximum(alpha, np.maximum(stem, bridge.astype(np.float32) / 255))
        count, labels, stats, _ = cv2.connectedComponentsWithStats((alpha > .15).astype(np.uint8), 8)
        main = 1 + np.argmax(stats[1:, cv2.CC_STAT_AREA])
        alpha = np.where(labels == main, alpha, 0).astype(np.float32)

        # One scale throughout; cancel only camera/flower translation. Resize
        # associated RGB and alpha in linear light to avoid dark/green fringes.
        transform = np.array([[scale, 0, tx - float(delta[0]) * scale], [0, scale, ty - float(delta[1]) * scale]], np.float32)
        rgb = cv2.cvtColor(image, cv2.COLOR_BGR2RGB)
        premultiplied = np.concatenate([linear[rgb] * alpha[:, :, None], alpha[:, :, None]], axis=2)
        resized = cv2.warpAffine(premultiplied, transform, (OUTPUT_SIZE, OUTPUT_SIZE), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT)
        coverage = resized[:, :, 3]
        colors = resized[:, :, :3] / np.maximum(coverage[:, :, None], 1e-6)
        colors = np.where(colors <= .0031308, colors * 12.92, 1.055 * np.power(np.maximum(colors, 0), 1 / 2.4) - .055)
        rgba = np.concatenate([np.rint(np.clip(colors, 0, 1) * 255).astype(np.uint8), np.rint(coverage[:, :, None] * 255).astype(np.uint8)], axis=2)
        rgba[coverage < .001, :3] = 0
        frame = Image.fromarray(rgba)
        frame.save(output / f"frame-{index:03}.png")
        frames.append(frame)
        records.append({"frame": index, "sourceTime": START_SECONDS + index / FPS, "translation": delta.tolist(), "alphaArea": int((rgba[:, :, 3] > 127).sum()), "trackedPoints": len(ids)})
        previous_gray = gray

    for index in range(ACTUAL_FRAMES, TOTAL_FRAMES):
        shutil.copyfile(output / f"frame-{ACTUAL_FRAMES - 1:03}.png", output / f"frame-{index:03}.png")
    contact_sheet(frames, output / "contact-sheet.png")
    metadata = {
        "source": "public/examples/flower-source.mp4", "sourceSHA256": sha256(source),
        "sourceStartSeconds": START_SECONDS, "sourceEndExclusiveSeconds": START_SECONDS + ACTUAL_FRAMES / FPS,
        "sourceLastFrameSeconds": START_SECONDS + (ACTUAL_FRAMES - 1) / FPS,
        "sourceFrameIndex": 36, "sourceCrop": {"x": 150, "y": 110, "width": 350, "height": 430},
        "actualFrameCount": ACTUAL_FRAMES, "heldTailFrames": TOTAL_FRAMES - ACTUAL_FRAMES,
        "outputFrameCount": TOTAL_FRAMES, "fps": FPS, "outputSize": OUTPUT_SIZE,
        "baseBoundingBox": bbox, "scale": scale, "placement": [tx, ty], "contentHeight": CONTENT_HEIGHT,
        "initialMask": "assets/brand/flower-mask.png", "initialMaskSHA256": sha256(matte_path),
        "method": "Authored first-frame matte; direct reference dense flow; warm-petal edge trim; separately tracked connected stem; translation-only stabilization; fixed-scale linear-light associated-alpha resize; held tail",
        "reasonForHeldTail": "Later source poses expose meadow through this matte; retain the short reviewed foreground passage instead.",
        "tools": {"opencv": cv2.__version__, "numpy": np.__version__, "pillow": pillow_version},
        "frames": records,
        "preparedFrameSHA256": [sha256(output / f"frame-{index:03}.png") for index in range(TOTAL_FRAMES)],
    }
    write_json_atomic(output / "preparation.json", metadata)
    return metadata


def contact_sheet(frames: list[Image.Image], destination: Path) -> None:
    samples = [0, 3, 6, 9, 12, 15, 17]
    canvas = Image.new("RGB", (4 * 276, 2 * 300), (235, 235, 235))
    draw = ImageDraw.Draw(canvas)
    for cell, index in enumerate(samples):
        background = Image.new("RGBA", (OUTPUT_SIZE, OUTPUT_SIZE), "white")
        background.alpha_composite(frames[index])
        x, y = cell % 4 * 276, cell // 4 * 300
        canvas.paste(background.resize((256, 256), Image.Resampling.LANCZOS).convert("RGB"), (x + 10, y + 10))
        draw.text((x + 10, y + 272), f"{index:02} / {START_SECONDS + index / FPS:.2f}s", fill=(30, 30, 30))
    canvas.save(destination)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=ROOT / "public/examples/flower-source.mp4")
    parser.add_argument("--mask", type=Path, default=ROOT / "assets/brand/flower-mask.png")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--metadata", type=Path, default=ROOT / "assets/brand/flower-preparation.json")
    args = parser.parse_args()
    metadata = prepare(args.source.resolve(), args.mask.resolve(), args.output.resolve())
    write_json_atomic(args.metadata, metadata)
    print(json.dumps({"output": str(args.output.resolve()), "metadata": str(args.metadata.resolve()), "actualFrames": ACTUAL_FRAMES, "heldTailFrames": TOTAL_FRAMES - ACTUAL_FRAMES}))


if __name__ == "__main__":
    main()
