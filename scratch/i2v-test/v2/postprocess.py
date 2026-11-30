#!/usr/bin/env python3
"""I2V walk post-process: key holes, defringe, loop, align, pixelize.

Scratch only. Not the production animation pipeline.
"""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

QA_THRESHOLD = 8
KEY = np.array([0, 255, 0], np.int16)


def run(cmd: list[str]) -> None:
    subprocess.check_call(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def load_rgba(path: Path) -> np.ndarray:
    return np.array(Image.open(path).convert("RGBA"))


def opaque_colors(src: np.ndarray) -> np.ndarray:
    px = src[src[:, :, 3] > 200][:, :3]
    if len(px) == 0:
        return np.zeros((0, 3), np.uint8)
    return np.unique(px.reshape(-1, 3), axis=0)


def pixel_scale(src: np.ndarray) -> tuple[bool, int, np.ndarray]:
    """Pixel art when the opaque palette is small or pixels repeat in blocks."""
    colors = opaque_colors(src)
    h, w = src.shape[:2]
    runs: list[int] = []
    a = src[:, :, 3]
    rgb = src[:, :, :3]
    for y in range(0, h, max(1, h // 48)):
        x = 0
        while x < w:
            if a[y, x] < 200:
                x += 1
                continue
            x2 = x + 1
            while x2 < w and a[y, x2] >= 200 and np.array_equal(rgb[y, x2], rgb[y, x]):
                x2 += 1
            runs.append(x2 - x)
            x = x2
    if not runs:
        return False, 1, colors
    vals, counts = np.unique(runs, return_counts=True)
    mode = int(vals[counts.argmax()])
    share = float(counts.max() / counts.sum())
    pixel = len(colors) <= 64 or (mode >= 2 and share > 0.55 and len(colors) <= 256)
    scale = mode if pixel and mode >= 2 else 1
    return pixel, scale, colors


def kmeans(colors: np.ndarray, k: int, seed: int = 3) -> np.ndarray:
    pts = colors.astype(np.float32)
    if len(pts) <= k:
        return colors.astype(np.uint8)
    rng = np.random.default_rng(seed)
    centers = pts[rng.choice(len(pts), k, replace=False)]
    for _ in range(12):
        d = ((pts[:, None, :] - centers[None, :, :]) ** 2).sum(2)
        lab = d.argmin(1)
        nxt = np.stack([pts[lab == i].mean(0) if np.any(lab == i) else centers[i] for i in range(k)])
        if np.allclose(nxt, centers, atol=0.5):
            break
        centers = nxt
    return np.clip(np.round(centers), 0, 255).astype(np.uint8)


def palette_for(src: np.ndarray, pixel: bool, colors: np.ndarray) -> np.ndarray:
    if pixel:
        if len(colors) <= 48:
            return colors.astype(np.uint8)
        return kmeans(colors, 24)
    opaque = src[src[:, :, 3] > 200][:, :3]
    if len(opaque) == 0:
        return np.zeros((0, 3), np.uint8)
    if len(opaque) > 8000:
        rng = np.random.default_rng(0)
        opaque = opaque[rng.choice(len(opaque), 8000, replace=False)]
    return kmeans(opaque, 24)


def nearest(rgb: np.ndarray, palette: np.ndarray) -> np.ndarray:
    flat = rgb.reshape(-1, 3).astype(np.int16)
    pal = palette.astype(np.int16)
    # chunk so a 480px frame does not allocate a giant distance cube
    out = np.empty((len(flat), 3), np.uint8)
    step = 8192
    for i in range(0, len(flat), step):
        chunk = flat[i:i + step]
        d = ((chunk[:, None, :] - pal[None, :, :]) ** 2).sum(2)
        out[i:i + step] = palette[d.argmin(1)]
    return out.reshape(rgb.shape)


def near_key(rgb: np.ndarray) -> np.ndarray:
    d = np.abs(rgb.astype(np.int16) - KEY).sum(2)
    return d <= 90


def near_white(rgb: np.ndarray) -> np.ndarray:
    mx = rgb.max(2)
    mn = rgb.min(2)
    return (mn >= 220) & ((mx - mn) <= 36)


def dist_to_palette(rgb: np.ndarray, palette: np.ndarray) -> np.ndarray:
    if len(palette) == 0:
        return np.full(rgb.shape[:2], 999, np.int16)
    flat = rgb.reshape(-1, 3).astype(np.int16)
    pal = palette.astype(np.int16)
    best = np.empty(len(flat), np.int16)
    step = 8192
    for i in range(0, len(flat), step):
        chunk = flat[i:i + step]
        d = np.abs(chunk[:, None, :] - pal[None, :, :]).sum(2)
        best[i:i + step] = d.min(1)
    return best.reshape(rgb.shape[:2])


def flood_outside(alpha: np.ndarray) -> np.ndarray:
    """True for transparent pixels reachable from the border."""
    h, w = alpha.shape
    outside = np.zeros((h, w), bool)
    stack = []
    for x in range(w):
        stack.append((x, 0))
        stack.append((x, h - 1))
    for y in range(h):
        stack.append((0, y))
        stack.append((w - 1, y))
    while stack:
        x, y = stack.pop()
        if x < 0 or y < 0 or x >= w or y >= h or outside[y, x] or alpha[y, x] > 0:
            continue
        outside[y, x] = True
        stack.extend(((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)))
    return outside


def clear_components(mask: np.ndarray, keep_if_touches_outside: np.ndarray | None, max_area: int) -> np.ndarray:
    """Return pixels of `mask` that belong to a component to delete."""
    h, w = mask.shape
    seen = np.zeros_like(mask, bool)
    kill = np.zeros_like(mask, bool)
    ys, xs = np.where(mask)
    for y0, x0 in zip(ys.tolist(), xs.tolist()):
        if seen[y0, x0]:
            continue
        stack = [(x0, y0)]
        seen[y0, x0] = True
        comp = []
        touches = False
        while stack:
            x, y = stack.pop()
            comp.append((x, y))
            for nx, ny in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
                if nx < 0 or ny < 0 or nx >= w or ny >= h:
                    touches = True
                    continue
                if keep_if_touches_outside is not None and keep_if_touches_outside[ny, nx]:
                    touches = True
                if mask[ny, nx] and not seen[ny, nx]:
                    seen[ny, nx] = True
                    stack.append((nx, ny))
        if (not touches) and len(comp) <= max_area:
            for x, y in comp:
                kill[y, x] = True
    return kill


def interior_color(rgb: np.ndarray, alpha: np.ndarray) -> np.ndarray:
    """For every pixel, the color of the most interior opaque neighbor in a 5x5."""
    h, w = rgb.shape[:2]
    score = np.zeros((h, w), np.uint8)
    opaque = alpha > 0
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            if dx == 0 and dy == 0:
                continue
            score[max(0, dy):h + min(0, dy), max(0, dx):w + min(0, dx)] += opaque[max(0, -dy):h - min(0, dy), max(0, -dx):w - min(0, dx)]
    best_s = np.full((h, w), -1, np.int16)
    best = rgb.copy()
    for dy in range(-2, 3):
        for dx in range(-2, 3):
            if dx == 0 and dy == 0:
                continue
            ys = slice(max(0, dy), h + min(0, dy))
            xs = slice(max(0, dx), w + min(0, dx))
            src_y = slice(max(0, -dy), h - min(0, dy))
            src_x = slice(max(0, -dx), w - min(0, dx))
            sc = score[src_y, src_x].astype(np.int16)
            ok = opaque[src_y, src_x] & (sc > best_s[ys, xs])
            best_s[ys, xs] = np.where(ok, sc, best_s[ys, xs])
            best[ys, xs] = np.where(ok[:, :, None], rgb[src_y, src_x], best[ys, xs])
    return best


def touches_transparent(alpha: np.ndarray) -> np.ndarray:
    h, w = alpha.shape
    zero = alpha == 0
    edge = np.zeros((h, w), bool)
    edge[:, 1:] |= zero[:, :-1]
    edge[:, :-1] |= zero[:, 1:]
    edge[1:, :] |= zero[:-1, :]
    edge[:-1, :] |= zero[1:, :]
    edge[0, :] = edge[-1, :] = edge[:, 0] = edge[:, -1] = True
    return edge & (alpha > 0)


def key_frame(rgb: np.ndarray, palette: np.ndarray, pixel: bool) -> tuple[np.ndarray, int]:
    """Return RGBA and the pre-fix offender count."""
    h, w = rgb.shape[:2]
    green = near_key(rgb)
    white = near_white(rgb)
    alpha = np.where(green, 0, 255).astype(np.uint8)
    # Enclosed near-white / leftover near-key islands, including ones that match
    # a white in the source palette. A muzzle touches the outside and stays.
    outside = flood_outside(alpha)
    hole_mask = white & (alpha > 0)
    area_cap = max(12, (h * w) // 8)
    holes = clear_components(hole_mask, outside, area_cap)
    alpha[holes] = 0
    # Semi-transparent fringe does not exist yet (binary from the key). Erode
    # one pixel of edge spill, then recolor whatever spill is still on the rim.
    before = qa_count(rgb, alpha, palette)
    edge = touches_transparent(alpha)
    spill_green = edge & near_key(rgb)
    inward = interior_color(rgb, alpha)
    inward_white = near_white(inward)
    spill_white = edge & white & ~inward_white
    # also erode a 1px rim that is closer to the key than to the source palette
    if len(palette):
        far = dist_to_palette(rgb, palette) > 36
        spill_far = edge & far & (near_key(rgb) | white)
    else:
        spill_far = np.zeros((h, w), bool)
    erode = spill_green | spill_white | spill_far
    alpha[erode] = 0
    edge = touches_transparent(alpha)
    inward = interior_color(rgb, np.where(alpha > 0, 255, 0))
    recolor = edge & (near_key(rgb) | (white & ~near_white(inward)))
    rgb = rgb.copy()
    rgb[recolor] = inward[recolor]
    if pixel:
        alpha = np.where(alpha >= 128, 255, 0).astype(np.uint8)
    else:
        alpha = np.where(alpha >= 128, 255, 0).astype(np.uint8)
    # orphan pixels
    opaque = alpha > 0
    friends = np.zeros_like(opaque)
    friends[:, 1:] |= opaque[:, :-1]
    friends[:, :-1] |= opaque[:, 1:]
    friends[1:, :] |= opaque[:-1, :]
    friends[:-1, :] |= opaque[1:, :]
    alpha[opaque & ~friends] = 0
    return np.dstack([rgb, alpha]), before


def qa_count(rgb: np.ndarray, alpha: np.ndarray, palette: np.ndarray) -> int:
    """Opaque near-white or near-key pixels on a rim or inside a hole, and not a source color."""
    white = near_white(rgb)
    key = near_key(rgb)
    suspect = (white | key) & (alpha > 0)
    if len(palette):
        own = dist_to_palette(rgb, palette) <= 18
        # source whites on the silhouette are allowed; off-palette and key colors are not
        suspect = suspect & (~own | key)
    edge = touches_transparent(alpha)
    outside = flood_outside(alpha)
    holes = clear_components(suspect, outside, max(12, rgb.shape[0] * rgb.shape[1]))
    return int((suspect & (edge | holes)).sum())


def fix_offenders(rgba: np.ndarray, palette: np.ndarray) -> np.ndarray:
    rgb = rgba[:, :, :3].copy()
    alpha = rgba[:, :, 3].copy()
    white = near_white(rgb)
    key = near_key(rgb)
    edge = touches_transparent(alpha)
    inward = interior_color(rgb, alpha)
    kill = (alpha > 0) & (key | (white & edge & ~near_white(inward)))
    if len(palette):
        own = dist_to_palette(rgb, palette) <= 18
        kill = kill & (~own | key)
    alpha[kill] = 0
    # recolor a remaining rim instead of eating a matched color
    edge = touches_transparent(alpha)
    inward = interior_color(rgb, alpha)
    recolor = edge & (near_key(rgb) | (white & ~near_white(inward)))
    rgb[recolor] = inward[recolor]
    return np.dstack([rgb, alpha])


def content_box(alpha: np.ndarray) -> tuple[int, int, int, int] | None:
    ys, xs = np.where(alpha > 0)
    if len(xs) == 0:
        return None
    return int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())


def centroid_x(alpha: np.ndarray, box: tuple[int, int, int, int]) -> float:
    x0, y0, x1, y1 = box
    band0 = y0 + int((y1 - y0) * 0.2)
    band1 = y0 + int((y1 - y0) * 0.7)
    sl = alpha[band0:band1 + 1, x0:x1 + 1] > 0
    xs = np.where(sl)[1]
    if len(xs) == 0:
        return (x0 + x1) / 2
    return float(xs.mean() + x0)


def choose_loop(frames: list[np.ndarray]) -> tuple[list[int], dict]:
    def thumb(im: np.ndarray) -> np.ndarray:
        small = np.array(Image.fromarray(im[:, :, :3], "RGB").resize((96, 96), Image.Resampling.BOX)).astype(np.int16)
        green = near_key(small)
        small[green] = 0
        return small

    thumbs = [thumb(np.dstack([f, np.full(f.shape[:2], 255, np.uint8)])) if f.shape[2] == 3 else thumb(f) for f in frames]
    # frames here are RGB
    n = len(frames)
    dist = [float(np.abs(thumbs[i] - thumbs[0]).mean()) for i in range(n)]
    start = max(8, n // 12)
    end = max(start + 1, n - max(6, n // 10))
    window = list(range(start, end))
    cut = min(window, key=lambda i: dist[i]) if window else n - 1
    if dist[cut] > 28:
        cut = end - 1
    # drop near-duplicates inside the cycle, then take 8
    kept = [0]
    for i in range(1, cut):
        if dist_pair(thumbs, kept[-1], i) >= 3.5:
            kept.append(i)
    if len(kept) < 8:
        kept = list(range(0, max(cut, 1)))
    if len(kept) == 0:
        kept = [0]
    picks = [kept[int(round(i * (len(kept) - 1) / 7))] for i in range(8)]
    # unique, preserve order
    uniq = []
    for p in picks:
        if p not in uniq:
            uniq.append(p)
    while len(uniq) < 8 and len(uniq) < len(kept):
        for c in kept:
            if c not in uniq:
                uniq.append(c)
            if len(uniq) == 8:
                break
    info = {"frames": n, "cut": int(cut), "cutDistance": round(dist[cut], 2), "picked": uniq[:8]}
    return uniq[:8], info


def dist_pair(thumbs: list[np.ndarray], a: int, b: int) -> float:
    return float(np.abs(thumbs[a] - thumbs[b]).mean())


def extract(video: Path, dest: Path) -> list[Path]:
    if dest.exists():
        shutil.rmtree(dest)
    dest.mkdir(parents=True)
    run(["ffmpeg", "-y", "-i", str(video), "-vsync", "0", str(dest / "%04d.png")])
    return sorted(dest.glob("*.png"))


def process(name: str, video: Path, source: Path, out: Path) -> dict:
    src = load_rgba(source)
    pixel, scale, colors = pixel_scale(src)
    palette = palette_for(src, pixel, colors)
    paths = extract(video, Path("/tmp/i2v/extract") / name)
    rgbs = [np.array(Image.open(p).convert("RGB")) for p in paths]
    idxs, loop = choose_loop(rgbs)
    keyed = []
    before = []
    for i in idxs:
        rgba, pre = key_frame(rgbs[i], palette, pixel)
        keyed.append(rgba)
        before.append(pre)
    boxes = [content_box(f[:, :, 3]) for f in keyed]
    if any(b is None for b in boxes):
        raise SystemExit(f"{name}: a frame keyed to nothing")
    boxes_t = [b for b in boxes if b is not None]
    cxs = [centroid_x(f[:, :, 3], b) for f, b in zip(keyed, boxes_t)]
    bottoms = [b[3] for b in boxes_t]
    target_x = float(np.median(cxs))
    target_b = float(np.median(bottoms))
    shifts = [(int(round(target_x - cx)), int(round(target_b - btm))) for cx, btm in zip(cxs, bottoms)]
    pad = 4
    minx = min(b[0] + dx for b, (dx, _) in zip(boxes_t, shifts)) - pad
    miny = min(b[1] + dy for b, (_, dy) in zip(boxes_t, shifts)) - pad
    maxx = max(b[2] + dx for b, (dx, _) in zip(boxes_t, shifts)) + pad
    maxy = max(b[3] + dy for b, (_, dy) in zip(boxes_t, shifts)) + pad
    cw, ch = maxx - minx + 1, maxy - miny + 1
    placed = []
    for rgba, (dx, dy) in zip(keyed, shifts):
        canvas = np.zeros((ch, cw, 4), np.uint8)
        h, w = rgba.shape[:2]
        x = dx - minx
        y = dy - miny
        # paste within bounds
        sx0, sy0 = max(0, -x), max(0, -y)
        sx1, sy1 = min(w, cw - x), min(h, ch - y)
        canvas[y + sy0:y + sy1, x + sx0:x + sx1] = rgba[sy0:sy1, sx0:sx1]
        placed.append(canvas)
    src_box = content_box(src[:, :, 3])
    src_h = (src_box[3] - src_box[1] + 1) / scale if src_box else placed[0].shape[0]
    vid_h = float(np.median([b[3] - b[1] + 1 for b in boxes_t]))
    if pixel:
        out_h = max(8, int(round(src_h * (ch / vid_h))))
        out_w = max(8, int(round(cw * out_h / ch)))
        final = []
        for canvas in placed:
            im = Image.fromarray(canvas, "RGBA").resize((out_w, out_h), Image.Resampling.NEAREST)
            arr = np.array(im)
            rgb = nearest(arr[:, :, :3], palette)
            alpha = np.where(arr[:, :, 3] >= 128, 255, 0).astype(np.uint8)
            rgb[alpha == 0] = 0
            opaque = alpha > 0
            friends = np.zeros_like(opaque)
            friends[:, 1:] |= opaque[:, :-1]
            friends[:, :-1] |= opaque[:, 1:]
            friends[1:, :] |= opaque[:-1, :]
            friends[:-1, :] |= opaque[1:, :]
            alpha[opaque & ~friends] = 0
            final.append(np.dstack([rgb, alpha]))
    else:
        final = []
        for canvas in placed:
            im = Image.fromarray(canvas[:, :, :3], "RGB").filter(ImageFilter.UnsharpMask(radius=1.4, percent=170, threshold=2))
            rgb = np.array(im)
            alpha = np.where(canvas[:, :, 3] >= 128, 255, 0).astype(np.uint8)
            final.append(np.dstack([rgb, alpha]))
    counts_before = []
    counts_after = []
    fixed = []
    for frame, pre in zip(final, before):
        pre_final = qa_count(frame[:, :, :3], frame[:, :, 3], palette if pixel else opaque_colors(src))
        # painterly uses the source colors only as a loose reference; key colors always count
        cur = frame
        after = pre_final
        if after > QA_THRESHOLD:
            cur = fix_offenders(cur, palette if pixel else opaque_colors(src))
            after = qa_count(cur[:, :, :3], cur[:, :, 3], palette if pixel else opaque_colors(src))
        counts_before.append(int(pre_final))
        counts_after.append(int(after))
        fixed.append(cur)
        _ = pre
    out.mkdir(parents=True, exist_ok=True)
    frames_dir = out / "frames"
    frames_dir.mkdir(exist_ok=True)
    images = [Image.fromarray(f, "RGBA") for f in fixed]
    for i, im in enumerate(images):
        im.save(frames_dir / f"{i:02d}.png")
    fw, fh = images[0].size
    sheet = Image.new("RGBA", (fw * len(images), fh), (0, 0, 0, 0))
    for i, im in enumerate(images):
        sheet.paste(im, (i * fw, 0), im)
    sheet.save(out / "sheet.png")
    run([
        "ffmpeg", "-y", "-framerate", "10", "-i", str(frames_dir / "%02d.png"),
        "-vf", "split[s0][s1];[s0]palettegen=reserve_transparent=1:stats_mode=diff[p];[s1][p]paletteuse=alpha_threshold=128:dither=none",
        "-loop", "0", str(out / "walk.gif"),
    ])
    report = {
        "name": name,
        "pixelArt": pixel,
        "pixelScale": scale,
        "palette": int(len(palette)) if pixel else None,
        "frameSize": [fw, fh],
        "loop": loop,
        "shifts": shifts,
        "qaThreshold": QA_THRESHOLD,
        "qaBefore": counts_before,
        "qaAfter": counts_after,
        "qaPass": all(c <= QA_THRESHOLD for c in counts_after),
    }
    (out / "qa.json").write_text(json.dumps(report, indent=2))
    print(json.dumps(report))
    return report


def grid(root: Path) -> None:
    names = ["cat", "dog", "knight", "witch", "fox"]
    rows = []
    for name in names:
        sheet = Image.open(root / name / "sheet.png").convert("RGBA")
        rows.append((name, sheet))
    thumb_h = 120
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
        draw.text((8, y + thumb_h // 2 - 6), name, fill=(255, 241, 232))
        y += thumb_h + gap
    canvas.save(root / "comparison.png")
    print("grid", canvas.size)


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--name")
    p.add_argument("--video")
    p.add_argument("--source")
    p.add_argument("--out")
    p.add_argument("--grid", type=Path)
    args = p.parse_args()
    if args.grid:
        grid(args.grid)
        return
    process(args.name, Path(args.video), Path(args.source), Path(args.out))


if __name__ == "__main__":
    main()
