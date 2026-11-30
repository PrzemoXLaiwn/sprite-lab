// =============================================================================
// Hand-built cut-out parts
// =============================================================================
// The standing sprite only paints two fused leg columns. Cutting them leaves
// a seam at the hip. These legs are drawn from scratch: tapered capsules,
// stripes and paws in the fur colours sampled from the cat. Far legs are
// darker copies, shifted 8px behind the near legs.
// Runware is not available in this environment (no API key), so this is the
// fallback the brief allows.

import { blitImage, empty } from "./raster";
import { LABEL_HEAD, readSilhouette } from "./silhouette";
import {
  LEGS,
  type Image,
  type LegId,
  type QuadrupedRig,
  type Vec,
} from "./types";
import type { LegLayers, Segmented } from "./segment";

const FUR: RGB = [224, 80, 0];
const FUR_LIGHT: RGB = [232, 120, 32];
const STRIPE: RGB = [88, 20, 12];
const OUTLINE: RGB = [40, 8, 8];
const PAD: RGB = [232, 160, 112];

/** Far legs sit this many pixels toward the tail of the near legs. */
export const FAR_OFFSET_PX = 8;

type RGB = [number, number, number];

interface LocalLeg {
  hip: Vec;
  knee: Vec;
  paw: Vec;
  upper: Image;
  lower: Image;
}

export interface Cutout {
  rig: QuadrupedRig;
  parts: Segmented;
}

export function buildCutout(source: Image): Cutout {
  const silhouette = readSilhouette(source);
  const facing = silhouette.rig.facing;
  const sign = facing === "right" ? 1 : -1;
  const groundY = silhouette.rig.groundY;

  const hind = drawLeg({
    hip: { x: 28, y: 12 },
    knee: { x: 46, y: 78 },
    paw: { x: 30, y: 148 },
    rHip: 18,
    rKnee: 13,
    rAnkle: 9,
    pawRx: 16,
    pawRy: 8,
    toe: sign,
  });
  const front = drawLeg({
    hip: { x: 26, y: 12 },
    knee: { x: 14, y: 74 },
    paw: { x: 30, y: 152 },
    rHip: 15,
    rKnee: 11,
    rAnkle: 8,
    pawRx: 15,
    pawRy: 7,
    toe: sign,
  });

  // Sockets overlap the haunch so the leg is not butted against a cut edge.
  const nearHindHip = { x: facing === "right" ? 196 : source.width - 196, y: groundY - (hind.paw.y - hind.hip.y) };
  const nearFrontHip = { x: facing === "right" ? 352 : source.width - 352, y: groundY - (front.paw.y - front.hip.y) };

  const joints = { ...silhouette.rig.joints };
  placePair(joints, "bl", "br", hind, nearHindHip, sign);
  placePair(joints, "fl", "fr", front, nearFrontHip, sign);

  const rig: QuadrupedRig = { ...silhouette.rig, joints };
  const w = source.width;
  const h = source.height;
  const legs = {
    bl: stamp(hind, w, h, nearHindHip, 1),
    br: stamp(hind, w, h, { x: nearHindHip.x - sign * FAR_OFFSET_PX, y: nearHindHip.y }, 0.55),
    fl: stamp(front, w, h, nearFrontHip, 1),
    fr: stamp(front, w, h, { x: nearFrontHip.x - sign * FAR_OFFSET_PX, y: nearFrontHip.y }, 0.55),
  };

  const body = leglessTorso(source, silhouette.labels, silhouette.crotchY);
  const blank = empty(w, h);
  return {
    rig,
    parts: {
      body,
      // Head and tail stay on the torso. A separate cut there was a visible seam.
      head: blank,
      tail: [blank, empty(w, h)],
      legs,
      filled: countFilled(source, body, silhouette.labels, silhouette.crotchY),
      labels: silhouette.labels,
    },
  };
}

/** Rest pose in draw order: far legs, body, near legs. */
export function restComposite(cutout: Cutout): Image {
  const { parts } = cutout;
  const dst = empty(parts.body.width, parts.body.height);
  blitImage(parts.legs.br.upper, dst, 0, 0);
  blitImage(parts.legs.br.lower, dst, 0, 0);
  blitImage(parts.legs.fr.upper, dst, 0, 0);
  blitImage(parts.legs.fr.lower, dst, 0, 0);
  blitImage(parts.body, dst, 0, 0);
  blitImage(parts.legs.bl.upper, dst, 0, 0);
  blitImage(parts.legs.bl.lower, dst, 0, 0);
  blitImage(parts.legs.fl.upper, dst, 0, 0);
  blitImage(parts.legs.fl.lower, dst, 0, 0);
  return dst;
}

