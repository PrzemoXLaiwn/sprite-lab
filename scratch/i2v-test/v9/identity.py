#!/usr/bin/env python3
"""Free local identity check: list shapes on the profile that the source does not have."""
from __future__ import annotations

import numpy as np
from PIL import Image
from scipy import ndimage


def figure(path: str) -> np.ndarray:
    rgb = np.array(Image.open(path).convert("RGB"))
    white = (rgb.min(2) >= 220) & ((rgb.max(2) - rgb.min(2)) <= 36)
    mask = ~white
    ys, xs = np.where(mask)
    if len(xs) < 20:
        return np.zeros((64, 64), bool)
    return mask[ys.min():ys.max() + 1, xs.min():xs.max() + 1]


def norm(mask: np.ndarray) -> np.ndarray:
    im = Image.fromarray((mask.astype(np.uint8) * 255)).resize((64, 64), Image.Resampling.BOX)
    return np.array(im) > 40


def added_objects(source: str, profile: str) -> dict:
    src = ndimage.binary_dilation(norm(figure(source)), iterations=2)
    prof = norm(figure(profile))
    extra = prof & ~src
    labeled, count = ndimage.label(extra)
    objects = []
    total = int(prof.sum()) or 1
    for label in range(1, count + 1):
        yy, xx = np.where(labeled == label)
        share = len(xx) / total
        bw = int(xx.max() - xx.min() + 1)
        bh = int(yy.max() - yy.min() + 1)
        long = max(bw, bh) / max(1, min(bw, bh))
        fill = len(xx) / (bw * bh)
        # A different pose moves a lot of the body. A new object is smaller and thinner.
        if share < 0.025 or share > 0.12 or (long < 2 and fill > 0.5):
            continue
        cx, cy = float(xx.mean()) / 64, float(yy.mean()) / 64
        tall = (yy.max() - yy.min()) > (xx.max() - xx.min()) * 1.4
        wide = (xx.max() - xx.min()) > (yy.max() - yy.min()) * 1.6
        if cx > 0.62 and (wide or tall):
            name = "weapon-like object in front"
        elif cx < 0.38 and cy < 0.45:
            name = "wing, shield or pack behind the body"
        elif cx < 0.4 and cy >= 0.45:
            name = "tail or extra limb behind the body"
        else:
            name = "extra shape that is not on the source"
        objects.append({"name": name, "share": round(share, 3)})
    return {"ok": len(objects) == 0, "added": objects, "extraShare": round(float(extra.sum()) / total, 3)}
