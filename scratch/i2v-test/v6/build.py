#!/usr/bin/env python3
"""Round 6: slower loops from the clips we already have. No new provider calls."""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "v2"))
import postprocess as pp  # noqa: E402

V6 = ROOT / "v6"


def load_rgb(folder: Path) -> list[np.ndarray]:
    files = sorted(folder.glob("*.png"))
    return [np.array(Image.open(f).convert("RGB")) for f in files]


def key_frame(rgb: np.ndarray) -> np.ndarray:
    alpha = np.where(pp.near_key(rgb), np.uint8(0), np.uint8(255))
    return pp.clean_rim(np.dstack([rgb, alpha]))


def paw_fold(alpha: np.ndarray) -> float | None:
    """Toes minus ankle on the front leg. Negative means the paw folds backward."""
    mask = alpha > 0
    ys, xs = np.where(mask)
    if len(xs) < 40:
        return None
    y0, y1 = int(ys.min()), int(ys.max())
    span = max(1, y1 - y0)
    t0, t1 = y0 + int(span * 0.34), y0 + int(span * 0.68)
    torso_cols = np.where(mask[t0:t1 + 1])[1]
    if len(torso_cols) == 0:
        return None
    torso = int(torso_cols.mean())
    region = mask[y0 + int(span * 0.60):y1 + 1, torso - 10:]
    labeled, count = ndimage.label(region)
    best = None
    for label in range(1, count + 1):
        yy, xx = np.where(labeled == label)
        if len(xx) < 25:
            continue
        if best is None or xx.max() > best[0]:
            best = (int(xx.max()), xx, yy)
    if best is None:
        return None
    _, xx, yy = best
    ankle = float(xx[yy <= np.percentile(yy, 25)].mean())
    toes = float(xx[yy >= np.percentile(yy, 75)].mean())
    return toes - ankle


def place(frames: list[np.ndarray]) -> list[np.ndarray]:
    shifts = pp.lock_shifts(frames)
    boxes = [pp.content_box(f[:, :, 3]) for f in frames]
    if any(b is None for b in boxes):
        raise SystemExit("a frame keyed to nothing")
    boxes_t = [b for b in boxes if b is not None]
    pad = 4
    minx = min(b[0] + dx for b, (dx, _) in zip(boxes_t, shifts)) - pad
    miny = min(b[1] + dy for b, (_, dy) in zip(boxes_t, shifts)) - pad
    maxx = max(b[2] + dx for b, (dx, _) in zip(boxes_t, shifts)) + pad
    maxy = max(b[3] + dy for b, (_, dy) in zip(boxes_t, shifts)) + pad
    ch, cw = maxy - miny + 1, maxx - minx + 1
    placed = []
    for rgba, (dx, dy) in zip(frames, shifts):
        canvas = np.zeros((ch, cw, 4), np.uint8)
        h, w = rgba.shape[:2]
        x, y = dx - minx, dy - miny
        sx0, sy0 = max(0, -x), max(0, -y)
        sx1, sy1 = min(w, cw - x), min(h, ch - y)
        canvas[y + sy0:y + sy1, x + sx0:x + sx1] = rgba[sy0:sy1, sx0:sx1]
        placed.append(canvas)
    return placed