function placePair(
  joints: QuadrupedRig["joints"],
  near: LegId,
  far: LegId,
  leg: LocalLeg,
  worldHip: Vec,
  sign: number,
): void {
  const toWorld = (p: Vec, hip: Vec) => ({
    x: hip.x + (p.x - leg.hip.x),
    y: hip.y + (p.y - leg.hip.y),
  });
  const farHip = { x: worldHip.x - sign * FAR_OFFSET_PX, y: worldHip.y };
  const nearBones = LEGS[near];
  const farBones = LEGS[far];
  joints[nearBones.hip] = worldHip;
  joints[nearBones.knee] = toWorld(leg.knee, worldHip);
  joints[nearBones.paw] = toWorld(leg.paw, worldHip);
  joints[farBones.hip] = farHip;
  joints[farBones.knee] = toWorld(leg.knee, farHip);
  joints[farBones.paw] = toWorld(leg.paw, farHip);
}

function stamp(leg: LocalLeg, w: number, h: number, worldHip: Vec, shade: number): LegLayers {
  const upper = empty(w, h);
  const lower = empty(w, h);
  blitShade(leg.upper, upper, leg.hip, worldHip, shade);
  blitShade(leg.lower, lower, leg.hip, worldHip, shade);
  return { upper, lower };
}

function blitShade(src: Image, dst: Image, srcPivot: Vec, dstPivot: Vec, shade: number): void {
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      const si = (y * src.width + x) * 4;
      if (src.data[si + 3] === 0) continue;
      const dx = Math.round(dstPivot.x + (x - srcPivot.x));
      const dy = Math.round(dstPivot.y + (y - srcPivot.y));
      if (dx < 0 || dy < 0 || dx >= dst.width || dy >= dst.height) continue;
      const di = (dy * dst.width + dx) * 4;
      dst.data[di] = Math.round(src.data[si] * shade);
      dst.data[di + 1] = Math.round(src.data[si + 1] * shade);
      dst.data[di + 2] = Math.round(src.data[si + 2] * shade);
      dst.data[di + 3] = src.data[si + 3];
    }
  }
}

interface DrawOpts {
  hip: Vec;
  knee: Vec;
  paw: Vec;
  rHip: number;
  rKnee: number;
  rAnkle: number;
  pawRx: number;
  pawRy: number;
  toe: number;
}

function drawLeg(opts: DrawOpts): LocalLeg {
  const width = 96;
  const height = 180;
  const mask = new Uint8Array(width * height);
  const paint = (x: number, y: number, kind: number) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const i = y * width + x;
    if (kind > mask[i]) mask[i] = kind;
  };
  capsule(paint, opts.hip, opts.knee, opts.rHip, opts.rKnee);
  capsule(paint, opts.knee, opts.paw, opts.rKnee, opts.rAnkle);
  disc(paint, opts.knee, opts.rKnee + 1);
  paw(paint, opts.paw, opts.pawRx, opts.pawRy, opts.toe);
  // Outline ring.
  const outlined = new Uint8Array(mask);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      if (mask[y * width + x]) continue;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        if (mask[(y + dy) * width + (x + dx)]) outlined[y * width + x] = 2;
      }
    }
  }
  const upper = empty(width, height);
  const lower = empty(width, height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const kind = outlined[y * width + x];
      if (!kind) continue;
      const p = { x: x + 0.5, y: y + 0.5 };
      const upperD = distSeg(p, opts.hip, opts.knee);
      const lowerD = distSeg(p, opts.knee, opts.paw);
      const atKnee = Math.hypot(p.x - opts.knee.x, p.y - opts.knee.y) < opts.rKnee + 3;
      const color = colorOf(kind, p, opts);
      if (atKnee || upperD <= lowerD) put(upper, x, y, color);
      if (atKnee || lowerD < upperD) put(lower, x, y, color);
    }
  }
  return { hip: opts.hip, knee: opts.knee, paw: opts.paw, upper, lower };
}

function colorOf(kind: number, p: Vec, opts: DrawOpts): RGB {
  if (kind === 2) return OUTLINE;
  const along = Math.min(distSegT(p, opts.hip, opts.knee).t, 1);
  const lowerT = distSegT(p, opts.knee, opts.paw);
  const t = lowerT.d < distSeg(p, opts.hip, opts.knee) ? 0.5 + lowerT.t * 0.5 : along * 0.5;
  if (kind === 4) return PAD;
  if (Math.floor(t * 8) % 2 === 0) return STRIPE;
  return t > 0.72 ? FUR_LIGHT : FUR;
}

function capsule(paint: (x: number, y: number, k: number) => void, a: Vec, b: Vec, r0: number, r1: number): void {
  const minX = Math.floor(Math.min(a.x, b.x) - Math.max(r0, r1) - 2);
  const maxX = Math.ceil(Math.max(a.x, b.x) + Math.max(r0, r1) + 2);
  const minY = Math.floor(Math.min(a.y, b.y) - Math.max(r0, r1) - 2);
  const maxY = Math.ceil(Math.max(a.y, b.y) + Math.max(r0, r1) + 2);
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const hit = distSegT({ x: x + 0.5, y: y + 0.5 }, a, b);
      const radius = r0 + (r1 - r0) * hit.t;
      if (hit.d <= radius) paint(x, y, 1);
    }
  }
}

