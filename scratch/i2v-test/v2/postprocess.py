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
from scipy import ndimage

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
    return kmeans(opaque, 32)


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
    empty = alpha == 0
    labels, _ = ndimage.label(empty)
    border = np.unique(np.concatenate([labels[0, :], labels[-1, :], labels[:, 0], labels[:, -1]]))
    border = border[border != 0]
    return np.isin(labels, border)


def clear_components(mask: np.ndarray, keep_if_touches_outside: np.ndarray | None, max_area: int) -> np.ndarray:
    """Pixels of `mask` in an enclosed component no larger than `max_area`."""
    labels, n = ndimage.label(mask)
    kill = np.zeros_like(mask, bool)
    if n == 0:
        return kill
    touch = ndimage.binary_dilation(keep_if_touches_outside) if keep_if_touches_outside is not None else np.zeros_like(mask)
    for i in range(1, n + 1):
        comp = labels == i
        if int(comp.sum()) > max_area:
            continue
        if comp[0].any() or comp[-1].any() or comp[:, 0].any() or comp[:, -1].any():
            continue
        if touch is not None and np.any(comp & touch):
            continue
        kill[comp] = True
    return kill


def interior_color(rgb: np.ndarray, alpha: np.ndarray) -> np.ndarray:
    """For every pixel, the color of the most interior opaque neighbor in a 5x5."""
    h, w = alpha.shape
    opaque = alpha > 0
    score = np.zeros((h, w), np.int16)
    if h > 2 and w > 2:
        core = score[1:-1, 1:-1]
        o = opaque
        core += o[:-2, 1:-1] + o[2:, 1:-1] + o[1:-1, :-2] + o[1:-1, 2:]
        core += o[:-2, :-2] + o[:-2, 2:] + o[2:, :-2] + o[2:, 2:]
    best_s = np.full((h, w), -1, np.int16)
    best = rgb.copy()
    for dy in range(-2, 3):
        for dx in range(-2, 3):
            if dx == 0 and dy == 0:
                continue
            y0, x0 = max(0, dy), max(0, dx)
            sy0, sx0 = max(0, -dy), max(0, -dx)
            hh = min(h - y0, h - sy0)
            ww = min(w - x0, w - sx0)
            sc = score[sy0:sy0 + hh, sx0:sx0 + ww]
            ok = opaque[sy0:sy0 + hh, sx0:sx0 + ww] & (sc > best_s[y0:y0 + hh, x0:x0 + ww])
            best_s[y0:y0 + hh, x0:x0 + ww] = np.where(ok, sc, best_s[y0:y0 + hh, x0:x0 + ww])
            best[y0:y0 + hh, x0:x0 + ww] = np.where(ok[:, :, None], rgb[sy0:sy0 + hh, sx0:sx0 + ww], best[y0:y0 + hh, x0:x0 + ww])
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
    # Enclosed light regions that belong to the sprite (a cream muzzle) stay.
    # Only foreign near-white, not in the source palette, is a hole.
    outside = flood_outside(alpha)
    own = dist_to_palette(rgb, palette) <= 48 if len(palette) else np.zeros((h, w), bool)
    hole_mask = white & (alpha > 0) & ~own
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
    """Near-key spill, plus near-white islands that are not in the source palette.

    A cream muzzle that matches the source is light and enclosed by the outline.
    It is part of the sprite, so it does not count.
    """
    key = near_key(rgb) & (alpha > 0)
    white = near_white(rgb) & (alpha > 0)
    own = dist_to_palette(rgb, palette) <= 48 if len(palette) else np.zeros(rgb.shape[:2], bool)
    foreign = (key | (white & ~own))
    if not foreign.any():
        return 0
    edge = touches_transparent(alpha)
    outside = flood_outside(alpha)
    holes = clear_components(foreign, outside, rgb.shape[0] * rgb.shape[1])
    return int((foreign & (edge | holes)).sum())