def finish(frames: list[np.ndarray], palette: np.ndarray | None, target_h: int | None) -> tuple[list[np.ndarray], list]:
    out = []
    qa = []
    for canvas in frames:
        im = Image.fromarray(canvas, "RGBA")
        if target_h and im.height != target_h:
            tw = max(8, int(round(im.width * target_h / im.height)))
            im = im.resize((tw, target_h), Image.Resampling.NEAREST)
        arr = np.array(im)
        if palette is not None and len(palette):
            rgb = pp.nearest(arr[:, :, :3], palette)
            alpha = pp.hard_alpha(arr[:, :, 3])
            pre = np.dstack([rgb, alpha])
        else:
            alpha = pp.hard_alpha(arr[:, :, 3])
            pre = np.dstack([arr[:, :, :3], alpha])
        before = pp.qa_rim(pre[:, :, :3], pre[:, :, 3])
        rgba = pp.clean_rim(pre, passes=3 if palette is not None else 4)
        after = pp.qa_rim(rgba[:, :, :3], rgba[:, :, 3])
        if after[0] > 0 or after[1] > 4:
            rgba = pp.clean_rim(rgba, passes=3)
            after = pp.qa_rim(rgba[:, :, :3], rgba[:, :, 3])
        qa.append({"before": list(before), "after": list(after)})
        out.append(rgba)
    return out, qa


