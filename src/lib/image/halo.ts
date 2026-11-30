// =============================================================================
// Halo cleanup — after the white key, before the sheet is assembled
// =============================================================================
// keySpriteBackground flood-fills from the border (tolerance 32). A light rim
// stops it, so the white between the legs stays. despillEdges only runs for a
// chroma key. repairMatte only strips a light rim pixel when the pixel inward
// of it is darker, so a pale rim on a pale neighbour survives.
//
// This pass removes enclosed near-background islands that are not a colour of
// the source sprite (a white shirt stays white), then recolours or deletes a
// two-pixel rim that is near-white or greenish and lighter than the body.

import sharp from "sharp";
import type { Frame } from "./animation";
import { keySpriteBackground } from "./sprite-postprocess";

const ALPHA = 128;

export interface Rgba {
  data: Buffer;
  width: number;
  height: number;
}

export interface SourcePalette {
  /** Bucket centroids of opaque source colours. */
  colors: [number, number, number][];
}

export interface HaloCount {
  /** Rim pixels that are greenish and not in the source palette. */
  green: number;
  /** Rim pixels that are near-white and not in the source palette. */
  light: number;
}

const NEAR_WHITE_LUMA = 200;
const NEAR_WHITE_CHROMA = 36;

function luma(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function chroma(r: number, g: number, b: number): number {
  return Math.max(r, g, b) - Math.min(r, g, b);
}

export function isNearWhite(r: number, g: number, b: number): boolean {
  return luma(r, g, b) >= NEAR_WHITE_LUMA && chroma(r, g, b) <= NEAR_WHITE_CHROMA;
}

export function isGreenish(r: number, g: number, b: number): boolean {
  return g >= 120 && g > r + 15 && g > b + 15;
}

function opaque(data: Buffer, p: number): boolean {
  return data[p * 4 + 3] >= ALPHA;
}

/** Opaque colours of a sprite whose background is already transparent. */
export function paletteFrom(raw: Rgba): SourcePalette {
  const buckets = new Map<number, { n: number; r: number; g: number; b: number }>();
  const { data, width, height } = raw;
  for (let p = 0; p < width * height; p++) {
    if (!opaque(data, p)) continue;
    const i = p * 4;
    const key = ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4);
    const e = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
    e.n++; e.r += data[i]; e.g += data[i + 1]; e.b += data[i + 2];
    buckets.set(key, e);
  }
  const colors: [number, number, number][] = [];
  for (const e of buckets.values()) colors.push([e.r / e.n, e.g / e.n, e.b / e.n]);
  return { colors };
}

export function inPalette(r: number, g: number, b: number, palette: SourcePalette): boolean {
  for (const [cr, cg, cb] of palette.colors) {
    const dr = r - cr, dg = g - cg, db = b - cb;
    if (dr * dr + dg * dg + db * db <= 28 * 28) return true;
  }
  return false;
}

/** Key a reference PNG and read the subject's colours. Null when it is not an image. */
export async function paletteFromPng(png: Buffer): Promise<SourcePalette | null> {
  try {
    const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const raw: Rgba = { data: Buffer.from(data), width: info.width, height: info.height };
    keySpriteBackground(raw, { tolerance: 32, fringePasses: 1 });
    const palette = paletteFrom(raw);
    return palette.colors.length ? palette : null;
  } catch {
    return null;
  }
}

/**
 * Enclosed near-white or greenish islands (between the legs, under an arm or
 * a tail) become transparent. A region whose colour is in the source palette
 * is the subject — a white shirt — and stays.
 */
export function removeEnclosedIslands(raw: Rgba, palette: SourcePalette): number {
  const { data, width, height } = raw;
  const seen = new Uint8Array(width * height);
  let opaqueCount = 0;
  for (let p = 0; p < width * height; p++) if (opaque(data, p)) opaqueCount++;
  const cap = Math.max(12, Math.round(opaqueCount * 0.25));
  let cleared = 0;
  for (let start = 0; start < width * height; start++) {
    if (seen[start] || !opaque(data, start)) continue;
    const i0 = start * 4;
    if (!isIslandColor(data[i0], data[i0 + 1], data[i0 + 2])) { seen[start] = 1; continue; }
    const region: number[] = [];
    const stack = [start];
    seen[start] = 1;
    let touchesBorder = false;
    while (stack.length) {
      const p = stack.pop()!;
      region.push(p);
      const x = p % width, y = (p - x) / width;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) touchesBorder = true;
      const next = [x > 0 ? p - 1 : -1, x < width - 1 ? p + 1 : -1, y > 0 ? p - width : -1, y < height - 1 ? p + width : -1];
      for (const q of next) {
        if (q < 0 || seen[q] || !opaque(data, q)) continue;
        const j = q * 4;
        if (!isIslandColor(data[j], data[j + 1], data[j + 2])) continue;
        seen[q] = 1;
        stack.push(q);
      }
    }
    if (touchesBorder || region.length < 4 || region.length > cap) continue;
    let r = 0, g = 0, b = 0;
    for (const p of region) { r += data[p * 4]; g += data[p * 4 + 1]; b += data[p * 4 + 2]; }
    const n = region.length;
    if (inPalette(r / n, g / n, b / n, palette)) continue;
    for (const p of region) data[p * 4 + 3] = 0;
    cleared += region.length;
  }
  return cleared;
}