function disc(paint: (x: number, y: number, k: number) => void, c: Vec, r: number): void {
  for (let y = Math.floor(c.y - r - 1); y <= Math.ceil(c.y + r + 1); y++) {
    for (let x = Math.floor(c.x - r - 1); x <= Math.ceil(c.x + r + 1); x++) {
      if (Math.hypot(x + 0.5 - c.x, y + 0.5 - c.y) <= r) paint(x, y, 1);
    }
  }
}

function paw(paint: (x: number, y: number, k: number) => void, c: Vec, rx: number, ry: number, toe: number): void {
  for (let y = Math.floor(c.y - ry - 2); y <= Math.ceil(c.y + ry + 6); y++) {
    for (let x = Math.floor(c.x - rx - 4); x <= Math.ceil(c.x + rx + 8); x++) {
      const nx = (x + 0.5 - c.x) / rx;
      const ny = (y + 0.5 - c.y) / ry;
      if (nx * nx + ny * ny <= 1) paint(x, y, 1);
    }
  }
  for (const [ox, oy] of [[toe * 8, 2], [toe * 13, -1], [toe * 4, 4]] as const) {
    disc(paint, { x: c.x + ox, y: c.y + oy }, 4);
  }
  // Pad on the sole.
  for (let y = Math.floor(c.y); y <= Math.ceil(c.y + ry); y++) {
    for (let x = Math.floor(c.x - 6); x <= Math.ceil(c.x + 6); x++) {
      if (Math.hypot(x + 0.5 - c.x, y + 0.5 - (c.y + 2)) < 5) paint(x, y, 4);
    }
  }
}

function put(image: Image, x: number, y: number, color: RGB): void {
  const i = (y * image.width + x) * 4;
  image.data[i] = color[0];
  image.data[i + 1] = color[1];
  image.data[i + 2] = color[2];
  image.data[i + 3] = 255;
}

function distSeg(p: Vec, a: Vec, b: Vec): number {
  return distSegT(p, a, b).d;
}

function distSegT(p: Vec, a: Vec, b: Vec): { d: number; t: number } {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const len2 = abx * abx + aby * aby;
  let t = len2 > 0 ? ((p.x - a.x) * abx + (p.y - a.y) * aby) / len2 : 0;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const x = a.x + abx * t;
  const y = a.y + aby * t;
  return { d: Math.hypot(p.x - x, p.y - y), t };
}

/**
 * The original sprite with the dangling legs removed. The belly edge is
 * extended a few pixels with the fur just above the cut, so the haunch is
 * solid fur rather than a hole or a straight slice.
 */
function leglessTorso(source: Image, labels: Uint8Array, crotchY: number): Image {
  const { width: w, height: h } = source;
  const body = empty(w, h);
  const cut = Math.round(crotchY);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const si = i * 4;
      if (source.data[si + 3] < 16) continue;
      const label = labels[i];
      const isLeg = label >= 2 && label !== LABEL_HEAD && y >= cut;
      if (isLeg) continue;
      body.data[si] = source.data[si];
      body.data[si + 1] = source.data[si + 1];
      body.data[si + 2] = source.data[si + 2];
      body.data[si + 3] = source.data[si + 3];
    }
  }
  // Continue the belly colour down across the cut so the edge is not a flat chop.
  for (let y = cut; y < Math.min(h, cut + 18); y++) {
    for (let x = 1; x < w - 1; x++) {
      const di = (y * w + x) * 4;
      if (body.data[di + 3] > 16) continue;
      const above = ((cut - 2) * w + x) * 4;
      if (source.data[above + 3] < 16) continue;
      // Only fill where a leg used to hang, not the open air beside the cat.
      if (labels[(cut + 4) * w + x] < 2) continue;
      const stripe = (y - cut) % 9 < 3;
      body.data[di] = stripe ? STRIPE[0] : source.data[above];
      body.data[di + 1] = stripe ? STRIPE[1] : source.data[above + 1];
      body.data[di + 2] = stripe ? STRIPE[2] : source.data[above + 2];
      body.data[di + 3] = 255;
    }
  }
  return body;
}

function countFilled(source: Image, body: Image, labels: Uint8Array, crotchY: number): number {
  let n = 0;
  const cut = Math.round(crotchY);
  for (let y = cut; y < Math.min(source.height, cut + 18); y++) {
    for (let x = 0; x < source.width; x++) {
      const label = labels[y * source.width + x];
      if (label < 2) continue;
      if (body.data[(y * source.width + x) * 4 + 3] > 16 && source.data[(y * source.width + x) * 4 + 3] > 16) n++;
    }
  }
  return n;
}
