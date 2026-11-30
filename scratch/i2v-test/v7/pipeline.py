#!/usr/bin/env python3
"""Round 7: one automatic walk for any character. No per-sprite frame picks."""
from __future__ import annotations

import json
import os
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "v2"))
import postprocess as pp  # noqa: E402

V7 = ROOT / "v7"
REPO = ROOT.parents[1]
CAP = 1.50
TOKEN = "J1WjXm-lR0izrC0ng_zLzerpr3R1Ai3FzSzttEex08s"
MODELS = ["minimax:h3@lite", "vidu:3@2"]
ESTIMATE = {"profile": 0.08, "minimax:h3@lite": 0.06, "vidu:3@2": 0.10, "bytedance:seedance@2.5-flash": 0.28}

SOURCES = {
    "knight": REPO / "public/showcase/knight.png",
    "fox": REPO / "public/showcase/fox-mage.png",
    "witch": Path("/tmp/i2v/witch-ref.png"),
    "skeleton": REPO / "public/dungeon/enemies/skeleton-idle.png",
    "rat": REPO / "public/dungeon/enemies/rat-idle.png",
    "painted": REPO / "public/styles/hand_painted.png",
}


def first_figure(im: Image.Image) -> Image.Image:
    """One character. A wide sheet is split on empty columns; a small sprite is scaled up."""
    rgba = im.convert("RGBA")
    arr = np.array(rgba)
    alpha = arr[:, :, 3] > 16
    rgb = arr[:, :, :3]
    white = (rgb.min(2) >= 230) & ((rgb.max(2) - rgb.min(2)) <= 30)
    fg = alpha & ~white
    if fg.sum() < 20:
        fg = alpha
    cols = fg.any(0)
    gaps = np.where(~cols)[0]
    # Split a sheet when empty columns divide it into several figures.
    if cols.any() and im.width > im.height * 1.8:
        splits = np.where(np.diff(cols.astype(np.int8)) == -1)[0]
        edges = [0, *[int(s) + 1 for s in splits], im.width]
        spans = [(a, b) for a, b in zip(edges, edges[1:]) if cols[a:b].any() and b - a > 8]
        if len(spans) >= 2:
            a, b = spans[0]
            rgba = rgba.crop((a, 0, b, im.height))
    # Nearest upscale so a tiny source is readable to the image model.
    if max(rgba.size) < 160:
        scale = int(np.ceil(256 / max(rgba.size)))
        rgba = rgba.resize((rgba.width * scale, rgba.height * scale), Image.Resampling.NEAREST)
    side = max(rgba.size) + 32
    plate = Image.new("RGBA", (side, side), (255, 255, 255, 255))
    plate.paste(rgba, ((side - rgba.width) // 2, (side - rgba.height) // 2), rgba)
    return plate.convert("RGB")


def prepare_sources() -> None:
    out = V7 / "sources"
    refs = REPO / "src/app/api/i2v-test/refs"
    out.mkdir(parents=True, exist_ok=True)
    refs.mkdir(parents=True, exist_ok=True)
    for name, path in SOURCES.items():
        plate = first_figure(Image.open(path))
        plate.save(out / f"{name}.png")
        plate.save(refs / f"{name}.png")
        print("source", name, plate.size, flush=True)


def http_json(base: str, params: dict) -> dict:
    q = urllib.parse.urlencode({**params, "token": TOKEN})
    url = f"{base}/api/i2v-test?{q}"
    req = urllib.request.Request(url)
    with urllib.request.urlopen(req, timeout=120) as res:
        return json.loads(res.read().decode())


def download(url: str, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    urllib.request.urlretrieve(url, dest)


class Ledger:
    def __init__(self) -> None:
        self.calls: list[dict] = []

    @property
    def spent(self) -> float:
        return round(sum(c.get("costUsd") or 0 for c in self.calls), 5)

    def room(self, kind: str) -> bool:
        return self.spent + ESTIMATE[kind] <= CAP + 1e-6

    def add(self, **row) -> None:
        self.calls.append(row)
        print(f"  cost {row.get('costUsd')} spent {self.spent:.4f} {row.get('name')}", flush=True)


def call_profile(base: str, name: str, attempt: int, ledger: Ledger) -> dict | None:
    if not ledger.room("profile"):
        return None
    data = http_json(base, {"action": "profile", "sprite": name, "attempt": str(attempt)})
    ledger.add(name=f"{name}-profile-{attempt}", model="google:4@3", taskUUID=data.get("taskUUID"), costUsd=data.get("cost") or 0, status=data.get("status"), error=data.get("error"))
    return data


def call_walk(base: str, name: str, model: str, image: str, flip: bool, ledger: Ledger) -> dict | None:
    if not ledger.room(model):
        return None
    data = http_json(base, {"action": "walk", "sprite": name, "model": model, "image": image, "flip": "1" if flip else "0"})
    task = data.get("taskUUID")
    cost = data.get("cost")
    if data.get("status") == "processing" and task:
        for _ in range(24):
            time.sleep(8)
            polled = http_json(base, {"task": task})
            if polled.get("status") == "success" and polled.get("videoURL"):
                data = {**data, **polled}
                cost = polled.get("cost") if polled.get("cost") is not None else cost
                break
            if polled.get("status") == "error":
                data = {**data, **polled}
                cost = polled.get("cost") if polled.get("cost") is not None else cost
                break
    upload = data.get("uploadCost") or 0
    ledger.add(name=f"{name}-{model}", model=model, taskUUID=task, costUsd=(cost or 0) + upload, status=data.get("status"), error=data.get("error"))
    return data


def figure_mask(rgb: np.ndarray) -> np.ndarray:
    white = (rgb.min(2) >= 220) & ((rgb.max(2) - rgb.min(2)) <= 36)
    return ~white


def source_colors(path: Path) -> np.ndarray:
    rgb = np.array(Image.open(path).convert("RGB"))
    return np.unique(rgb[figure_mask(rgb)].reshape(-1, 3), axis=0).astype(np.uint8)


def identity(profile: Path, source: Path) -> dict:
    rgb = np.array(Image.open(profile).convert("RGB"))
    mask = figure_mask(rgb)
    pal = source_colors(source)
    sample = rgb[mask]
    if len(sample) > 6000:
        sample = sample[np.random.default_rng(0).choice(len(sample), 6000, replace=False)]
    flat = sample.astype(np.int16)
    dist = np.empty(len(flat), np.int16)
    step = 1500
    pal_i = pal.astype(np.int16)
    for i in range(0, len(flat), step):
        chunk = flat[i:i + step]
        dist[i:i + step] = np.abs(chunk[:, None, :] - pal_i[None, :, :]).sum(2).min(1)
    novel = float((dist > 80).mean())
    labeled, n = ndimage.label(mask)
    sizes = sorted((int(s) for s in ndimage.sum(mask, labeled, range(1, n + 1))), reverse=True) if n else []
    extra = sizes[1] / sizes[0] if len(sizes) > 1 and sizes[0] else 0.0
    ys, xs = np.where(mask)
    h = int(ys.max() - ys.min() + 1)
    w = int(xs.max() - xs.min() + 1)
    # Head band: which side sticks out.
    y0, y1 = int(ys.min()), int(ys.max())
    band = mask[y0 + int(h * 0.15):y0 + int(h * 0.42)]
    cols = np.where(band.any(0))[0]
    flip = False
    # Flip only when the head band reaches the left edge and stops well short of the right.
    # A shield or tail behind a right-facing character must not count as a left face.
    if len(cols):
        reaches_left = int(cols[0]) <= int(w * 0.08)
        reaches_right = int(cols[-1]) >= int(w * 0.92)
        flip = reaches_left and not reaches_right
    ok = novel <= 0.045 and extra <= 0.2 and h > 20
    reason = []
    if novel > 0.045:
        reason.append(f"new colours {novel:.1%}")
    if extra > 0.2:
        reason.append("extra shape")
    return {"ok": ok, "novel": round(novel, 4), "extra": round(extra, 3), "flip": bool(flip), "reason": ", ".join(reason)}


def foot_pairs(alpha: np.ndarray) -> tuple[float, float] | None:
    mask = alpha > 0
    ys, xs = np.where(mask)
    if len(xs) < 30:
        return None
    y0, y1 = int(ys.min()), int(ys.max())
    span = max(1, y1 - y0)
    t0, t1 = y0 + int(span * 0.32), y0 + int(span * 0.62)
    cols = np.where(mask[t0:t1 + 1])[1]
    torso = float(cols.mean()) if len(cols) else float(xs.mean())
    feet = [x for x in range(int(xs.min()), int(xs.max()) + 1) if mask[:, x].any() and np.where(mask[:, x])[0].max() >= y1 - 4]
    if len(feet) < 2:
        return None
    groups: list[tuple[int, int]] = []
    start = prev = feet[0]
    for x in feet[1:]:
        if x - prev > max(8, span * 0.04):
            groups.append((start, prev))
            start = x
        prev = x
    groups.append((start, prev))
    mids = [((a + b) / 2) - torso for a, b in groups if b - a >= 2]
    if len(mids) < 2:
        return None
    return min(mids), max(mids)


def paw_fold(alpha: np.ndarray) -> float | None:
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
    region = mask[y0 + int(span * 0.60):y1 + 1, max(0, torso - 10):]
    labeled, count = ndimage.label(region)
    best = None
    for label in range(1, count + 1):
        yy, xx = np.where(labeled == label)
        if len(xx) < 20:
            continue
        if best is None or int(xx.max()) > best[0]:
            best = (int(xx.max()), xx, yy)
    if best is None:
        return None
    _, xx, yy = best
    ankle = float(xx[yy <= np.percentile(yy, 25)].mean())
    toes = float(xx[yy >= np.percentile(yy, 75)].mean())
    return toes - ankle


def prop_clips(rgb: np.ndarray, alpha: np.ndarray) -> bool:
    """A separate object sitting inside the torso. Outlines and a held weapon do not count."""
    del rgb
    mask = alpha > 0
    labeled, count = ndimage.label(mask)
    if count < 2:
        return False
    sizes = [(int(ndimage.sum(mask, labeled, i)), i) for i in range(1, count + 1)]
    body = labeled == max(sizes)[1]
    eroded = ndimage.binary_erosion(body, iterations=4)
    if int(eroded.sum()) < 40:
        return False
    for size, label in sizes:
        if label == max(sizes)[1] or size < 25:
            continue
        ys, xs = np.where(labeled == label)
        if eroded[int(ys.mean()), int(xs.mean())]:
            return True
    return False


def foot_span(alpha: np.ndarray) -> float:
    """How far apart the feet are. Wide at a plant, narrow when one foot passes."""
    mask = alpha > 0
    ys, xs = np.where(mask)
    if len(xs) < 30:
        return 0.0
    y0, y1 = int(ys.min()), int(ys.max())
    height = max(1, y1 - y0)
    foot = mask[y1 - max(2, int(height * 0.10)):y1 + 1]
    cols = np.where(foot.any(0))[0]
    if len(cols) < 2:
        return 0.0
    return float(cols[-1] - cols[0])


def pose_sig(alpha: np.ndarray) -> np.ndarray | None:
    mask = alpha > 0
    ys, xs = np.where(mask)
    if len(xs) < 30:
        return None
    crop = mask[int(ys.min()):int(ys.max()) + 1, int(xs.min()):int(xs.max()) + 1]
    small = np.array(Image.fromarray((crop.astype(np.uint8) * 255)).resize((24, 32), Image.Resampling.BOX)) > 40
    return small.astype(np.float32)


def pose_delta(a: np.ndarray | None, b: np.ndarray | None) -> float:
    if a is None or b is None:
        return 1.0
    return float(np.mean(np.abs(a - b)))


def sample_continuous(poses: list[np.ndarray | None], start: int, end: int, thresh: float) -> list[int]:
    """Walk the raw frames. Step ahead only while the pose change stays under the jump threshold."""
    picked = [start]
    i = start
    while i < end:
        best = i + 1
        j = i + 1
        while j <= end and j - i <= 2 and pose_delta(poses[i], poses[j]) <= thresh:
            best = j
            j += 1
        picked.append(min(end, best))
        i = picked[-1]
        if len(picked) > 60:
            break
    if picked[-1] != end:
        picked.append(end)
    return picked


def choose_cycle(alphas: list[np.ndarray]) -> tuple[list[int], dict]:
    """One contiguous gait, then frames whose pose never jumps. The last frame matches the first."""
    poses = [pose_sig(a) for a in alphas]
    consecutive = [pose_delta(poses[i], poses[i + 1]) for i in range(len(poses) - 1)]
    typical = float(np.percentile(consecutive, 90)) if consecutive else 0.05
    thresh = max(0.11, typical * 1.15)
    spans = np.array([foot_span(a) for a in alphas], np.float32)
    if len(spans) < 12 or float(np.ptp(spans)) < 8:
        picked = list(range(min(12, len(spans))))
        return picked, {"found": False, "reason": "feet do not separate into a step", "separation": round(float(np.ptp(spans)) if len(spans) else 0, 1), "ratio": 0.0, "frames": picked}
    smooth = np.convolve(spans, np.ones(5) / 5, mode="same")
    span = float(np.ptp(smooth))
    height = float(np.percentile(smooth, 80))
    peaks: list[int] = []
    for i in range(2, len(smooth) - 2):
        if smooth[i] < height or smooth[i] < smooth[i - 1] or smooth[i] < smooth[i + 1]:
            continue
        if peaks and i - peaks[-1] < 8:
            if smooth[i] > smooth[peaks[-1]]:
                peaks[-1] = i
            continue
        if peaks and float(smooth[peaks[-1]:i + 1].min()) > smooth[peaks[-1]] - span * 0.25:
            continue
        peaks.append(i)
    candidates: list[tuple[float, list[int], int]] = []
    limits = []
    for i, start in enumerate(peaks):
        if i + 2 < len(peaks):
            limits.append(peaks[i + 2])
        if i + 1 < len(peaks):
            limits.append(peaks[i + 1])
    for start, limit in zip(peaks, limits) if False else [(peaks[i], far) for i, p0 in enumerate(peaks) for far in ([peaks[i + 2]] if i + 2 < len(peaks) else []) + ([peaks[i + 1]] if i + 1 < len(peaks) else [])]:
        if limit - start < 8:
            continue
        lo = start + max(8, int((limit - start) * 0.55))
        hi = min(len(poses) - 1, limit + 3)
        if lo > hi:
            continue
        end = min(range(lo, hi + 1), key=lambda e: pose_delta(poses[start], poses[e]))
        seq = sample_continuous(poses, start, end, thresh)
        jumps = [pose_delta(poses[a], poses[b]) for a, b in zip(seq, seq[1:])]
        if jumps and max(jumps) > thresh * 1.15:
            continue
        loop = pose_delta(poses[start], poses[end])
        full = 0 if any(abs(limit - p) <= 2 for p in peaks[peaks.index(start) + 2:peaks.index(start) + 3]) else 1
        # Prefer a two-step cycle, then a seamless loop, then a larger step.
        rank = full * 10 + loop * 5 - span / 1000
        candidates.append((rank, seq, end))
    if not candidates:
        best: tuple[float, list[int], int] | None = None
        last = len(poses) - 1
        for start in range(0, max(1, last - 8)):
            hi = min(last, start + 28)
            lo = min(hi, start + 8)
            end = min(range(lo, hi + 1), key=lambda e: pose_delta(poses[start], poses[e]))
            seq = sample_continuous(poses, start, end, thresh)
            if len(seq) < 8:
                continue
            jumps = [pose_delta(poses[a], poses[b]) for a, b in zip(seq, seq[1:])]
            if jumps and max(jumps) > thresh * 1.15:
                continue
            loop = pose_delta(poses[start], poses[end])
            rank = loop
            if best is None or rank < best[0]:
                best = (rank, seq, end)
        if best is None:
            end = min(last, 12)
            best = (1.0, list(range(0, end + 1)), end)
        candidates.append(best)
    _, picked, end = min(candidates, key=lambda item: item[0])
    # Right-facing: after a plant the front foot moves left. A positive slide is a moonwalk.
    fronts = []
    for i in picked:
        mask = alphas[i] > 0
        ys, xs = np.where(mask)
        if len(xs) == 0:
            fronts.append(0.0)
            continue
        y1 = int(ys.max())
        foot = np.where(mask[max(0, y1 - 4):y1 + 1].any(0))[0]
        fronts.append(float(foot[-1]) if len(foot) else 0.0)
    raw = [fronts[i] - fronts[i - 1] for i in range(1, len(fronts))]
    limit = max(8.0, float(np.ptp(fronts)) * 0.35) if fronts else 8.0
    slides = [s for s in raw if abs(s) < limit]
    reversed_order = bool(slides) and float(np.sum(slides)) > 0 and float(np.mean(np.abs(slides))) > 1
    if reversed_order:
        picked = list(reversed(picked))
    jumps = [pose_delta(poses[a], poses[b]) for a, b in zip(picked, picked[1:])]
    loop = pose_delta(poses[picked[0]], poses[picked[-1]])
    return picked, {
        "found": len(peaks) >= 2 and span >= 12 and (not jumps or max(jumps) <= thresh * 1.15),
        "peaks": peaks[:8],
        "separation": round(span, 1),
        "ratio": round(span / max(1.0, float(np.median(smooth))), 3),
        "reversed": reversed_order,
        "loopDelta": round(loop, 3),
        "maxStepDelta": round(max(jumps), 3) if jumps else 0,
        "jumpThreshold": round(thresh, 3),
        "end": end,
    }


def key_frame(rgb: np.ndarray) -> np.ndarray:
    alpha = np.where(pp.near_key(rgb), np.uint8(0), np.uint8(255))
    return pp.clean_rim(np.dstack([rgb, alpha]), passes=2)


def kill_residual_green(rgba: np.ndarray) -> np.ndarray:
    """Peel a few pixels of green screen that survive the rim pass, including a thick fringe."""
    rgb = rgba[:, :, :3].copy()
    alpha = rgba[:, :, 3].copy()
    for _ in range(6):
        near = ndimage.binary_dilation(alpha == 0, iterations=2)
        kill = near & (alpha > 0) & pp.greenish_mask(rgb)
        if not kill.any():
            break
        alpha[kill] = 0
        rgb[kill] = 0
    rgb[alpha == 0] = 0
    return np.dstack([rgb, alpha])


def gentle_size(keyed_h: int, source_h: int) -> int:
    """Keep the video frame unless it is far larger than the drawing. Never upscale, never a tiny grid."""
    if source_h <= 0 or keyed_h <= int(source_h * 1.35):
        return keyed_h
    return int(min(keyed_h, max(source_h, int(keyed_h * 0.85))))


def render(name: str, model: str, video: Path, source: Path, alphas_index: list[int], rgbs: list[np.ndarray], out_root: Path | None = None) -> dict:
    keyed = [key_frame(rgbs[i]) for i in alphas_index]
    shifts = pp.lock_shifts(keyed)
    boxes = [pp.content_box(f[:, :, 3]) for f in keyed]
    boxes_t = [b for b in boxes if b is not None]
    pad = 4
    minx = min(b[0] + dx for b, (dx, _) in zip(boxes_t, shifts)) - pad
    miny = min(b[1] + dy for b, (_, dy) in zip(boxes_t, shifts)) - pad
    maxx = max(b[2] + dx for b, (dx, _) in zip(boxes_t, shifts)) + pad
    maxy = max(b[3] + dy for b, (_, dy) in zip(boxes_t, shifts)) + pad
    ch, cw = maxy - miny + 1, maxx - minx + 1
    placed = []
    for rgba, (dx, dy) in zip(keyed, shifts):
        canvas = np.zeros((ch, cw, 4), np.uint8)
        h, w = rgba.shape[:2]
        x, y = dx - minx, dy - miny
        sx0, sy0 = max(0, -x), max(0, -y)
        sx1, sy1 = min(w, cw - x), min(h, ch - y)
        canvas[y + sy0:y + sy1, x + sx0:x + sx1] = rgba[sy0:sy1, sx0:sx1]
        placed.append(canvas)
    src = np.array(Image.open(source).convert("RGB"))
    src_mask = figure_mask(src)
    ys, xs = np.where(src_mask)
    source_h = int(ys.max() - ys.min() + 1) if len(ys) else placed[0].shape[0]
    palette = np.unique(src[src_mask].reshape(-1, 3), axis=0).astype(np.uint8)
    # A long palette is kept as exact source colours, never k-means.
    # A tiny palette remaps the whole frame and is the heavy quantize, so it is not applied.
    if len(palette) < 40 or len(palette) > 64:
        palette = None
    frames = []
    qa = []
    clips = 0
    for canvas in placed:
        im = Image.fromarray(canvas, "RGBA")
        target_h = gentle_size(im.height, source_h)
        if target_h != im.height:
            tw = max(8, int(round(im.width * target_h / im.height)))
            im = im.resize((tw, target_h), Image.Resampling.NEAREST)
        arr = np.array(im)
        if palette is not None:
            rgb = pp.nearest(arr[:, :, :3], palette)
        else:
            rgb = arr[:, :, :3]
        alpha = pp.hard_alpha(arr[:, :, 3])
        rgba = kill_residual_green(pp.clean_rim(np.dstack([rgb, alpha]), passes=4))
        rgba = kill_residual_green(pp.clean_rim(rgba, passes=2))
        after = pp.qa_rim(rgba[:, :, :3], rgba[:, :, 3])
        if prop_clips(rgba[:, :, :3], rgba[:, :, 3]):
            clips += 1
        qa.append(list(after))
        frames.append(rgba)
    root = out_root or V7
    dest = root / name / model.replace(":", "-").replace("@", "-")
    write_gifs(frames, dest)
    return {"qa": qa, "propClipFrames": clips, "frameSize": [int(frames[0].shape[1]), int(frames[0].shape[0])], "dir": str(dest)}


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


def verdict(qa: list, cycle: dict, clips: int) -> dict:
    reasons = []
    green = sum(g for g, _ in qa)
    light = max((n for _, n in qa), default=0)
    if green:
        reasons.append(f"green rim {green}")
    if light > 4:
        reasons.append(f"light rim {light}")
    if not cycle.get("found"):
        reasons.append(cycle.get("reason", "no full step cycle"))
    if cycle.get("ratio", 1) < 0.18:
        reasons.append("shuffle, feet barely separate")
    if clips > 2:
        reasons.append(f"held item crosses the body on {clips} frames")
    return {"pass": not reasons, "reasons": reasons}


def publish_winner(name: str, model: str, src: Path, report: dict) -> None:
    dest = V7 / name
    dest.mkdir(parents=True, exist_ok=True)
    for fname in ("walk.gif", "walk_slow.gif", "sheet.png"):
        data = (src / fname).read_bytes()
        (dest / fname).write_bytes(data)
    (dest / "qa.json").write_text(json.dumps(report, indent=2))


def comparison(names: list[str]) -> None:
    rows = []
    for name in names:
        sheet = V7 / name / "sheet.png"
        if sheet.exists():
            rows.append((name, Image.open(sheet).convert("RGBA")))
    if not rows:
        return
    thumb_h = 120
    gap = 8
    label_w = 88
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
    canvas.save(V7 / "comparison.png")


def run(base: str) -> None:
    ledger = Ledger()
    summaries = []
    for name in SOURCES:
        print(f"\n== {name}", flush=True)
        source = V7 / "sources" / f"{name}.png"
        profile = call_profile(base, name, 1, ledger)
        if not profile or not profile.get("imageURL"):
            summaries.append({"name": name, "pass": False, "reasons": ["profile failed"], "model": None})
            continue
        path = V7 / name / "profile-1.png"
        download(profile["imageURL"], path)
        check = identity(path, source)
        image = profile["imageURL"]
        if not check["ok"] and ledger.room("profile"):
            second = call_profile(base, name, 2, ledger)
            if second and second.get("imageURL"):
                path2 = V7 / name / "profile-2.png"
                download(second["imageURL"], path2)
                check2 = identity(path2, source)
                if check2["ok"] or check2["novel"] < check["novel"]:
                    path, check, image = path2, check2, second["imageURL"]
        attempts = []
        best = None
        for model in MODELS:
            data = call_walk(base, name, model, image, bool(check["flip"]), ledger)
            if not data or not data.get("videoURL"):
                attempts.append({"model": model, "pass": False, "reasons": [data.get("error") if data else "budget or no video"]})
                continue
            raw = V7 / name / f"{model.replace(':', '-').replace('@', '-')}.mp4"
            download(data["videoURL"], raw)
            folder = Path(f"/tmp/i2v/v7/{name}-{model.split(':')[0]}")
            pp.extract(raw, folder)
            rgbs = [np.array(Image.open(f).convert("RGB")) for f in sorted(folder.glob("*.png"))]
            alphas = [pp.rough_alpha(rgb) for rgb in rgbs]
            order, cycle = choose_cycle(alphas)
            rendered = render(name, model, raw, source, order, rgbs)
            result = verdict(rendered["qa"], cycle, rendered["propClipFrames"])
            result.update({"model": model, "cycle": cycle, "frames": order, "propClipFrames": rendered["propClipFrames"], "frameSize": rendered["frameSize"], "qaRim": rendered["qa"]})
            attempts.append(result)
            if result["pass"] and (best is None or cycle.get("separation", 0) > best["cycle"].get("separation", 0)):
                best = {**result, "dir": rendered["dir"]}
        if best is None and attempts:
            # Keep the attempt with the largest step so the sheet still exists.
            scored = [a for a in attempts if a.get("cycle")]
            best = max(scored, key=lambda a: a.get("cycle", {}).get("separation", 0)) if scored else None
            if best:
                best = {**best, "dir": str(V7 / name / best["model"].replace(":", "-").replace("@", "-"))}
        if best:
            publish_winner(name, best["model"], Path(best["dir"]), {
                "name": name,
                "pass": best["pass"],
                "reasons": best.get("reasons", []),
                "model": best["model"],
                "flip": check["flip"],
                "identity": check,
                "attempts": [{k: v for k, v in a.items() if k != "qaRim"} for a in attempts],
            })
            summaries.append({"name": name, "pass": best["pass"], "reasons": best.get("reasons", []), "model": best["model"]})
        else:
            summaries.append({"name": name, "pass": False, "reasons": ["no video"], "model": None})
        print(" verdict", summaries[-1], flush=True)
    (V7 / "costs.json").write_text(json.dumps({"capUsd": CAP, "totalUsd": ledger.spent, "calls": ledger.calls, "summary": summaries}, indent=2))
    comparison([s["name"] for s in summaries])
    print("TOTAL", ledger.spent, flush=True)


def main() -> None:
    if len(sys.argv) > 1 and sys.argv[1] == "prepare":
        prepare_sources()
        return
    base = os.environ.get("I2V_BASE") or (sys.argv[1] if len(sys.argv) > 1 else "")
    if not base:
        raise SystemExit("pass the preview origin")
    run(base.rstrip("/"))


if __name__ == "__main__":
    main()