function isIslandColor(r: number, g: number, b: number): boolean {
  return isNearWhite(r, g, b) || isGreenish(r, g, b);
}

/**
 * Two rings of opaque pixels against transparency. Near-white or greenish
 * pixels that are lighter than the body just inside them take that body's
 * colour. Pixel art is snapped to hard alpha.
 */
export function cleanRim(raw: Rgba, palette: SourcePalette, pixel: boolean): number {
  let changed = 0;
  for (let ring = 0; ring < 2; ring++) changed += cleanRimRing(raw, palette);
  if (pixel) hardenAlpha(raw);
  return changed;
}

function cleanRimRing(raw: Rgba, palette: SourcePalette): number {
  const { data, width, height } = raw;
  const edits: { p: number; r: number; g: number; b: number }[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      if (!opaque(data, p)) continue;
      const touches =
        (x > 0 && !opaque(data, p - 1)) || (x < width - 1 && !opaque(data, p + 1)) ||
        (y > 0 && !opaque(data, p - width)) || (y < height - 1 && !opaque(data, p + width));
      if (!touches) continue;
      const i = p * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const green = isGreenish(r, g, b);
      if (!isNearWhite(r, g, b) && !green) continue;
      if (inPalette(r, g, b, palette)) continue;
      const inward = inwardColor(raw, x, y);
      if (!inward) continue;
      if (!green && luma(r, g, b) <= luma(inward[0], inward[1], inward[2]) + 8) continue;
      edits.push({ p, r: inward[0], g: inward[1], b: inward[2] });
    }
  }
  for (const e of edits) {
    const i = e.p * 4;
    data[i] = e.r; data[i + 1] = e.g; data[i + 2] = e.b; data[i + 3] = 255;
  }
  return edits.length;
}

/** First solid body colour inward from a rim pixel, ignoring the fringe itself. */
function inwardColor(raw: Rgba, x: number, y: number): [number, number, number] | null {
  const { data, width, height } = raw;
  const p = y * width + x;
  const dirs: Array<[number, number]> = [];
  if (x > 0 && !opaque(data, p - 1)) dirs.push([1, 0]);
  if (x < width - 1 && !opaque(data, p + 1)) dirs.push([-1, 0]);
  if (y > 0 && !opaque(data, p - width)) dirs.push([0, 1]);
  if (y < height - 1 && !opaque(data, p + width)) dirs.push([0, -1]);
  for (const [sx, sy] of dirs) {
    for (let s = 1; s <= 6; s++) {
      const ix = x + sx * s, iy = y + sy * s;
      if (ix < 0 || iy < 0 || ix >= width || iy >= height) break;
      const q = iy * width + ix;
      if (!opaque(data, q)) continue;
      const j = q * 4;
      const r = data[j], g = data[j + 1], b = data[j + 2];
      if (isNearWhite(r, g, b) || isGreenish(r, g, b)) continue;
      return [r, g, b];
    }
  }
  return null;
}

function hardenAlpha(raw: Rgba): void {
  const { data } = raw;
  for (let i = 3; i < data.length; i += 4) data[i] = data[i] >= ALPHA ? 255 : 0;
}

/** Rim pixels that are still near-white or greenish and are not source colours. */
export function countResidualHalo(raw: Rgba, palette: SourcePalette): HaloCount {
  const { data, width, height } = raw;
  const ring = new Uint8Array(width * height);
  const mark = (p: number) => { if (opaque(data, p)) ring[p] = 1; };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      if (opaque(data, p)) continue;
      if (x > 0) mark(p - 1);
      if (x < width - 1) mark(p + 1);
      if (y > 0) mark(p - width);
      if (y < height - 1) mark(p + width);
    }
  }
  // Second ring: opaque pixels touching the first ring.
  const ring2: number[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      if (!opaque(data, p) || ring[p]) continue;
      const touches =
        (x > 0 && ring[p - 1]) || (x < width - 1 && ring[p + 1]) ||
        (y > 0 && ring[p - width]) || (y < height - 1 && ring[p + width]);
      if (touches) ring2.push(p);
    }
  }
  let green = 0, light = 0;
  const tally = (p: number) => {
    const i = p * 4;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    if (inPalette(r, g, b, palette)) return;
    if (isGreenish(r, g, b)) green++;
    else if (isNearWhite(r, g, b)) light++;
  };
  for (let p = 0; p < ring.length; p++) if (ring[p]) tally(p);
  for (const p of ring2) tally(p);
  return { green, light };
}

export function haloWithinLimit(count: HaloCount): boolean {
  return count.green === 0 && count.light <= 4;
}

/** Islands, then the rim. Returns a new frame; the input buffer is not changed. */
export function clearFrameHalo(frame: Frame, palette: SourcePalette, pixel: boolean): Frame {
  const data = Buffer.from(frame.data);
  const raw: Rgba = { data, width: frame.width, height: frame.height };
  removeEnclosedIslands(raw, palette);
  cleanRim(raw, palette, pixel);
  const next: Frame = { data, width: frame.width, height: frame.height };
  if (frame.cell) next.cell = frame.cell;
  if (frame.cut) next.cut = true;
  return next;
}

export async function dehaloFrames(frames: Frame[], sourcePng: Buffer, pixel: boolean): Promise<Frame[]> {
  const palette = await paletteFromPng(sourcePng);
  if (!palette) return frames;
  return frames.map((frame) => clearFrameHalo(frame, palette, pixel));
}
