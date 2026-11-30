// =============================================================================
// Animation QA — one character per cell, one scale, source resolution
// =============================================================================
// The image model sometimes returns a short sheet, two copies of the character
// in one cell, or frames whose height jumps. Those sheets used to be delivered
// and charged. This module measures them so the pipeline can redraw once and,
// if the sheet is still broken, fail before the caller marks the operation
// successful (the route then refunds via operations.credits_refunded).

import sharp from "sharp";
import type { Frame } from "./animation";

const ALPHA = 128;

export class AnimationQualityError extends Error {
  readonly code = "ANIMATION_QUALITY";
  constructor(reason: string) {
    super(reason);
    this.name = "AnimationQualityError";
  }
}

/** Real pixel buffers. Test doubles with a stub `data` are not measurable. */
export function framesMeasurable(frames: { data: Buffer; width: number; height: number }[]): boolean {
  return frames.length > 0 && frames.every((f) => f.width >= 8 && f.height >= 8 && f.data.length === f.width * f.height * 4);
}

export interface ContentBox { x0: number; y0: number; x1: number; y1: number; w: number; h: number; mass: number }

export function contentBox(raw: { data: Buffer; width: number; height: number }): ContentBox | null {
  const { data, width, height } = raw;
  if (data.length !== width * height * 4) return null;
  let x0 = width, y0 = height, x1 = -1, y1 = -1, mass = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] < ALPHA) continue;
      mass++;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) return null;
  return { x0, y0, x1, y1, w: x1 - x0 + 1, h: y1 - y0 + 1, mass };
}

interface Blob { mass: number; x0: number; y0: number; x1: number; y1: number }

function blobs(raw: { data: Buffer; width: number; height: number }): Blob[] {
  const { width, height, data } = raw;
  const seen = new Uint8Array(width * height);
  const out: Blob[] = [];
  for (let start = 0; start < width * height; start++) {
    if (seen[start] || data[start * 4 + 3] < ALPHA) continue;
    let mass = 0, x0 = width, y0 = height, x1 = 0, y1 = 0;
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const p = stack.pop()!;
      const x = p % width;
      const y = (p - x) / width;
      mass++;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const q = ny * width + nx;
          if (!seen[q] && data[q * 4 + 3] >= ALPHA) { seen[q] = 1; stack.push(q); }
        }
      }
    }
    out.push({ mass, x0, y0, x1, y1 });
  }
  return out;
}

/**
 * Two full figures in one cell: either two large separated blobs, or one
 * silhouette split by a white gap that runs the full height (copies sitting
 * side by side). A tail or a spark is smaller than the body, so it does not count.
 */
export function separatedSubjectCount(raw: { data: Buffer; width: number; height: number }): number {
  if (raw.data.length !== raw.width * raw.height * 4) return 1;
  const parts = blobs(raw);
  if (parts.length === 0) return 0;
  const largest = Math.max(...parts.map((p) => p.mass));
  const tallest = Math.max(...parts.map((p) => p.y1 - p.y0 + 1));
  const bodies = parts.filter((p) => p.mass >= largest * 0.55 && (p.y1 - p.y0 + 1) >= tallest * 0.7);
  if (bodies.length >= 2) return bodies.length;
  if (hasFullHeightValley(raw)) return 2;
  return 1;
}

function hasFullHeightValley(raw: { data: Buffer; width: number; height: number }): boolean {
  const { data, width, height } = raw;
  const ink = new Array<number>(width).fill(0);
  let peak = 0;
  let total = 0;
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) if (data[(y * width + x) * 4 + 3] >= ALPHA) ink[x]++;
    total += ink[x];
    if (ink[x] > peak) peak = ink[x];
  }
  if (peak < 8 || total < 16) return false;
  const x0 = Math.floor(width * 0.28);
  const x1 = Math.ceil(width * 0.72);
  for (let x = x0; x < x1; x++) {
    if (ink[x] > peak * 0.12) continue;
    let a = x, b = x;
    while (a > 0 && ink[a - 1] <= peak * 0.12) a--;
    while (b < width - 1 && ink[b + 1] <= peak * 0.12) b++;
    const left = ink.slice(0, a).reduce((s, v) => s + v, 0);
    const right = ink.slice(b + 1).reduce((s, v) => s + v, 0);
    if (left > total * 0.25 && right > total * 0.25 && b - a >= 1) return true;
    x = b;
  }
  return false;
}

