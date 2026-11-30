// =============================================================================
// Walk body lock — the torso and head stay the reference drawing
// =============================================================================
// Nano Banana redraws the whole cat every frame, so the body stretches even
// when the prompt names a walk cycle. Runware's animation call has no mask
// and no denoise. The edit tool already solves that locally: generate the
// pose, then put the original pixels back everywhere that must not change.
// Here that region is the upper body. Legs (and a tail that hangs into them)
// stay from the generated frame. A frame whose torso is too far from the
// reference is rejected — the legs would not meet the pasted body.

import sharp from "sharp";
import type { Frame } from "./animation";
import { keySpriteBackground } from "./sprite-postprocess";

const ALPHA = 128;
/** Top fraction of the silhouette that is torso + head. The rest may step. */
export const TORSO_FRACTION = 0.55;
/** Upper-body width may differ from the reference by this much. */
export const TORSO_WIDTH_LIMIT = 0.18;
/** Upper-body opaque area, after height is normalised, may differ by this much. */
export const TORSO_AREA_LIMIT = 0.22;

export interface ContentBox { x0: number; y0: number; x1: number; y1: number; w: number; h: number }

export function contentBox(raw: { data: Buffer; width: number; height: number }): ContentBox | null {
  const { data, width, height } = raw;
  if (data.length !== width * height * 4) return null;
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] < ALPHA) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) return null;
  return { x0, y0, x1, y1, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

export interface TorsoDeviation { width: number; area: number }

/** How far a frame's upper body is from the reference, after matching height. 0 = identical proportions. */
export function torsoDeviation(reference: Frame, frame: Frame): TorsoDeviation | null {
  const ref = contentBox(reference);
  const got = contentBox(frame);
  if (!ref || !got || ref.h < 8 || got.h < 8) return null;
  const refUpper = upperStats(reference, ref, TORSO_FRACTION);
  const gotUpper = upperStats(frame, got, TORSO_FRACTION);
  if (refUpper.area < 8 || gotUpper.area < 8 || refUpper.width < 2) return null;
  const scale = ref.h / got.h;
  return {
    width: Math.abs((gotUpper.width * scale) / refUpper.width - 1),
    area: Math.abs((gotUpper.area * scale * scale) / refUpper.area - 1),
  };
}

export function torsoWithinLimit(dev: TorsoDeviation | null, width = TORSO_WIDTH_LIMIT, area = TORSO_AREA_LIMIT): boolean {
  if (!dev) return true;
  return dev.width <= width && dev.area <= area;
}

function upperStats(raw: Frame, box: ContentBox, fraction: number): { area: number; width: number } {
  const cut = box.y0 + Math.max(1, Math.round(box.h * fraction));
  let area = 0, x0 = box.x1, x1 = box.x0;
  for (let y = box.y0; y < cut; y++) {
    for (let x = box.x0; x <= box.x1; x++) {
      if (raw.data[(y * raw.width + x) * 4 + 3] < ALPHA) continue;
      area++;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
    }
  }
  return { area, width: x1 >= x0 ? x1 - x0 + 1 : 0 };
}

/** The reference sprite, background removed and cropped. Null when the buffer is not an image. */
export async function cutoutFromWhite(png: Buffer): Promise<Frame | null> {
  try {
    const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const raw = { data: Buffer.from(data), width: info.width, height: info.height };
    keySpriteBackground(raw, { tolerance: 32, fringePasses: 1 });
    const box = contentBox(raw);
    if (!box || box.w < 4 || box.h < 8) return null;
    return crop(raw, box.x0, box.y0, box.w, box.h);
  } catch {
    return null;
  }
}

/**
 * Paste the reference torso and head onto each frame. Generated pixels are
 * scaled down to the reference height when they are larger, never up.
 * Rows above the leg line are replaced with the reference, so the body cannot
 * squash. Legs stay from the generated frame.
 */
export async function lockUpperBody(reference: Frame, frames: Frame[], pixel: boolean): Promise<Frame[]> {
  const refBox = contentBox(reference);
  if (!refBox) return frames;
  const cut = Math.max(1, Math.round(refBox.h * TORSO_FRACTION));
  const refBody = crop(reference, refBox.x0, refBox.y0, refBox.w, refBox.h);
  return Promise.all(frames.map((frame) => pasteTorso(refBody, cut, frame, pixel)));
}

async function pasteTorso(refBody: Frame, cut: number, frame: Frame, pixel: boolean): Promise<Frame> {
  const box = contentBox(frame);
  if (!box) return frame;
  const scaled = box.h > refBody.height + 1 ? await scaleFrame(frame, refBody.height / box.h, pixel) : frame;
  const sBox = contentBox(scaled) ?? { x0: 0, y0: 0, x1: scaled.width - 1, y1: scaled.height - 1, w: scaled.width, h: scaled.height };
  const body = crop(scaled, sBox.x0, sBox.y0, sBox.w, sBox.h);
  const width = Math.max(refBody.width, body.width);
  const height = Math.max(refBody.height, body.height);
  const out = blank(width, height);
  const refX = Math.round((width - refBody.width) / 2);
  const bodyX = Math.round((width - body.width) / 2);
  const refY = height - refBody.height;
  const bodyY = height - body.height;
  blit(body, out, bodyX, bodyY);
  // Clear the torso band, then stamp the reference. Legs below the cut remain.
  for (let y = 0; y < cut; y++) {
    const dy = refY + y;
    if (dy < 0 || dy >= height) continue;
    for (let x = 0; x < width; x++) out.data[(dy * width + x) * 4 + 3] = 0;
  }
  for (let y = 0; y < cut; y++) {
    const dy = refY + y;
    if (dy < 0 || dy >= height) continue;
    for (let x = 0; x < refBody.width; x++) {
      const si = (y * refBody.width + x) * 4;
      if (refBody.data[si + 3] < ALPHA) continue;
      refBody.data.copy(out.data, (dy * width + refX + x) * 4, si, si + 4);
    }
  }
  const cropped = contentBox(out);
  return cropped ? crop(out, cropped.x0, cropped.y0, cropped.w, cropped.h) : { data: out.data, width, height };
}

async function scaleFrame(frame: Frame, k: number, pixel: boolean): Promise<Frame> {
  const width = Math.max(1, Math.round(frame.width * k));
  const height = Math.max(1, Math.round(frame.height * k));
  const data = await sharp(frame.data, { raw: { width: frame.width, height: frame.height, channels: 4 } })
    .resize(width, height, { kernel: pixel ? "nearest" : "lanczos3", fit: "fill" })
    .ensureAlpha()
    .raw()
    .toBuffer();
  return { data, width, height };
}

function blank(width: number, height: number): Frame {
  return { data: Buffer.alloc(width * height * 4), width, height };
}

function crop(raw: { data: Buffer; width: number; height: number }, x: number, y: number, w: number, h: number): Frame {
  const data = Buffer.alloc(w * h * 4);
  for (let row = 0; row < h; row++) {
    const s = ((y + row) * raw.width + x) * 4;
    raw.data.copy(data, row * w * 4, s, s + w * 4);
  }
  return { data, width: w, height: h };
}

function blit(src: Frame, dst: Frame, ox: number, oy: number) {
  for (let y = 0; y < src.height; y++) {
    const dy = y + oy;
    if (dy < 0 || dy >= dst.height) continue;
    for (let x = 0; x < src.width; x++) {
      const dx = x + ox;
      if (dx < 0 || dx >= dst.width) continue;
      const si = (y * src.width + x) * 4;
      if (src.data[si + 3] < ALPHA) continue;
      src.data.copy(dst.data, (dy * dst.width + dx) * 4, si, si + 4);
    }
  }
}

/**
 * Drop leftover fragments when a direction sheet has one extra piece.
 * Full-size extras are kept so a real view is not thrown away.
 */
export function dropLightExtra(frames: Frame[], expected: number): Frame[] {
  if (frames.length <= expected) return frames;
  const mass = (f: Frame) => {
    let n = 0;
    for (let i = 3; i < f.data.length; i += 4) if (f.data[i] >= ALPHA) n++;
    return n;
  };
  const masses = frames.map(mass);
  const heights = frames.map((f) => f.height);
  const medH = median(heights);
  const medM = median(masses);
  let kept = frames.filter((f, i) => heights[i] >= medH * 0.62 && masses[i] >= medM * 0.4);
  if (kept.length < expected) kept = [...frames];
  if (kept.length <= expected) return kept;
  const ranked = kept.map((f) => ({ f, m: mass(f) })).sort((a, b) => a.m - b.m);
  const mid = ranked[Math.floor(ranked.length / 2)].m;
  const drop = new Set<Frame>();
  for (const item of ranked) {
    if (kept.length - drop.size <= expected) break;
    if (item.m < mid * 0.85) drop.add(item.f);
  }
  const next = kept.filter((f) => !drop.has(f));
  return next.length === expected ? next : frames;
}

/**
 * A sheet of the other three directions sometimes still includes the angle we
 * already have. Drop that one extra when its proportions match the reference.
 */
export function dropDuplicateView(frames: Frame[], reference: Frame, expected: number): Frame[] {
  if (frames.length !== expected + 1) return frames;
  const refA = reference.width / Math.max(1, reference.height);
  let drop = -1;
  let best = Infinity;
  frames.forEach((f, i) => {
    const d = Math.abs(f.width / Math.max(1, f.height) - refA);
    if (d < best) { best = d; drop = i; }
  });
  if (drop < 0 || best > 0.15) return frames;
  return frames.filter((_, i) => i !== drop);
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
};
