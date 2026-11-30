#!/usr/bin/env python3
"""Today's before/after. No provider calls."""
from __future__ import annotations

import subprocess
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageSequence

ROOT = Path(__file__).resolve().parents[1]
V9 = ROOT / "v9"
NAVY = (19, 26, 49)

# Earliest result from today, then the latest one we actually have.
PAIRS = [
    ("cat", ROOT / "v2/cat/walk.gif", ROOT / "v6/cat/walk_slow.gif"),
    ("dog", ROOT / "v2/dog/walk.gif", ROOT / "v6/dog/walk_slow.gif"),
    ("painted knight", ROOT / "v7/painted/walk.gif", ROOT / "v8/painted/walk_slow.gif"),
    ("witch", ROOT / "v2/witch/walk.gif", ROOT / "v8/witch/walk_slow.gif"),
    ("rat", ROOT / "v7/rat/walk.gif", ROOT / "v9/rat/walk_slow.gif"),
    ("skeleton", ROOT / "v7/skeleton/walk.gif", ROOT / "v8/skeleton/walk_slow.gif"),
    ("fox", ROOT / "v2/fox/walk.gif", ROOT / "v8/fox/walk_slow.gif"),
    ("pixel knight", ROOT / "v2/knight/walk.gif", ROOT / "v8/knight/walk_slow.gif"),
]


def frames_of(path: Path) -> list[Image.Image]:
    im = Image.open(path)
    out = []
    for frame in ImageSequence.Iterator(im):
        out.append(frame.convert("RGBA"))
    return out or [im.convert("RGBA")]


def sample(frames: list[Image.Image], n: int) -> list[Image.Image]:
    if len(frames) <= n:
        return frames
    return [frames[int(round(i * (len(frames) - 1) / (n - 1)))] for i in range(n)]


def fit(im: Image.Image, height: int) -> Image.Image:
    tw = max(1, int(round(im.width * height / im.height)))
    return im.resize((tw, height), Image.Resampling.NEAREST)


def on_navy(im: Image.Image) -> Image.Image:
    plate = Image.new("RGBA", im.size, NAVY + (255,))
    plate.paste(im, (0, 0), im)
    return plate.convert("RGB")


def side_by_side(name: str, early: Path, late: Path) -> None:
    a = frames_of(early)
    b = frames_of(late)
    count = max(len(a), len(b), 8)
    # Play both at the same frame count so the gif stays in step.
    aa = sample(a, min(12, count))
    bb = sample(b, len(aa))
    height = 160
    gap = 16
    label = 28
    width = max(fit(x, height).width for x in aa) + gap + max(fit(x, height).width for x in bb)
    images = []
    for left, right in zip(aa, bb):
        L, R = fit(left, height), fit(right, height)
        canvas = Image.new("RGB", (width, height + label), NAVY)
        draw = ImageDraw.Draw(canvas)
        draw.text((4, 4), "earlier", fill=(200, 204, 232))
        draw.text((L.width + gap + 4, 4), "latest", fill=(255, 241, 232))
        canvas.paste(on_navy(L), (0, label))
        canvas.paste(on_navy(R), (L.width + gap, label))
        images.append(canvas)
    dest = V9 / "compare"
    dest.mkdir(parents=True, exist_ok=True)
    folder = dest / name.replace(" ", "-")
    folder.mkdir(exist_ok=True)
    for i, im in enumerate(images):
        im.save(folder / f"{i:02d}.png")
    vf = "split[s0][s1];[s0]palettegen=reserve_transparent=1:stats_mode=diff[p];[s1][p]paletteuse=dither=none"
    subprocess.check_call([
        "ffmpeg", "-y", "-framerate", "4", "-i", str(folder / "%02d.png"),
        "-vf", vf, "-loop", "0", str(dest / f"{name.replace(' ', '-')}.gif"),
    ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def grid() -> None:
    cell_h = 110
    gap = 8
    label_w = 130
    head = 28
    cols = []
    for name, early, late in PAIRS:
        left = on_navy(fit(sample(frames_of(early), 6)[0] if False else frames_of(early)[0], cell_h))
        # a short strip reads better than one frame
        strip_a = strip(frames_of(early), cell_h)
        strip_b = strip(frames_of(late), cell_h)
        cols.append((name, strip_a, strip_b))
    col_w = max(a.width for _, a, _ in cols)
    width = label_w + col_w * 2 + gap * 3
    height = head + len(cols) * (cell_h + gap) + gap
    canvas = Image.new("RGB", (width, height), NAVY)
    draw = ImageDraw.Draw(canvas)
    draw.text((label_w, 6), "earliest today", fill=(200, 204, 232))
    draw.text((label_w + col_w + gap, 6), "latest", fill=(255, 241, 232))
    y = head
    for name, a, b in cols:
        draw.text((8, y + 8), name, fill=(255, 241, 232))
        canvas.paste(a, (label_w, y))
        canvas.paste(b, (label_w + col_w + gap, y))
        y += cell_h + gap
    canvas.save(V9 / "comparison_today.png")


def strip(frames: list[Image.Image], height: int) -> Image.Image:
    picked = sample(frames, 6)
    tiles = [on_navy(fit(f, height)) for f in picked]
    w = sum(t.width for t in tiles)
    canvas = Image.new("RGB", (w, height), NAVY)
    x = 0
    for t in tiles:
        canvas.paste(t, (x, 0))
        x += t.width
    return canvas


def main() -> None:
    V9.mkdir(parents=True, exist_ok=True)
    for name, early, late in PAIRS:
        side_by_side(name, early, late)
        print(name, flush=True)
    grid()
    print("grid", V9 / "comparison_today.png", flush=True)


if __name__ == "__main__":
    main()