def write_gifs(frames: list[np.ndarray], dest: Path) -> None:
    dest.mkdir(parents=True, exist_ok=True)
    folder = dest / "frames"
    folder.mkdir(exist_ok=True)
    images = [Image.fromarray(f, "RGBA") for f in frames]
    for i, im in enumerate(images):
        im.save(folder / f"{i:02d}.png")
    fw, fh = images[0].size
    sheet = Image.new("RGBA", (fw * len(images), fh), (0, 0, 0, 0))
    for i, im in enumerate(images):
        sheet.paste(im, (i * fw, 0), im)
    sheet.save(dest / "sheet.png")
    vf = "split[s0][s1];[s0]palettegen=reserve_transparent=1:stats_mode=diff[p];[s1][p]paletteuse=alpha_threshold=128:dither=none"
    for fps, name in ((8, "walk.gif"), (4, "walk_slow.gif")):
        subprocess.check_call([
            "ffmpeg", "-y", "-framerate", str(fps), "-i", str(folder / "%02d.png"),
            "-vf", vf, "-loop", "0", str(dest / name),
        ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def sample(pool: list[int], count: int) -> list[int]:
    if len(pool) <= count:
        return list(pool)
    return [pool[int(round(k * (len(pool) - 1) / (count - 1)))] for k in range(count)]


def build_cat() -> dict:
    folder = Path("/tmp/i2v/src/cat")
    if not folder.exists():
        pp.extract(ROOT / "raw.mp4", folder)
    rgbs = load_rgb(folder)
    alphas = [pp.rough_alpha(rgb) for rgb in rgbs]
    scores = [paw_fold(a) for a in alphas]
    dropped = [i for i, s in enumerate(scores) if s is not None and s < 0]
    # One full stride that does not include the folded paw at the end of the old loop.
    pool = [i for i in range(36, 73) if i not in dropped]
    picked = sample(pool, 12)
    keyed = [key_frame(rgbs[i]) for i in picked]
    placed = place(keyed)
    final, qa = finish(placed, None, None)
    write_gifs(final, V6 / "cat")
    report = {
        "name": "cat",
        "frames": picked,
        "droppedFoldedPaw": dropped,
        "fps": 8,
        "slowFps": 4,
        "qa": qa,
        "note": "Frames whose front paw toes sit behind the ankle are dropped, then 12 frames are taken from one stride.",
    }
    (V6 / "cat" / "qa.json").write_text(json.dumps(report, indent=2))
    print("cat", picked, "dropped", dropped, flush=True)
    return report


def dog_palette(path: Path) -> tuple[np.ndarray, int]:
    rgb = np.array(Image.open(path).convert("RGB"))
    green = pp.near_key(rgb) | pp.greenish_mask(rgb)
    colors = np.unique(rgb[~green].reshape(-1, 3), axis=0)
    ys, xs = np.where(~green)
    height = int(ys.max() - ys.min() + 1)
    return colors.astype(np.uint8), height


def build_dog() -> dict:
    folder = Path("/tmp/i2v/src/dog")
    if not folder.exists():
        pp.extract(ROOT / "v2" / "dog" / "raw.mp4", folder)
    rgbs = load_rgb(folder)
    palette, src_h = dog_palette(Path("/tmp/i2v/v6src/dog.png"))
    # Keep the dog near the size it was drawn, instead of crushing it to a 1px grid.
    target_h = max(160, int(src_h * 0.85))
    pool = list(range(0, 110))
    picked = sample(pool, 12)
    keyed = [key_frame(rgbs[i]) for i in picked]
    placed = place(keyed)
    final, qa = finish(placed, palette, target_h)
    write_gifs(final, V6 / "dog")
    report = {
        "name": "dog",
        "frames": picked,
        "paletteColors": int(len(palette)),
        "targetHeight": target_h,
        "sourceContentHeight": src_h,
        "frameSize": [int(final[0].shape[1]), int(final[0].shape[0])],
        "v4FrameSize": [133, 84],
        "qa": qa,
        "note": "Nearest-neighbour scale toward the source drawing, exact source colours, no k-means.",
    }
    (V6 / "dog" / "qa.json").write_text(json.dumps(report, indent=2))
    print("dog", picked, "size", report["frameSize"], "palette", len(palette), flush=True)
    return report


def build_fox() -> dict:
    folder = Path("/tmp/i2v/src/fox5")
    rgbs = load_rgb(folder)
    # One contact-pass-contact cycle measured from the foot clusters (frames 30 to 48).
    picked = sample(list(range(30, 49)), 12)
    keyed = [key_frame(rgbs[i]) for i in picked]
    placed = place(keyed)
    final, qa = finish(placed, None, None)
    write_gifs(final, V6 / "fox")
    report = {
        "name": "fox",
        "frames": picked,
        "cycle": [30, 48],
        "staff": "The staff stays in front of the robe on this cycle. Sampling the whole 4 s clip made the short step look like pedalling.",
        "fixableWithoutNewClip": True,
        "qa": qa,
    }
    (V6 / "fox" / "qa.json").write_text(json.dumps(report, indent=2))
    print("fox", picked, flush=True)
    return report


def build_knight() -> dict:
    src = ROOT / "v5" / "knight" / "frames"
    frames = [np.array(Image.open(src / f"{i:02d}.png").convert("RGBA")) for i in range(8)]
    write_gifs(frames, V6 / "knight")
    report = {
        "name": "knight",
        "frames": 8,
        "note": "Re-timed only. The walk stays stiff and needs a new clip.",
    }
    (V6 / "knight" / "qa.json").write_text(json.dumps(report, indent=2))
    print("knight retimed", flush=True)
    return report


def comparison() -> None:
    rows = []
    for name in ("cat", "dog", "fox", "knight"):
        rows.append((name, Image.open(V6 / name / "sheet.png").convert("RGBA")))
    # Dog v4 under the new dog, so the pixel scale can be compared.
    rows.insert(2, ("dog v4", Image.open(ROOT / "v4" / "dog" / "sheet.png").convert("RGBA")))
    thumb_h = 140
    gap = 8
    label_w = 72
    width = label_w + max(int(s.width * thumb_h / s.height) for _, s in rows)
    height = len(rows) * (thumb_h + gap) + gap
    canvas = Image.new("RGB", (width, height), (19, 26, 49))
    draw = ImageDraw.Draw(canvas)
    y = gap
    for name, sheet in rows:
        tw = int(sheet.width * thumb_h / sheet.height)
        thumb = sheet.resize((tw, thumb_h), Image.Resampling.NEAREST)
        canvas.paste(thumb, (label_w, y), thumb)
        draw.text((6, y + 8), name, fill=(255, 241, 232))
        y += thumb_h + gap
    canvas.save(V6 / "comparison.png")
    print("comparison", canvas.size, flush=True)


def main() -> None:
    V6.mkdir(parents=True, exist_ok=True)
    build_cat()
    build_dog()
    build_fox()
    build_knight()
    comparison()


if __name__ == "__main__":
    main()