def fix_offenders(rgba: np.ndarray, palette: np.ndarray) -> np.ndarray:
    rgb = rgba[:, :, :3].copy()
    alpha = rgba[:, :, 3].copy()
    white = near_white(rgb)
    key = near_key(rgb)
    edge = touches_transparent(alpha)
    inward = interior_color(rgb, alpha)
    kill = (alpha > 0) & (key | (white & edge & ~near_white(inward)))
    if len(palette):
        own = dist_to_palette(rgb, palette) <= 48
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
    peak = max(range(1, n - 1), key=lambda i: dist[i])
    # Cut after the stride has happened, so the opening pose is not chosen as the loop point.
    start = max(peak, max(8, n // 12))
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


def greenish_mask(rgb: np.ndarray) -> np.ndarray:
    r = rgb[:, :, 0].astype(np.int16)
    g = rgb[:, :, 1].astype(np.int16)
    b = rgb[:, :, 2].astype(np.int16)
    return (g > r + 20) & (g > b + 20)


def luma_of(rgb: np.ndarray) -> np.ndarray:
    x = rgb.astype(np.float32)
    return 0.299 * x[:, :, 0] + 0.587 * x[:, :, 1] + 0.114 * x[:, :, 2]


def hard_alpha(alpha: np.ndarray) -> np.ndarray:
    return np.where(alpha >= 128, np.uint8(255), np.uint8(0))


def color_from_mask(rgb: np.ndarray, mask: np.ndarray, radius: int = 8) -> np.ndarray:
    """Nearest colour that sits on `mask`, searching outward up to `radius`."""
    h, w = mask.shape
    best_d = np.full((h, w), 999, np.int16)
    best = rgb.copy()
    for dy in range(-radius, radius + 1):
        for dx in range(-radius, radius + 1):
            if dx == 0 and dy == 0:
                continue
            dist = abs(dx) + abs(dy)
            if dist > radius:
                continue
            y0, x0 = max(0, dy), max(0, dx)
            sy0, sx0 = max(0, -dy), max(0, -dx)
            hh = min(h - y0, h - sy0)
            ww = min(w - x0, w - sx0)
            src = mask[sy0:sy0 + hh, sx0:sx0 + ww]
            closer = src & (dist < best_d[y0:y0 + hh, x0:x0 + ww])
            best_d[y0:y0 + hh, x0:x0 + ww] = np.where(closer, dist, best_d[y0:y0 + hh, x0:x0 + ww])
            best[y0:y0 + hh, x0:x0 + ww] = np.where(closer[:, :, None], rgb[sy0:sy0 + hh, sx0:sx0 + ww], best[y0:y0 + hh, x0:x0 + ww])
    return best


def rings(alpha: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    ring1 = touches_transparent(alpha)
    neigh = np.zeros_like(ring1)
    neigh[:, 1:] |= ring1[:, :-1]
    neigh[:, :-1] |= ring1[:, 1:]
    neigh[1:, :] |= ring1[:-1, :]
    neigh[:-1, :] |= ring1[1:, :]
    ring2 = (alpha > 0) & neigh & ~ring1
    return ring1, ring2


def clean_rim(rgba: np.ndarray, passes: int = 6) -> np.ndarray:
    """Peel a green or light halo off the silhouette, then recolour the next pixel in."""
    rgb = rgba[:, :, :3].copy()
    alpha = hard_alpha(rgba[:, :, 3])
    for _ in range(passes):
        ring1, ring2 = rings(alpha)
        zone = ring1 | ring2
        core = (alpha > 0) & ~zone
        if not core.any() or not zone.any():
            break
        inward = color_from_mask(rgb, core, 6)
        green = greenish_mask(rgb)
        dist = np.abs(rgb.astype(np.int16) - inward.astype(np.int16)).sum(2)
        luma = luma_of(rgb)
        iluma = luma_of(inward)
        light = (luma > iluma + 28) & (dist > 36)
        # Outer pixel of a halo is spill. The pixel under it is recoloured so the edge stays solid.
        kill = ring1 & (green | light)
        alpha[kill] = 0
        rgb[kill] = 0
        recolor = ring2 & (green | light)
        rgb[recolor] = inward[recolor]
        if not kill.any() and not recolor.any():
            break
    opaque = alpha > 0
    friends = np.zeros_like(opaque)
    friends[:, 1:] |= opaque[:, :-1]
    friends[:, :-1] |= opaque[:, 1:]
    friends[1:, :] |= opaque[:-1, :]
    friends[:-1, :] |= opaque[1:, :]
    alpha[opaque & ~friends] = 0
    # Last sweep: any green left on the rim goes, and a clearly lighter rim is pulled back to the body.
    for _ in range(4):
        ring = touches_transparent(alpha)
        core = (alpha > 0) & ~ring
        if not ring.any() or not core.any():
            break
        inward = color_from_mask(rgb, core, 8)
        green = ring & greenish_mask(rgb)
        gap = luma_of(rgb) - luma_of(inward)
        light = ring & ~green & (gap > 52)
        alpha[green] = 0
        rgb[green] = 0
        rgb[light] = inward[light]
        if not green.any() and int(light.sum()) <= 4:
            break
    rgb[alpha == 0] = 0
    return np.dstack([rgb, alpha])


def qa_rim(rgb: np.ndarray, alpha: np.ndarray) -> tuple[int, int]:
    """Greenish rim pixels, and rim pixels clearly lighter than the body inside them."""
    ring1 = touches_transparent(alpha)
    core = (alpha > 0) & ~ring1
    if not ring1.any() or not core.any():
        return 0, 0
    inward = color_from_mask(rgb, core, 6)
    green = ring1 & greenish_mask(rgb)
    light = ring1 & ~green & (luma_of(rgb) > luma_of(inward) + 52)
    return int(green.sum()), int(light.sum())


def measure_pose(alpha: np.ndarray) -> tuple[float, float, float, float, float, float] | None:
    """Torso x, head x, left-foot x, right-foot x, left-foot y, right-foot y."""
    box = content_box(alpha)
    if box is None:
        return None
    x0, y0, x1, y1 = box
    span = max(1, y1 - y0)
    t0 = y0 + int(span * 0.22)
    t1 = y0 + int(span * 0.62)
    region = alpha[t0:t1 + 1, x0:x1 + 1] > 0
    xs = np.where(region)[1]
    torso = float(xs.mean() + x0) if len(xs) else (x0 + x1) / 2
    h1 = y0 + int(span * 0.30)
    head_r = alpha[y0:h1 + 1, x0:x1 + 1] > 0
    hxs = np.where(head_r)[1]
    head = float(hxs.mean() + x0) if len(hxs) else torso
    f0 = y0 + int(span * 0.70)
    feet = alpha[f0:y1 + 1, :] > 0
    fys, fxs = np.where(feet)
    if len(fxs) < 4:
        return torso, head, torso, torso, float(y1), float(y1)
    left = fxs < torso
    right = ~left

    def side(sel: np.ndarray) -> tuple[float, float]:
        if int(sel.sum()) < 3:
            return torso, float(y1)
        # fys is relative to the feet crop; the ground lock needs image y.
        return float(np.median(fxs[sel])), float(np.median(fys[sel]) + f0)

    left_x, left_y = side(left)
    right_x, right_y = side(right)
    return torso, head, left_x, right_x, left_y, right_y


def facing_sign(alpha: np.ndarray) -> int:
    """The head reaches the outer silhouette at mid-height. A tail usually sticks out above that."""
    box = content_box(alpha)
    if box is None:
        return 1
    x0, y0, x1, y1 = box
    span = max(1, y1 - y0)
    ya, yb = y0 + int(span * 0.25), y0 + int(span * 0.55)
    cols = np.where((alpha[ya:yb + 1] > 0).any(axis=0))[0]
    if len(cols) == 0:
        return 1
    mid_left, mid_right = int(cols[0]), int(cols[-1])
    gap_right = x1 - mid_right
    gap_left = mid_left - x0
    if abs(gap_right - gap_left) < 12:
        return 0
    return 1 if gap_right <= gap_left else -1


def _erode_mask(alpha: np.ndarray, times: int = 3) -> np.ndarray:
    """Drop a thin sword or broom so it cannot be read as a tail."""
    er = alpha > 0
    struct = ndimage.generate_binary_structure(2, 1)
    for _ in range(times):
        nxt = ndimage.binary_erosion(er, structure=struct)
        if int(nxt.sum()) < 40:
            break
        er = nxt
    return er


def _snout_sign(alpha: np.ndarray) -> int:
    """Which way the upper body sticks out from the torso. A muzzle beats a rump."""
    box = content_box(alpha)
    if box is None:
        return 0
    x0, y0, x1, y1 = box
    span = max(1, y1 - y0)
    t0, t1 = y0 + int(span * 0.32), y0 + int(span * 0.62)
    txs = np.where(alpha[t0:t1 + 1] > 0)[1]
    if len(txs) == 0:
        return 0
    torso = float(txs.mean())
    s0, s1 = y0 + int(span * 0.22), y0 + int(span * 0.40)
    cols = np.where((alpha[s0:s1 + 1] > 0).any(axis=0))[0]
    if len(cols) == 0:
        return 0
    right = float(cols[-1]) - torso
    left = torso - float(cols[0])
    if abs(right - left) < 6:
        return 0
    return 1 if right > left else -1


def _low_tip(alpha: np.ndarray) -> int:
    """+1 when only the right tip hangs in the lower half (a tail), -1 for the left."""
    box = content_box(alpha)
    if box is None:
        return 0
    x0, y0, x1, y1 = box
    span = max(1.0, float(y1 - y0))

    def yrel(x: int) -> float:
        col = np.where(alpha[:, x] > 0)[0]
        if len(col) == 0:
            return 0.5
        return (float(np.median(col)) - y0) / span

    left, right = yrel(x0), yrel(x1)
    if right > 0.55 and left <= 0.55:
        return 1
    if left > 0.55 and right <= 0.55:
        return -1
    return 0


def _majority(votes: list[int]) -> int:
    nz = [v for v in votes if v]
    if len(nz) < max(3, len(votes) // 4):
        return 0
    return 1 if sum(nz) > 0 else -1


def resolve_facing(alphas: list[np.ndarray]) -> tuple[int, dict]:
    """Face direction. A low tail must not outvote the head, and a thin weapon is eroded first."""
    sil: list[int] = []
    snout: list[int] = []
    low_right = 0
    low_left = 0
    for alpha in alphas:
        if content_box(alpha) is None:
            continue
        eroded = np.where(_erode_mask(alpha), np.uint8(255), np.uint8(0))
        sil.append(facing_sign(eroded))
        snout.append(_snout_sign(alpha))
        tip = _low_tip(alpha)
        low_right += int(tip == 1)
        low_left += int(tip == -1)
    sil_s = _majority(sil)
    sn_s = _majority(snout)
    n = max(1, len(sil))
    # The side that only sticks out down low is a tail. It stretches the bbox the wrong way.
    if low_right > n * 0.4 and sil_s < 0:
        sil_s = 0
    if low_left > n * 0.4 and sil_s > 0:
        sil_s = 0
    facing = sil_s if sil_s != 0 else sn_s
    return facing, {
        "silhouette": sil_s,
        "snout": sn_s,
        "lowTailRight": low_right,
        "lowTailLeft": low_left,
    }


def _slide(values: list[float | None]) -> tuple[float, int]:
    """Sum of the small steps. A new foot landing is a jump and is not stance."""
    vals = [v for v in values if v is not None]
    if len(vals) < 6:
        return 0.0, 0
    deltas = np.diff(np.array(vals, np.float32))
    span = float(np.ptp(vals)) or 1.0
    thresh = max(8.0, 0.22 * span)
    slides = deltas[np.abs(deltas) < thresh]
    if len(slides) < 3:
        return 0.0, 0
    return float(slides.sum()), int(len(slides))


def _leading_contact(alpha: np.ndarray, facing: int) -> float | None:
    ys, xs = np.where(alpha > 0)
    if len(xs) < 8:
        return None
    y0, y1 = int(ys.min()), int(ys.max())
    x0, x1 = int(xs.min()), int(xs.max())
    span = max(1, y1 - y0)
    t0, t1 = y0 + int(span * 0.34), y0 + int(span * 0.68)
    txs = np.where(alpha[t0:t1 + 1] > 0)[1]
    torso = float(txs.mean()) if len(txs) else (x0 + x1) / 2.0
    ground = alpha[max(0, y1 - 2):y1 + 1] > 0
    cols = np.where(ground.any(axis=0))[0]
    cols = cols[(cols >= x0) & (cols <= x1)]
    if len(cols) < 2:
        return None
    tip = float(cols[-1] if facing >= 0 else cols[0])
    return tip - torso


def leg_direction(alphas: list[np.ndarray]) -> dict:
    """During stance the planted foot travels backward, opposite the facing direction."""
    usable = [a for a in alphas if content_box(a) is not None]
    facing, signals = resolve_facing(usable)
    lead = [_leading_contact(a, facing if facing != 0 else 1) for a in alphas]
    total, samples = _slide(lead)
    if facing == 0 or samples < 4:
        matches = None
    else:
        # Facing right: the front contact must creep left. Facing left: it must creep right.
        matches = (facing > 0 and total < 0) or (facing < 0 and total > 0)
    name = "unclear" if facing == 0 else ("right" if facing > 0 else "left")
    return {
        "facing": name,
        "facingSign": facing,
        "facingSignals": signals,
        "stanceDelta": round(total, 2),
        "samples": samples,
        "matchesFacing": matches,
    }


def identity_of(frame: np.ndarray, reference: np.ndarray) -> dict:
    """How far a frame drifted from the profile that went into the video.

    A new character, a second figure, or a big change of shape fails. A leg
    changing pose does not: the test uses colour distance and the outline box,
    not the pixels of the feet.
    """
    def box(alpha: np.ndarray) -> tuple[int, int, int, int] | None:
        return content_box(alpha)

    fa = frame[:, :, 3]
    # Reference may be an opaque white plate. Treat near-white as empty.
    rgb_r = reference[:, :, :3]
    if reference.shape[2] == 4:
        ra = reference[:, :, 3] > 16
    else:
        ra = np.zeros(reference.shape[:2], bool)
    white = (rgb_r.min(2) >= 215) & ((rgb_r.max(2) - rgb_r.min(2)) <= 36)
    ra = ra & ~white if reference.shape[2] == 4 else ~white
    fb = box(fa)
    # Build a fake alpha for the reference box.
    ref_alpha = np.where(ra, np.uint8(255), np.uint8(0))
    rb = box(ref_alpha)
    if fb is None or rb is None:
        return {"ok": False, "reason": "empty"}
    fw, fh = fb[2] - fb[0] + 1, fb[3] - fb[1] + 1
    rw, rh = rb[2] - rb[0] + 1, rb[3] - rb[1] + 1
    aspect = (fw / fh) / (rw / rh)
    src_cols = np.unique(rgb_r[ra].reshape(-1, 3), axis=0)
    if len(src_cols) > 48:
        src_cols = kmeans(src_cols, 24)
    fr = frame[:, :, :3]
    opaque = fa > 0
    sample = fr[opaque]
    if len(sample) > 4000:
        sample = sample[np.random.default_rng(1).choice(len(sample), 4000, replace=False)]
    flat = sample.astype(np.int16)
    pal = src_cols.astype(np.int16)
    # Chunk the distance so a large frame stays small in memory.
    dist = np.empty(len(flat), np.int16)
    step = 1024
    for i in range(0, len(flat), step):
        chunk = flat[i:i + step]
        dist[i:i + step] = np.abs(chunk[:, None, :] - pal[None, :, :]).sum(2).min(1)
    median = float(np.median(dist))
    # A second figure is a blob well away from the main mass.
    labeled, n = ndimage.label(opaque)
    sizes = ndimage.sum(opaque, labeled, range(1, n + 1)) if n else []
    sizes = sorted((int(s) for s in sizes), reverse=True)
    extra = sizes[1] / sizes[0] if len(sizes) > 1 and sizes[0] else 0.0
    ok = 0.55 <= aspect <= 1.8 and median <= 90 and extra <= 0.18
    return {
        "ok": bool(ok),
        "aspectRatio": round(aspect, 3),
        "medianColourDistance": round(median, 1),
        "extraBlob": round(extra, 3),
    }


def extract(video: Path, dest: Path) -> list[Path]:
    if dest.exists():
        shutil.rmtree(dest)
    dest.mkdir(parents=True)
    run(["ffmpeg", "-y", "-i", str(video), "-vsync", "0", str(dest / "%04d.png")])
    return sorted(dest.glob("*.png"))


def rough_alpha(rgb: np.ndarray) -> np.ndarray:
    screen = near_key(rgb) | (greenish_mask(rgb) & (rgb[:, :, 1].astype(np.int16) > 170))
    return np.where(screen, np.uint8(0), np.uint8(255))


def pose_list(alphas: list[np.ndarray]) -> list:
    return [measure_pose(a) for a in alphas]


def even_phase(idxs: list[int], alphas: list[np.ndarray]) -> list[int]:
    """Eight frames at equal time steps across one cycle.

    Matching foot-separation bins without walking forward in time collapses the
    pick onto the first half of the clip, so the loop skips a whole stride.
    A steady in-place walk is even in time.
    """
    if len(idxs) <= 8:
        return list(idxs)
    # alphas is accepted so a later phase walk can use the same call.
    del alphas
    picks = [idxs[int(round(k * (len(idxs) - 1) / 7))] for k in range(8)]
    uniq = []
    for p in picks:
        if p not in uniq:
            uniq.append(p)
    return uniq[:8]


def lock_shifts(frames: list[np.ndarray]) -> list[tuple[int, int]]:
    """One ground line and one torso x for the whole loop."""
    poses = [measure_pose(f[:, :, 3]) for f in frames]
    torsos = [p[0] for p in poses if p]
    grounds = [max(p[4], p[5]) for p in poses if p]
    target_x = float(np.median(torsos))
    target_y = float(np.median(grounds))
    shifts = []
    for p in poses:
        if not p:
            shifts.append((0, 0))
            continue
        shifts.append((int(round(target_x - p[0])), int(round(target_y - max(p[4], p[5])))))
    return shifts


def process(name: str, video: Path, source: Path, out: Path, no_reverse: bool = False, identity_ref: Path | None = None) -> dict:
    print(f"[{name}] load", flush=True)
    src = load_rgba(source)
    pixel, scale, colors = pixel_scale(src)
    palette = palette_for(src, pixel, colors)
    print(f"[{name}] style pixel={pixel} scale={scale} palette={len(palette)}", flush=True)
    paths = extract(video, Path("/tmp/i2v/extract") / name)
    rgbs = [np.array(Image.open(p).convert("RGB")) for p in paths]
    alphas = [rough_alpha(rgb) for rgb in rgbs]
    base_idxs, loop = choose_loop(rgbs)
    # Rebuild the cycle as every frame up to the cut, then test leg direction on a dense sample.
    cut = int(loop["cut"])
    cycle = list(range(0, max(cut, 8)))
    dense = [cycle[int(round(k * (len(cycle) - 1) / 23))] for k in range(24)]
    direction = leg_direction([alphas[i] for i in dense])
    reversed_order = direction.get("matchesFacing") is False and not no_reverse
    if reversed_order:
        dense = [dense[0]] + dense[:0:-1]
        # Measure the order we will actually play. Do not assume the flip worked.
        direction = leg_direction([alphas[i] for i in dense])
        direction = {**direction, "reversed": True}
    elif no_reverse:
        direction = {**direction, "reversed": False, "override": "kept original order"}
    else:
        direction = {**direction, "reversed": False}
    picked = even_phase(dense, alphas)
    if len(picked) < 8:
        picked = [dense[int(round(k * (len(dense) - 1) / 7))] for k in range(8)]
    print(f"[{name}] loop cut={cut} reversed={reversed_order} facing={direction.get('facing')} delta={direction.get('stanceDelta')} frames={picked}", flush=True)

    keyed = []
    for i in picked:
        rgb = rgbs[i]
        alpha = np.where(near_key(rgb), np.uint8(0), np.uint8(255))
        rgba = clean_rim(np.dstack([rgb, alpha]))
        keyed.append(rgba)
    identity = None
    if identity_ref is not None:
        ref = load_rgba(identity_ref)
        scores = [identity_of(frame, ref) for frame in keyed]
        keep = [i for i, s in enumerate(scores) if s["ok"]]
        identity = {"scores": scores, "kept": keep, "rejected": [i for i, s in enumerate(scores) if not s["ok"]]}
        if len(keep) >= 4:
            keyed = [keyed[i] for i in keep]
            picked = [picked[i] for i in keep]
        else:
            identity["keptAll"] = True
    shifts = lock_shifts(keyed)
    boxes = [content_box(f[:, :, 3]) for f in keyed]
    if any(b is None for b in boxes):
        raise SystemExit(f"{name}: a frame keyed to nothing")
    boxes_t = [b for b in boxes if b is not None]
    pad = 3
    minx = min(b[0] + dx for b, (dx, _) in zip(boxes_t, shifts)) - pad
    miny = min(b[1] + dy for b, (_, dy) in zip(boxes_t, shifts)) - pad
    maxx = max(b[2] + dx for b, (dx, _) in zip(boxes_t, shifts)) + pad
    maxy = max(b[3] + dy for b, (_, dy) in zip(boxes_t, shifts)) + pad
    cw, ch = maxx - minx + 1, maxy - miny + 1
    placed = []
    for rgba, (dx, dy) in zip(keyed, shifts):
        canvas = np.zeros((ch, cw, 4), np.uint8)
        h, w = rgba.shape[:2]
        x, y = dx - minx, dy - miny
        sx0, sy0 = max(0, -x), max(0, -y)
        sx1, sy1 = min(w, cw - x), min(h, ch - y)
        canvas[y + sy0:y + sy1, x + sx0:x + sx1] = rgba[sy0:sy1, sx0:sx1]
        placed.append(canvas)

    src_box = content_box(src[:, :, 3])
    src_h = (src_box[3] - src_box[1] + 1) / scale if src_box else placed[0].shape[0]
    vid_h = float(np.median([b[3] - b[1] + 1 for b in boxes_t]))
    if pixel:
        out_h = max(8, int(round(src_h * (ch / max(vid_h, 1)))))
        out_w = max(8, int(round(cw * out_h / ch)))
    else:
        out_h, out_w = ch, cw
    final = []
    qa_before = []
    qa_after = []
    for canvas in placed:
        im = Image.fromarray(canvas, "RGBA")
        if pixel:
            im = im.resize((out_w, out_h), Image.Resampling.NEAREST)
            arr = np.array(im)
            rgb = nearest(arr[:, :, :3], palette)
            alpha = hard_alpha(arr[:, :, 3])
            pre = np.dstack([rgb, alpha])
        else:
            sharp = im.filter(ImageFilter.UnsharpMask(radius=1.2, percent=140, threshold=2))
            rgb = np.array(sharp)
            alpha = hard_alpha(np.array(im)[:, :, 3])
            pre = np.dstack([rgb, alpha])
        before = qa_rim(pre[:, :, :3], pre[:, :, 3])
        rgba = clean_rim(pre, passes=4 if pixel else 6)
        # One more peel if any green remains, or more than 4 light rim pixels.
        mid = qa_rim(rgba[:, :, :3], rgba[:, :, 3])
        if mid[0] > 0 or mid[1] > 4:
            rgba = clean_rim(rgba, passes=4)
        after = qa_rim(rgba[:, :, :3], rgba[:, :, 3])
        qa_before.append(list(before))
        qa_after.append(list(after))
        final.append(rgba)

    out.mkdir(parents=True, exist_ok=True)
    frames_dir = out / "frames"
    zoom_dir = out / "qa_zoom"
    frames_dir.mkdir(exist_ok=True)
    zoom_dir.mkdir(exist_ok=True)
    images = [Image.fromarray(f, "RGBA") for f in final]
    dark = (19, 26, 49)
    magenta = (255, 0, 255)
    for i, im in enumerate(images):
        im.save(frames_dir / f"{i:02d}.png")
        zw, zh = im.width * 4, im.height * 4
        big = im.resize((zw, zh), Image.Resampling.NEAREST)
        for label, color in (("dark", dark), ("magenta", magenta)):
            plate = Image.new("RGB", (zw, zh), color)
            plate.paste(big, (0, 0), big)
            plate.save(zoom_dir / f"{i:02d}-{label}.png")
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
        "frameSize": [fw, fh],
        "loop": {**loop, "picked": picked, "reversed": reversed_order},
        "legs": direction,
        "shifts": shifts,
        "qaRule": "rim pixels: 0 greenish, <=4 lighter than the inward pixel",
        "qaBefore": qa_before,
        "qaAfter": qa_after,
        "qaPass": all(g == 0 and light <= 4 for g, light in qa_after),
        "identity": identity,
    }
    (out / "qa.json").write_text(json.dumps(report, indent=2))
    print(json.dumps(report), flush=True)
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
    p.add_argument("--no-reverse", action="store_true")
    p.add_argument("--identity")
    args = p.parse_args()
    if args.grid:
        grid(args.grid)
        return
    process(args.name, Path(args.video), Path(args.source), Path(args.out), no_reverse=args.no_reverse, identity_ref=Path(args.identity) if args.identity else None)


if __name__ == "__main__":
    main()