const median = (xs: number[]) => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

/** Indexes of frames that contain two copies of the character. */
export function multiSubjectIndexes(frames: Frame[]): number[] {
  if (!framesMeasurable(frames)) return [];
  const boxes = frames.map(contentBox);
  const masses = boxes.map((b) => b?.mass ?? 0).filter((m) => m > 0);
  const widths = boxes.map((b) => b?.w ?? 0).filter((w) => w > 0);
  const medM = median(masses);
  const medW = median(widths);
  const out: number[] = [];
  frames.forEach((f, i) => {
    if (separatedSubjectCount(f) >= 2) { out.push(i); return; }
    const b = boxes[i];
    // Two copies fused into one blob: much wider and much heavier than a normal pose.
    // A stride only gets wider; the amount of ink stays about the same.
    if (b && medM > 0 && medW > 0 && b.w > medW * 1.7 && b.mass > medM * 1.65) out.push(i);
  });
  return out;
}

export type ScaleMode = "locked" | "loose";

/** Walks keep one height. Jumps and pounces are allowed to squash and stretch. */
export function scaleModeFor(motion: string, anchor: string): ScaleMode {
  if (anchor === "air" || anchor === "cell") return "loose";
  if (/\b(jump|hop|pounce|leap|fly|flying|float|hover|attack|cast|hurt|death|defeat|roar)\b/i.test(motion)) return "loose";
  return "locked";
}

export interface FrameAssessment { ok: boolean; reasons: string[] }

/**
 * A sheet that can be delivered: the requested count, one character per frame,
 * and no frame whose size is a different character rather than a pose.
 */
export function assessAnimationFrames(frames: Frame[], expected: number, scale: ScaleMode = "locked"): FrameAssessment {
  const reasons: string[] = [];
  if (frames.length !== expected) reasons.push(`found ${frames.length} of ${expected} frames`);
  if (!framesMeasurable(frames)) return { ok: reasons.length === 0, reasons };
  const multi = multiSubjectIndexes(frames);
  if (multi.length) reasons.push(`more than one character in frame ${multi.map((i) => i + 1).join(", ")}`);
  const heights = frames.map((f) => contentBox(f)?.h ?? 0);
  const med = median(heights.filter((h) => h > 0));
  if (med > 0) {
    const [lo, hi] = scale === "locked" ? [0.72, 1.38] : [0.48, 1.9];
    const bad = heights.map((h, i) => (h < med * lo || h > med * hi ? i : -1)).filter((i) => i >= 0);
    if (bad.length) reasons.push(`scale jumps in frame ${bad.map((i) => i + 1).join(", ")}`);
  }
  return { ok: reasons.length === 0, reasons };
}

/**
 * Where a frame is pinned: `ay` is the bottom of the feet, `ax` is the
 * horizontal centre of the torso (median opaque x in the upper body, so a
 * stepping paw or a tail does not drag the character sideways).
 */
export function feetAnchor(raw: { data: Buffer; width: number; height: number }): { ax: number; ay: number } {
  const b = contentBox(raw);
  if (!b) return { ax: raw.width / 2, ay: raw.height };
  const yCut = b.y0 + Math.max(1, Math.round(b.h * 0.58));
  const xs: number[] = [];
  for (let y = b.y0; y < yCut; y++) {
    for (let x = b.x0; x <= b.x1; x++) {
      if (raw.data[(y * raw.width + x) * 4 + 3] >= ALPHA) xs.push(x);
    }
  }
  xs.sort((p, q) => p - q);
  const ax = xs.length ? xs[Math.floor(xs.length / 2)] : (b.x0 + b.x1) / 2;
  return { ax, ay: b.y1 + 1 };
}

/**
 * Pull frames onto one height so the body does not zoom between frames.
 * A one-pixel difference is enough to snap: that is the jitter people fix by
 * hand. A real crouch or leap (loose motions, outside ±10%) is left alone.
 * Extreme outliers on a locked motion are left for {@link assessAnimationFrames}.
 */
