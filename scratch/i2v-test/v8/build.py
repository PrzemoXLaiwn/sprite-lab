#!/usr/bin/env python3
"""Round 8: same clips, gentler scale and one continuous cycle. No new provider calls."""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "v2"))
sys.path.insert(0, str(ROOT / "v7"))
import postprocess as pp  # noqa: E402
import pipeline as pl  # noqa: E402

V8 = ROOT / "v8"
RAW = {
    "knight": ("vidu:3@2", "/tmp/i2v/v7/knight-vidu", ROOT / "v7/raw/knight-vidu.mp4"),
    "fox": ("vidu:3@2", "/tmp/i2v/v7/fox-vidu", ROOT / "v7/raw/fox-vidu.mp4"),
    "witch": ("vidu:3@2", "/tmp/i2v/v7/witch-vidu", ROOT / "v7/raw/witch-vidu.mp4"),
    "painted": ("minimax:h3@lite", "/tmp/i2v/v7/painted-lite", ROOT / "v7/raw/painted-lite.mp4"),
    "rat": ("minimax:h3@lite", "/tmp/i2v/v7/rat-minimax", ROOT / "v7/raw/rat-lite.mp4"),
    "skeleton": ("vidu:3@2", "/tmp/i2v/v7/skeleton-vidu", ROOT / "v7/raw/skeleton-vidu.mp4"),
}


def frames_of(folder: Path, video: Path) -> list[np.ndarray]:
    if not folder.exists() or not list(folder.glob("*.png")):
        pp.extract(video, folder)
    return [np.array(Image.open(f).convert("RGB")) for f in sorted(folder.glob("*.png"))]


def main() -> None:
    rows = []
    for name, (model, folder, video) in RAW.items():
        print(f"\n== {name}", flush=True)
        rgbs = frames_of(Path(folder), video)
        alphas = [pp.rough_alpha(rgb) for rgb in rgbs]
        order, cycle = pl.choose_cycle(alphas)
        gaps = [abs(b - a) for a, b in zip(order, order[1:])]
        print(" frames", order, "maxgap", max(gaps) if gaps else 0, flush=True)
        rendered = pl.render(name, model, video, ROOT / "v7/sources" / f"{name}.png", order, rgbs, out_root=V8)
        src = Path(rendered["dir"])
        dest = V8 / name
        dest.mkdir(parents=True, exist_ok=True)
        for fname in ("walk.gif", "walk_slow.gif", "sheet.png"):
            (dest / fname).write_bytes((src / fname).read_bytes())
        green = sum(g for g, _ in rendered["qa"])
        report = {
            "name": name,
            "model": model,
            "frames": order,
            "maxGap": max(gaps) if gaps else 0,
            "cycle": cycle,
            "frameSize": rendered["frameSize"],
            "greenRim": green,
            "qa": rendered["qa"],
        }
        (dest / "qa.json").write_text(json.dumps(report, indent=2))
        rows.append(report)
        print(" size", rendered["frameSize"], "green", green, "loop", cycle.get("loopDelta"), flush=True)
    comparison(rows)
    (V8 / "report.json").write_text(json.dumps([{k: r[k] for k in ("name", "model", "frameSize", "greenRim", "maxGap") } | {"loop": r["cycle"].get("loopDelta"), "step": r["cycle"].get("maxStepDelta")} for r in rows], indent=2))


def comparison(rows: list[dict]) -> None:
    sheets = []
    for row in rows:
        sheet = V8 / row["name"] / "sheet.png"
        if sheet.exists():
            sheets.append((row["name"], Image.open(sheet).convert("RGBA")))
    if not sheets:
        return
    thumb_h = 140
    gap = 10
    label_w = 110
    width = label_w + max(int(s.width * thumb_h / s.height) for _, s in sheets)
    canvas = Image.new("RGB", (width, len(sheets) * (thumb_h + gap) + gap), (19, 26, 49))
    draw = ImageDraw.Draw(canvas)
    y = gap
    for name, sheet in sheets:
        thumb = sheet.resize((int(sheet.width * thumb_h / sheet.height), thumb_h), Image.Resampling.NEAREST)
        canvas.paste(thumb, (label_w, y), thumb)
        draw.text((8, y + 8), name, fill=(255, 241, 232))
        y += thumb_h + gap
    canvas.save(V8 / "comparison.png")


if __name__ == "__main__":
    main()
