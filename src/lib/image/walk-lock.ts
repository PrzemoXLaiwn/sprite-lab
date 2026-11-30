// Direction-sheet helpers. The walk used to paste the reference torso onto
// generated legs; that left a visible seam and was removed. These helpers
// only crop a reference, drop a spare figure, and put every view on one height.

import sharp from "sharp";
import type { Frame } from "./animation";
import { keySpriteBackground } from "./sprite-postprocess";

const ALPHA = 128;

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
 * Scale every view so the character is the same height. The target is the
 * reference character, so a generated front view is not left smaller than
 * the side-view sprite it sits next to.
 */
export async function matchCharacterHeight(frames: Frame[], pixel: boolean, targetHeight?: number): Promise<Frame[]> {
  const heights = frames.map((f) => contentBox(f)?.h ?? f.height);
  const target = targetHeight && targetHeight > 4 ? targetHeight : median(heights);
  if (target < 8) return frames;
  return Promise.all(frames.map(async (frame, i) => {
    const h = heights[i];
    if (!h || Math.abs(h - target) < 2) return frame;
    return scaleFrame(frame, target / h, pixel);
  }));
}

/**
 * A generated "front" that is as wide as the side-view reference is another
 * profile, not a chest-on view. Front and back of a side-on animal are narrower.
 */
export function isSameProfile(reference: Frame, frame: Frame): boolean {
  const ref = contentBox(reference);
  const got = contentBox(frame);
  if (!ref || !got || ref.h < 8 || got.h < 8) return false;
  const refAspect = ref.w / ref.h;
  if (refAspect < 1.12) return false;
  const gotAspect = got.w / got.h;
  return gotAspect > refAspect * 0.82;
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

async function scaleFrame(frame: Frame, k: number, pixel: boolean): Promise<Frame> {
  const width = Math.max(1, Math.round(frame.width * k));
  const height = Math.max(1, Math.round(frame.height * k));
  const data = await sharp(frame.data, { raw: { width: frame.width, height: frame.height, channels: 4 } })
    .resize(width, height, { kernel: pixel ? "nearest" : "lanczos3", fit: "fill" })
    .ensureAlpha()
    .raw()
    .toBuffer();
  return { data, width, height, cell: frame.cell, cut: frame.cut };
}

function crop(raw: { data: Buffer; width: number; height: number }, x: number, y: number, w: number, h: number): Frame {
  const data = Buffer.alloc(w * h * 4);
  for (let row = 0; row < h; row++) {
    const s = ((y + row) * raw.width + x) * 4;
    raw.data.copy(data, row * w * 4, s, s + w * 4);
  }
  return { data, width: w, height: h };
}

/** Horizontal flip. Used so the left view is the right profile, not a second drawing. */
export function mirrorFrame(frame: Frame): Frame {
  const data = Buffer.alloc(frame.data.length);
  for (let y = 0; y < frame.height; y++) {
    for (let x = 0; x < frame.width; x++) {
      const src = (y * frame.width + x) * 4;
      const dst = (y * frame.width + (frame.width - 1 - x)) * 4;
      frame.data.copy(data, dst, src, src + 4);
    }
  }
  return { data, width: frame.width, height: frame.height, cell: frame.cell, cut: frame.cut };
}

/**
 * Build front, right, back, left. The reference fills the facing it already
 * has. Left is a copy of right here and {@link withMirroredLeft} flips it.
 */
export function placeCardinalViews(facing: "front" | "right" | "back" | "left", reference: Frame, generatedViews: ("front" | "right" | "back" | "left")[], generated: Frame[]): Frame[] | null {
  const order = ["front", "right", "back", "left"] as const;
  const byView = new Map<string, Frame>();
  if (facing === "left") byView.set("right", mirrorFrame(reference));
  else byView.set(facing, reference);
  generatedViews.forEach((view, i) => { if (generated[i]) byView.set(view, generated[i]); });
  const right = byView.get("right");
  if (!right) return null;
  const ordered = order.map((view) => (view === "left" ? right : byView.get(view)));
  if (ordered.some((f) => !f)) return null;
  return ordered as Frame[];
}

export function withMirroredLeft(frames: Frame[]): Frame[] {
  if (frames.length < 4 || !frames[1]) return frames;
  const out = frames.slice();
  out[3] = mirrorFrame(frames[1]);
  return out;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
};
