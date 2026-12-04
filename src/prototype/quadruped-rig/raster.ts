// Pixel helpers for the quadruped prototype. Sampling is nearest-neighbour
// only — a rotated sprite stays on hard pixels instead of filtering.

import sharp from "sharp";
import type { Image, Vec } from "./types";

export const SOLID_ALPHA = 16;

export function empty(width: number, height: number): Image {
  return { width, height, data: Buffer.alloc(width * height * 4) };
}

export function cloneImage(image: Image): Image {
  return { width: image.width, height: image.height, data: Buffer.from(image.data) };
}

export async function loadRgba(path: string): Promise<Image> {
  const { data, info } = await sharp(path).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data };
}

export async function savePng(image: Image, path: string): Promise<void> {
  await sharp(image.data, {
    raw: { width: image.width, height: image.height, channels: 4 },
  }).png().toFile(path);
}

export function alphaAt(image: Image, x: number, y: number): number {
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) return 0;
  return image.data[(y * image.width + x) * 4 + 3];
}

export function solidMask(image: Image, threshold = SOLID_ALPHA): Uint8Array {
  const { width, height, data } = image;
  const mask = new Uint8Array(width * height);
  for (let i = 0, p = 3; i < mask.length; i++, p += 4) if (data[p] > threshold) mask[i] = 1;
  return mask;
}

export function opaqueBounds(image: Image, threshold = SOLID_ALPHA): { x0: number; y0: number; x1: number; y1: number } | null {
  const { width, height, data } = image;
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] <= threshold) continue;
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x > x1) x1 = x;
      if (y > y1) y1 = y;
    }
  }
  return x1 < 0 ? null : { x0, y0, x1, y1 };
}

export function opaqueCount(image: Image, threshold = 8): number {
  let n = 0;
  for (let i = 3; i < image.data.length; i += 4) if (image.data[i] > threshold) n++;
  return n;
}

/** Source-over a single nearest sample. Writes nothing outside `dst`. */
export function compositePixel(dst: Image, x: number, y: number, sr: number, sg: number, sb: number, sa: number): boolean {
  if (x < 0 || y < 0 || x >= dst.width || y >= dst.height || sa === 0) return false;
  const i = (y * dst.width + x) * 4;
  const da = dst.data[i + 3];
  if (sa === 255 || da === 0) {
    dst.data[i] = sr;
    dst.data[i + 1] = sg;
    dst.data[i + 2] = sb;
    dst.data[i + 3] = sa;
    return true;
  }
  const a = sa / 255;
  const b = (da / 255) * (1 - a);
  const out = a + b;
  dst.data[i] = Math.round((sr * a + dst.data[i] * b) / out);
  dst.data[i + 1] = Math.round((sg * a + dst.data[i + 1] * b) / out);
  dst.data[i + 2] = Math.round((sb * a + dst.data[i + 2] * b) / out);
  dst.data[i + 3] = Math.round(out * 255);
  return true;
}

export interface BlitStats {
  /** Opaque source pixels whose destination fell outside the canvas. */
  clipped: number;
}

/**
 * Draw `src` into `dst` rotated by `angle` radians (y-down, positive clockwise)
 * around `pivotSrc`, landing on `pivotDst`. Inverse-mapped nearest sample:
 * no filter, no scale. Pixels that would leave the canvas are dropped.
 */
export function blitRotated(
  src: Image,
  dst: Image,
  pivotSrc: Vec,
  pivotDst: Vec,
  angle: number,
): BlitStats {
  const bounds = opaqueBounds(src, 1);
  if (!bounds) return { clipped: 0 };
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  // Forward corners so the dest scan stays on the rotated sprite, then clip.
  const corners = [
    { x: bounds.x0, y: bounds.y0 },
    { x: bounds.x1, y: bounds.y0 },
    { x: bounds.x0, y: bounds.y1 },
    { x: bounds.x1, y: bounds.y1 },
  ].map((p) => {
    const dx = p.x - pivotSrc.x;
    const dy = p.y - pivotSrc.y;
    return { x: pivotDst.x + c * dx - s * dy, y: pivotDst.y + s * dx + c * dy };
  });
  let minX = Math.floor(Math.min(...corners.map((p) => p.x))) - 1;
  let minY = Math.floor(Math.min(...corners.map((p) => p.y))) - 1;
  let maxX = Math.ceil(Math.max(...corners.map((p) => p.x))) + 1;
  let maxY = Math.ceil(Math.max(...corners.map((p) => p.y))) + 1;
  if (minX < 0) minX = 0;
  if (minY < 0) minY = 0;
  if (maxX > dst.width) maxX = dst.width;
  if (maxY > dst.height) maxY = dst.height;

  // Count source pixels that land outside by walking the opaque bbox.
  // Stepping every pixel is cheap at sprite size and keeps the test honest.
  let clipped = 0;
  for (let y = bounds.y0; y <= bounds.y1; y++) {
    for (let x = bounds.x0; x <= bounds.x1; x++) {
      if (src.data[(y * src.width + x) * 4 + 3] <= SOLID_ALPHA) continue;
      const dx = x + 0.5 - pivotSrc.x;
      const dy = y + 0.5 - pivotSrc.y;
      const ox = pivotDst.x + c * dx - s * dy;
      const oy = pivotDst.y + s * dx + c * dy;
      const ix = Math.floor(ox);
      const iy = Math.floor(oy);
      if (ix < 0 || iy < 0 || ix >= dst.width || iy >= dst.height) clipped++;
    }
  }

  // Inverse map. A dest pixel that would read outside `src` contributes nothing.
  for (let y = minY; y < maxY; y++) {
    for (let x = minX; x < maxX; x++) {
      const dx = x + 0.5 - pivotDst.x;
      const dy = y + 0.5 - pivotDst.y;
      const sx = pivotSrc.x + c * dx + s * dy;
      const sy = pivotSrc.y - s * dx + c * dy;
      const ix = Math.floor(sx);
      const iy = Math.floor(sy);
      if (ix < 0 || iy < 0 || ix >= src.width || iy >= src.height) continue;
      const si = (iy * src.width + ix) * 4;
      const sa = src.data[si + 3];
      if (sa === 0) continue;
      compositePixel(dst, x, y, src.data[si], src.data[si + 1], src.data[si + 2], sa);
    }
  }

  return { clipped };
}