export async function normalizeFrameScale(frames: Frame[], pixel: boolean, scale: ScaleMode = "locked"): Promise<Frame[]> {
  if (!framesMeasurable(frames) || frames.length < 2) return frames;
  const heights = frames.map((f) => contentBox(f)?.h ?? f.height);
  const med = median(heights);
  if (med < 8) return frames;
  const [lo, hi] = scale === "locked" ? [0.72, 1.38] : [0.9, 1.111];
  return Promise.all(frames.map(async (f, i) => {
    const k = med / Math.max(1, heights[i]);
    if (k < lo || k > hi || Math.abs(heights[i] - med) < 1) return f;
    const width = Math.max(1, Math.round(f.width * k));
    const height = Math.max(1, Math.round(f.height * k));
    const data = await sharp(f.data, { raw: { width: f.width, height: f.height, channels: 4 } })
      .resize(width, height, { kernel: pixel ? "nearest" : "lanczos3", fit: "fill" })
      .ensureAlpha()
      .raw()
      .toBuffer();
    const next: Frame = { data, width, height };
    if (f.cell) next.cell = { x: f.cell.x * (width / f.width), y: f.cell.y * (height / f.height) };
    if (f.cut) next.cut = true;
    return next;
  }));
}

export interface PixelGrid { sampleW: number; sampleH: number; frameW: number; frameH: number }

/**
 * Pixel-art output size. Shrink only by a whole number of source pixels, and
 * only while the result stays at least `sourceH` tall. Grow only by a whole
 * number of pixels. Never a fractional downscale below the source.
 */
export function outputPixelGrid(canvasW: number, canvasH: number, sourceH: number): PixelGrid {
  const minH = Math.max(1, Math.round(sourceH));
  const srcH = Math.max(1, Math.round(canvasH));
  const srcW = Math.max(1, Math.round(canvasW));
  let factor = 1;
  while (factor < 64 && Math.floor(srcH / (factor + 1)) >= minH) factor += 1;
  const sampleH = Math.max(1, Math.floor(srcH / factor));
  const sampleW = Math.max(1, Math.floor(srcW / factor));
  const up = sampleH >= minH ? 1 : Math.max(1, Math.ceil(minH / sampleH));
  return { sampleW, sampleH, frameW: sampleW * up, frameH: sampleH * up };
}

/** Painted output: the frame is the source height. The model sheet is larger; that detail is scaled to the file the user uploaded, not below it. */
export function outputPaintedSize(canvasW: number, canvasH: number, sourceH: number): { frameW: number; frameH: number } {
  const frameH = Math.max(1, Math.round(sourceH));
  const frameW = Math.max(1, Math.round((Math.max(1, canvasW) * frameH) / Math.max(1, canvasH)));
  return { frameW, frameH };
}

/**
 * The sprite flattened on white for the image model (512, contain), plus the
 * frame height the sheet must keep. A 512 upload stays 512. A larger upload
 * is not delivered smaller than its own height. A smaller one is delivered at
 * the 512 working size, which is an upscale.
 */
export async function prepareAnimationReference(buffer: Buffer, pixel: boolean): Promise<{ reference: Buffer; frameHeight: number }> {
  const meta = await sharp(buffer).metadata();
  const sourceH = meta.height && meta.height >= 8 ? meta.height : 512;
  const reference = await sharp(buffer)
    .resize(512, 512, { fit: "contain", background: { r: 255, g: 255, b: 255, alpha: 1 }, kernel: pixel ? "nearest" : "lanczos3" })
    .flatten({ background: "#ffffff" })
    .png()
    .toBuffer();
  return { reference, frameHeight: Math.min(4096, Math.max(sourceH, 512)) };
}

/** Width/height of the non-white pixels in a reference flattened on white. 0 when the buffer is not an image. */
export async function referenceContentAspect(reference: Buffer): Promise<number> {
  try {
    const { data, info } = await sharp(reference).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const w = info.width, h = info.height;
    let x0 = w, x1 = -1, y0 = h, y1 = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        if (data[i] > 246 && data[i + 1] > 246 && data[i + 2] > 246) continue;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
    if (x1 < 0 || y1 < 0) return 0;
    return (x1 - x0 + 1) / Math.max(1, y1 - y0 + 1);
  } catch {
    return 0;
  }
}