export function blitImage(src: Image, dst: Image, ox: number, oy: number): void {
  for (let y = 0; y < src.height; y++) {
    const dy = y + oy;
    if (dy < 0 || dy >= dst.height) continue;
    for (let x = 0; x < src.width; x++) {
      const dx = x + ox;
      if (dx < 0 || dx >= dst.width) continue;
      const si = (y * src.width + x) * 4;
      const sa = src.data[si + 3];
      if (sa === 0) continue;
      compositePixel(dst, dx, dy, src.data[si], src.data[si + 1], src.data[si + 2], sa);
    }
  }
}

export function spriteSheet(frames: Image[]): Image {
  const w = frames[0].width;
  const h = frames[0].height;
  const sheet = empty(w * frames.length, h);
  frames.forEach((frame, i) => blitImage(frame, sheet, i * w, 0));
  return sheet;
}

export function dist(a: Vec, b: Vec): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function distToSegment(p: Vec, a: Vec, b: Vec): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const len2 = abx * abx + aby * aby;
  let t = len2 > 0 ? ((p.x - a.x) * abx + (p.y - a.y) * aby) / len2 : 0;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  return Math.hypot(p.x - (a.x + abx * t), p.y - (a.y + aby * t));
}

export function midpoint(a: Vec, b: Vec): Vec {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

export function lerp(a: Vec, b: Vec, t: number): Vec {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

/** Shortest signed step from `from` to `to`, in radians. */
export function angleDelta(from: number, to: number): number {
  let d = to - from;
  const pi2 = Math.PI * 2;
  while (d > Math.PI) d -= pi2;
  while (d < -Math.PI) d += pi2;
  return d;
}

export function segmentAngle(from: Vec, to: Vec): number {
  return Math.atan2(to.y - from.y, to.x - from.x);
}

/** Drop opaque pixels with fewer than two opaque neighbours. Two passes. */
export function removeStrayPixels(image: Image): number {
  const { width: w, height: h, data } = image;
  let removed = 0;
  const solid = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < w && y < h && data[(y * w + x) * 4 + 3] > 24;
  for (let pass = 0; pass < 2; pass++) {
    const kill: number[] = [];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (!solid(x, y)) continue;
        let neighbours = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if ((dx !== 0 || dy !== 0) && solid(x + dx, y + dy)) neighbours++;
          }
        }
        if (neighbours < 2) kill.push(y * w + x);
      }
    }
    for (const i of kill) {
      data[i * 4 + 3] = 0;
      removed++;
    }
  }
  return removed;
}

/** Fill narrow transparent cracks surrounded by fur so a bent knee doesn't tear. */
export function closeCracks(image: Image, passes = 4): number {
  const { width: w, height: h, data } = image;
  let filled = 0;
  for (let pass = 0; pass < passes; pass++) {
    const adds: number[] = [];
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = (y * w + x) * 4;
        if (data[i + 3] > 24) continue;
        let n = 0;
        let r = 0;
        let g = 0;
        let b = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const j = ((y + dy) * w + (x + dx)) * 4;
            if (data[j + 3] <= 40) continue;
            n++;
            r += data[j];
            g += data[j + 1];
            b += data[j + 2];
          }
        }
        if (n < 4) continue;
        adds.push(x, y, Math.round(r / n), Math.round(g / n), Math.round(b / n));
      }
    }
    for (let k = 0; k < adds.length; k += 5) {
      const i = (adds[k + 1] * w + adds[k]) * 4;
      data[i] = adds[k + 2];
      data[i + 1] = adds[k + 3];
      data[i + 2] = adds[k + 4];
      data[i + 3] = 255;
      filled++;
    }
  }
  return filled;
}

/** Delete opaque blobs smaller than `minSize`. Whiskers stay, they touch the head. */
export function removeIslands(image: Image, minSize = 8): number {
  const { width: w, height: h, data } = image;
  const seen = new Uint8Array(w * h);
  let removed = 0;
  for (let i = 0; i < w * h; i++) {
    if (seen[i] || data[i * 4 + 3] <= 24) continue;
    const stack = [i];
    const comp = [i];
    seen[i] = 1;
    while (stack.length) {
      const cur = stack.pop() as number;
      const x = cur % w;
      const y = (cur - x) / w;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const xx = x + dx;
        const yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const j = yy * w + xx;
        if (seen[j] || data[j * 4 + 3] <= 24) continue;
        seen[j] = 1;
        stack.push(j);
        comp.push(j);
      }
    }
    if (comp.length >= minSize) continue;
    for (const j of comp) {
      data[j * 4 + 3] = 0;
      removed++;
    }
  }
  return removed;
}
