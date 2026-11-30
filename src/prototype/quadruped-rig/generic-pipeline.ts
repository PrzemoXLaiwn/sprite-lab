// =============================================================================
// Generic cut-out walk
// =============================================================================
// One path for any uploaded sprite. Body type and facing come from the alpha
// silhouette. Limbs are the columns under the belly curve, so the underside
// stays the original rounded outline instead of a flat cut. A side-view
// quadruped that only draws two columns gets darker far limbs behind the body.
// Nothing here is tuned to a single character.

import { empty, solidMask } from "./raster";
import type { LegLayers, Segmented } from "./segment";
import {
  JOINT_NAMES,
  LEGS,
  type Facing,
  type Image,
  type LegId,
  type QuadrupedRig,
  type Vec,
} from "./types";

export type BodyKind = "quadruped" | "biped";
export type View = "side" | "front";

export interface Classification {
  kind: BodyKind;
  view: View;
  facing: Facing;
}

export interface GenericCutout {
  classification: Classification;
  rig: QuadrupedRig;
  parts: Segmented;
  /** Human-readable notes about what the silhouette did and did not find. */
  notes: string[];
}

interface Box { x0: number; y0: number; x1: number; y1: number }
interface Run { x0: number; x1: number }

const QUAD_IDS: LegId[] = ["bl", "br", "fl", "fr"];

export function animateParts(source: Image): GenericCutout {
  const keyed = upscaleSmall(keyFlatBackground(source));
  const mask = solidMask(keyed, 20);
  const box = bounds(mask, keyed.width, keyed.height);
  if (!box) throw new Error("Sprite is empty");
  const classification = classify(mask, keyed.width, box);
  const notes = [
    `${classification.kind} ${classification.view} facing ${classification.facing}`,
  ];
  const belly = bellyCurve(mask, keyed.width, box);
  const maxW = widestRun(mask, keyed.width, box);
  const columns = footColumns(mask, keyed.width, box, belly);
  notes.push(`${columns.length} limb column(s) under the belly`);
  const limbs = columns.map((column, index) => growLimb(mask, keyed, column, belly, index, maxW));
  const labels = new Uint8Array(keyed.width * keyed.height);
  for (const limb of limbs) {
    for (const i of limb.pixels) labels[i] = 2 + limb.slot;
  }
  const tailPixels = tailFlood(mask, keyed.width, box, classification, labels);
  notes.push(`limbs ${limbs.map((limb) => limb.pixels.length).join(",")}`);
  const headPixels = traceAppendage(mask, keyed.width, keyed.height, box, classification, "head", labels, belly);
  for (const i of tailPixels) labels[i] = 1;
  for (const i of headPixels) labels[i] = 6;
  notes.push(`head ${headPixels.length}px, tail ${tailPixels.length}px`);
  if (!tailPixels.length) notes.push("no tail");

  const body = cutBody(keyed, labels);
  const filled = inpaintSockets(body, labels, belly);
  const head = pixelsToImage(keyed, headPixels);
  const tail = splitTail(keyed, tailPixels, box, classification.facing);

  const rig = blankRig(keyed.width, keyed.height, classification.facing, box.y1);
  const legs = emptyLegs(keyed.width, keyed.height);
  assignLimbs(keyed, limbs, classification, rig, legs, notes);

  rig.joints.head = centroid(headPixels, keyed.width) ?? { x: (box.x0 + box.x1) / 2, y: box.y0 + 8 };
  rig.joints.neck = {
    x: rig.joints.head.x * 0.45 + rig.joints.chest.x * 0.55,
    y: rig.joints.head.y * 0.45 + rig.joints.chest.y * 0.55,
  };
  const tailPts = tailAxis(tailPixels, keyed.width, classification.facing, rig.joints.pelvis);
  rig.joints.tailBase = tailPts.base;
  rig.joints.tailMid = tailPts.mid;
  rig.joints.tailTip = tailPts.tip;

  return {
    classification,
    rig,
    notes,
    parts: { body, head, tail, legs, filled, labels },
  };
}

export function classify(mask: Uint8Array, w: number, box: Box): Classification {
  const bw = box.x1 - box.x0 + 1;
  const bh = box.y1 - box.y0 + 1;
  const aspect = bw / bh;
  const feet = footRuns(mask, w, box).length;
  const head = endScores(mask, w, box);
  // The top sliver, not the whole upper body. A side-on tail or mane sits at
  // one end; a front-facing head sits in the middle.
  const topCentered = Math.abs(head.topX - (box.x0 + box.x1) / 2) < bw * 0.18;
  const view: View = aspect < 1.2 && topCentered ? "front" : "side";
  const facing: Facing = view === "front" ? "right" : head.facing;
  const kind: BodyKind = view === "side" && feet >= 2 && (feet >= 3 || aspect >= 1.08)
    ? "quadruped"
    : "biped";
  return { kind, view, facing };
}

function endScores(mask: Uint8Array, w: number, box: Box): { facing: Facing; topX: number; tailish: boolean } {
  const bw = box.x1 - box.x0 + 1;
  const edge = Math.max(4, Math.round(bw * 0.18));
  const score = (x0: number, x1: number) => {
    let n = 0;
    let sy = 0;
    let minY = box.y1;
    let maxY = box.y0;
    for (let y = box.y0; y <= box.y1; y++) {
      for (let x = x0; x <= x1; x++) {
        if (!mask[y * w + x]) continue;
        n++;
        sy += y;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    const height = n ? maxY - minY + 1 : 1;
    const thin = height / Math.max(1, x1 - x0 + 1);
    return { n, mean: n ? sy / n : box.y0, thin, minY };
  };
  const left = score(box.x0, box.x0 + edge);
  const right = score(box.x1 - edge, box.x1);
  // The head is the bulky end. A tall thin end is a tail or a curl.
  const bh = box.y1 - box.y0 + 1;
  // A raised wide plume is a tail. A raised thin end is a head.
  const higherLeft = left.mean < right.mean - bh * 0.06;
  const higherRight = right.mean < left.mean - bh * 0.06;
  let facing: Facing;
  if (higherLeft && left.thin < right.thin) facing = "right";
  else if (higherRight && right.thin < left.thin) facing = "left";
  else if (higherLeft) facing = "left";
  else if (higherRight) facing = "right";
  else facing = right.n / (1 + right.thin) >= left.n / (1 + left.thin) ? "right" : "left";
  const tailish = Math.max(left.thin, right.thin) > 1.4 || Math.abs(left.minY - right.minY) > bh * 0.18;
  let topN = 0;
  let topX = 0;
  const topY = box.y0 + (box.y1 - box.y0) * 0.14;
  for (let y = box.y0; y <= topY; y++) {
    for (let x = box.x0; x <= box.x1; x++) {
      if (!mask[y * w + x]) continue;
      topN++;
      topX += x;
    }
  }
  return { facing, topX: topN ? topX / topN : (box.x0 + box.x1) / 2, tailish };
}

/** Widest run whose centre sits in the middle of the body, so a tail plume does not set the scale. */
function widestRun(mask: Uint8Array, w: number, box: Box): number {
  const bw = box.x1 - box.x0 + 1;
  const mid0 = box.x0 + bw * 0.22;
  const mid1 = box.x1 - bw * 0.22;
  let maxW = 1;
  for (let y = box.y0; y <= box.y1; y++) {
    for (const run of rowRuns(mask, w, y, box.x0, box.x1 + 1)) {
      const centre = (run.x0 + run.x1) / 2;
      if (centre < mid0 || centre > mid1) continue;
      maxW = Math.max(maxW, run.x1 - run.x0 + 1);
    }
  }
  return maxW;
}

function bellyCurve(mask: Uint8Array, w: number, box: Box): Int16Array {
  const curve = new Int16Array(w);
  curve.fill(box.y1);
  const torso = widestRun(mask, w, box);
  for (let y = box.y0; y <= box.y1; y++) {
    for (const run of rowRuns(mask, w, y, box.x0, box.x1 + 1)) {
      if (run.x1 - run.x0 + 1 < torso * 0.62) continue;
      for (let x = run.x0; x <= run.x1; x++) curve[x] = y;
    }
  }
  return curve;
}

function footRuns(mask: Uint8Array, w: number, box: Box): Run[] {
  const limit = box.y1 - Math.max(6, Math.round((box.y1 - box.y0) * 0.12));
  for (let y = box.y1; y >= limit; y--) {
    const runs = rowRuns(mask, w, y, box.x0, box.x1 + 1).filter((run) => run.x1 - run.x0 >= 3);
    if (runs.length >= 2) return runs.slice(0, 4);
  }
  return [];
}

interface Column { x0: number; x1: number; pawX: number; pawY: number }

function footColumns(mask: Uint8Array, w: number, box: Box, belly: Int16Array): Column[] {
  const runs = footRuns(mask, w, box);
  return runs.map((run) => {
    let pawX = (run.x0 + run.x1) / 2;
    let pawY = box.y1;
    let n = 0;
    for (let y = box.y1; y >= box.y0; y--) {
      let c = 0;
      let lx = 0;
      for (let x = run.x0; x <= run.x1; x++) {
        if (!mask[y * w + x]) continue;
        c++;
        lx += x;
      }
      if (!c) continue;
      if (n === 0) {
        pawY = y;
        pawX = lx / c;
      }
      n += c;
      if (y < belly[Math.round(pawX)] - 4) break;
    }
    return { x0: run.x0, x1: run.x1, pawX, pawY };
  });
}

interface Grown {
  slot: number;
  pixels: number[];
  hip: Vec;
  knee: Vec;
  paw: Vec;
}

function growLimb(mask: Uint8Array, image: Image, column: Column, belly: Int16Array, slot: number, maxW: number): Grown {
  const w = image.width;
  const h = image.height;
  const paw = { x: column.pawX, y: column.pawY };
  const bx = Math.max(0, Math.min(w - 1, Math.round(column.pawX)));
  const bellyY = belly[bx];
  const footW = Math.max(6, column.x1 - column.x0 + 1);
  const hipY = Math.max(0, bellyY - Math.max(12, (column.pawY - bellyY) * 0.32));
  const pixels: number[] = [];
  const seen = new Uint8Array(w * h);
  const stack: number[] = [];
  const ySeed = Math.max(0, Math.min(h - 1, Math.round(paw.y)));
  for (let y = ySeed; y >= Math.max(0, ySeed - 6); y--) {
    for (let x = column.x0; x <= column.x1; x++) {
      if (x >= 0 && x < w && mask[y * w + x]) stack.push(y * w + x);
    }
  }
  while (stack.length) {
    const i = stack.pop() as number;
    if (i < 0 || i >= seen.length || seen[i] || !mask[i]) continue;
    const x = i % w;
    const y = (i - x) / w;
    if (y < hipY) continue;
    // Above the belly, keep only a thigh cap. A wider flood takes the torso with it.
    if (y < bellyY) {
      if (Math.abs(x - column.pawX) > footW * 1.15) continue;
      const run = rowRuns(mask, w, y, 0, w).find((item) => x >= item.x0 && x <= item.x1);
      if (run && run.x1 - run.x0 + 1 > maxW * 0.42) continue;
    }
    seen[i] = 1;
    pixels.push(i);
    stack.push(i - 1, i + 1, i - w, i + w);
  }
  let top = h;
  for (const i of pixels) top = Math.min(top, (i - (i % w)) / w);
  let hipX = paw.x;
  let hipN = 0;
  let hipSum = 0;
  for (const i of pixels) {
    const x = i % w;
    const y = (i - x) / w;
    if (y > top + 8) continue;
    hipN++;
    hipSum += x;
  }
  if (hipN) hipX = hipSum / hipN;
  const hip = { x: hipX, y: top };
  const knee = bendJoint(hip, paw, slot % 2 === 0 ? 1 : -1);
  return { slot, pixels, hip, knee, paw };
}

function bendJoint(hip: Vec, paw: Vec, sign: number): Vec {
  const dx = paw.x - hip.x;
  const dy = paw.y - hip.y;
  const len = Math.hypot(dx, dy) || 1;
  const px = -dy / len;
  const py = dx / len;
  const mag = Math.min(len * 0.16, 28) * sign;
  return { x: (hip.x + paw.x) / 2 + px * mag, y: (hip.y + paw.y) / 2 + py * mag };
}

function traceAppendage(
  mask: Uint8Array,
  w: number,
  h: number,
  box: Box,
  classification: Classification,
  which: "head" | "tail",
  labels: Uint8Array,
  belly: Int16Array,
): number[] {
  const bw = box.x1 - box.x0 + 1;
  const mid = (box.x0 + box.x1) / 2;
  const pixels: number[] = [];
  if (classification.view === "front" && which === "tail") return pixels;
  if (classification.view === "front" && which === "head") {
    const yLimit = box.y0 + (box.y1 - box.y0) * 0.36;
    for (let y = box.y0; y <= yLimit; y++) {
      for (let x = box.x0; x <= box.x1; x++) {
        const i = y * w + x;
        if (x < 0 || x >= w || !mask[i] || labels[i] !== 0) continue;
        pixels.push(i);
      }
    }
    return pixels;
  }
  const wantHead = which === "head";
  const headOnRight = classification.facing === "right";
  const reach = bw * (wantHead ? 0.28 : 0.34);
  const x0 = wantHead
    ? (headOnRight ? box.x1 - reach : box.x0)
    : (headOnRight ? box.x0 : box.x1 - reach);
  const x1 = wantHead
    ? (headOnRight ? box.x1 : box.x0 + reach)
    : (headOnRight ? box.x0 + reach : box.x1);
  const y1 = box.y0 + (box.y1 - box.y0) * (wantHead ? 0.55 : 0.72);
  for (let y = box.y0; y <= y1; y++) {
    for (let x = Math.round(x0); x <= Math.round(x1); x++) {
      const i = y * w + x;
      if (x < 0 || x >= w || !mask[i] || labels[i] !== 0) continue;
      // Keep the cut on the appendage: skip pixels that sit in the wide torso.
      if (Math.abs(x - mid) < bw * 0.12 && y > box.y0 + (box.y1 - box.y0) * 0.3) continue;
      // A wide run is torso. An appendage is the part that sticks past it,
      // or that sits above the back.
      const run = rowRuns(mask, w, y, box.x0, box.x1 + 1).find((item) => x >= item.x0 && x <= item.x1);
      const runW = run ? run.x1 - run.x0 + 1 : bw;
      const aboveBack = y < belly[Math.max(0, Math.min(w - 1, x))] - (box.y1 - box.y0) * 0.42;
      if (!aboveBack && runW > bw * (wantHead ? 0.34 : 0.28)) continue;
      pixels.push(i);
    }
  }
  return pixels;
}

function assignLimbs(
  source: Image,
  limbs: Grown[],
  classification: Classification,
  rig: QuadrupedRig,
  legs: Record<LegId, LegLayers>,
  notes: string[],
): void {
  const ordered = [...limbs].sort((a, b) => a.paw.x - b.paw.x);
  const facingRight = classification.facing !== "left";
  if (classification.kind === "quadruped") {
    const pairs = ordered.length >= 4 ? ordered.slice(0, 4) : ordered.slice(0, 2);
    const ids: LegId[] = pairs.length >= 4
      ? (facingRight ? ["br", "bl", "fr", "fl"] : ["fl", "fr", "bl", "br"])
      : (facingRight ? ["bl", "fl"] : ["fl", "bl"]);
    pairs.forEach((limb, i) => {
      const id = ids[i];
      putLimb(source, legs, rig, id, limb, 1);
    });
    if (pairs.length < 4) {
      // A darkened copy of the same column reads as a second copy of the same
      // leg. Far limbs need their own drawing, which this pass does not invent.
      notes.push("only two columns visible; far limbs are not invented");
    }
  } else {
    const ids: LegId[] = facingRight ? ["bl", "br"] : ["br", "bl"];
    const lowest = [...ordered].sort((a, b) => b.paw.y - a.paw.y).slice(0, 2).sort((a, b) => a.paw.x - b.paw.x);
    lowest.forEach((limb, i) => putLimb(source, legs, rig, ids[i], limb, 1));
    notes.push("biped: the two lowest columns alternate, no far-limb copies");
  }
  // Torso anchors from the sockets that exist.
  const hips = QUAD_IDS.map((id) => rig.joints[LEGS[id].hip]).filter((p) => p.y > 0);
  if (hips.length) {
    const sx = hips.reduce((s, p) => s + p.x, 0) / hips.length;
    const sy = hips.reduce((s, p) => s + p.y, 0) / hips.length;
    rig.joints.pelvis = { x: sx, y: sy - 8 };
    rig.joints.chest = { x: sx + (facingRight ? 24 : -24), y: sy - 12 };
  }
}

function putLimb(source: Image, legs: Record<LegId, LegLayers>, rig: QuadrupedRig, id: LegId, limb: Grown, shade: number): void {
  const bones = LEGS[id];
  rig.joints[bones.hip] = limb.hip;
  rig.joints[bones.knee] = limb.knee;
  rig.joints[bones.paw] = limb.paw;
  const upper = empty(source.width, source.height);
  const lower = empty(source.width, source.height);
  for (const i of limb.pixels) {
    const x = i % source.width;
    const y = (i - x) / source.width;
    const p = { x: x + 0.5, y: y + 0.5 };
    const upperD = distSeg(p.x, p.y, limb.hip.x, limb.hip.y, limb.knee.x, limb.knee.y);
    const lowerD = distSeg(p.x, p.y, limb.knee.x, limb.knee.y, limb.paw.x, limb.paw.y);
    const atKnee = Math.hypot(p.x - limb.knee.x, p.y - limb.knee.y) < 18;
    const si = i * 4;
    const write = (dest: Image) => {
      const di = si;
      dest.data[di] = Math.round(source.data[si] * shade);
      dest.data[di + 1] = Math.round(source.data[si + 1] * shade);
      dest.data[di + 2] = Math.round(source.data[si + 2] * shade);
      dest.data[di + 3] = source.data[si + 3];
    };
    if (atKnee || upperD <= lowerD) write(upper);
    if (atKnee || lowerD < upperD) write(lower);
  }
  legs[id] = { upper, lower };
}

function pixelsToImage(source: Image, pixels: number[]): Image {
  const image = empty(source.width, source.height);
  for (const i of pixels) {
    const si = i * 4;
    image.data[si] = source.data[si];
    image.data[si + 1] = source.data[si + 1];
    image.data[si + 2] = source.data[si + 2];
    image.data[si + 3] = source.data[si + 3];
  }
  return image;
}

function cutBody(source: Image, labels: Uint8Array): Image {
  const body = empty(source.width, source.height);
  for (let i = 0; i < labels.length; i++) {
    const si = i * 4;
    if (source.data[si + 3] < 16) continue;
    if (labels[i] !== 0) continue;
    body.data[si] = source.data[si];
    body.data[si + 1] = source.data[si + 1];
    body.data[si + 2] = source.data[si + 2];
    body.data[si + 3] = source.data[si + 3];
  }
  return body;
}

/** Fill only the sockets inside the body, from the nearest remaining fur. */
function inpaintSockets(body: Image, labels: Uint8Array, belly: Int16Array): number {
  const w = body.width;
  const h = body.height;
  const target = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!labels[i] || labels[i] === 1 || labels[i] === 6) continue;
      if (y <= belly[x] + 10) target[i] = 1;
    }
  }
  const seen = new Uint8Array(w * h);
  const qx = new Int16Array(w * h);
  const qy = new Int16Array(w * h);
  let qs = 0;
  let qe = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (body.data[i * 4 + 3] === 0) continue;
      seen[i] = 1;
      qx[qe] = x;
      qy[qe] = y;
      qe++;
    }
  }
  let filled = 0;
  const max = 36;
  const depth = new Uint8Array(w * h);
  while (qs < qe) {
    const x = qx[qs];
    const y = qy[qs];
    const i = y * w + x;
    qs++;
    if (depth[i] >= max) continue;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const xx = x + dx;
      const yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      const j = yy * w + xx;
      if (seen[j] || !target[j]) continue;
      seen[j] = 1;
      depth[j] = depth[i] + 1;
      const di = j * 4;
      const si = i * 4;
      body.data[di] = body.data[si];
      body.data[di + 1] = body.data[si + 1];
      body.data[di + 2] = body.data[si + 2];
      body.data[di + 3] = 255;
      qx[qe] = xx;
      qy[qe] = yy;
      qe++;
      filled++;
    }
  }
  return filled;
}

/**
 * Cut the tail at the narrow neck between the plume and the torso, so the
 * cut crosses fur at its thinnest point instead of slicing the plume in half.
 * No neck means the tail stays on the body.
 */
function tailFlood(mask: Uint8Array, w: number, box: Box, classification: Classification, labels: Uint8Array): number[] {
  if (classification.view === "front") return [];
  const height = box.y1 - box.y0 + 1;
  const y1 = box.y0 + Math.round(height * 0.8);
  const columns: number[] = [];
  for (let x = box.x0; x <= box.x1; x++) {
    let n = 0;
    for (let y = box.y0; y <= y1; y++) if (mask[y * w + x]) n++;
    columns.push(n);
  }
  const fromTail = classification.facing === "right" ? columns : [...columns].reverse();
  const span = Math.min(fromTail.length - 1, Math.round(fromTail.length * 0.55));
  let peak = 0;
  let peakAt = 0;
  for (let i = 0; i <= span; i++) {
    if (fromTail[i] > peak) {
      peak = fromTail[i];
      peakAt = i;
    }
  }
  if (peak < 8) return [];
  let valley = peak;
  let valleyAt = peakAt;
  for (let i = peakAt; i <= Math.min(fromTail.length - 1, peakAt + Math.round(fromTail.length * 0.28)); i++) {
    if (fromTail[i] < valley) {
      valley = fromTail[i];
      valleyAt = i;
    }
    if (i > peakAt + 4 && fromTail[i] > valley * 1.7 && fromTail[i] > peak * 0.8) break;
  }
  if (valleyAt <= peakAt + 2 || valley > peak * 0.72) return [];
  const neck = classification.facing === "right" ? box.x0 + valleyAt : box.x1 - valleyAt;
  const pixels: number[] = [];
  let opaque = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i]) opaque++;
  for (let y = box.y0; y <= box.y1; y++) {
    for (let x = box.x0; x <= box.x1; x++) {
      const i = y * w + x;
      if (!mask[i] || labels[i] !== 0) continue;
      const onTail = classification.facing === "right" ? x <= neck : x >= neck;
      if (onTail) pixels.push(i);
    }
  }
  // A cut that takes the torso is not a tail. Leave it on the body.
  if (pixels.length > opaque * 0.2) return [];
  return pixels;
}

function splitTail(source: Image, pixels: number[], box: Box, facing: Facing): Image[] {
  const images = [empty(source.width, source.height), empty(source.width, source.height), empty(source.width, source.height)];
  if (!pixels.length) return images;
  let minX = box.x1;
  let maxX = box.x0;
  for (const i of pixels) {
    const x = i % source.width;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
  }
  const span = Math.max(1, maxX - minX);
  for (const i of pixels) {
    const x = i % source.width;
    const along = facing === "right" ? (maxX - x) / span : (x - minX) / span;
    const parts = along < 0.40 ? [0] : along < 0.72 ? [1] : [2];
    if (along >= 0.28 && along <= 0.48) parts.push(along < 0.40 ? 1 : 0);
    if (along >= 0.60 && along <= 0.80) parts.push(along < 0.72 ? 2 : 1);
    const si = i * 4;
    for (const part of parts) {
      images[part].data[si] = source.data[si];
      images[part].data[si + 1] = source.data[si + 1];
      images[part].data[si + 2] = source.data[si + 2];
      images[part].data[si + 3] = source.data[si + 3];
    }
  }
  return images;
}

function tailAxis(pixels: number[], w: number, facing: Facing, pelvis: Vec): { base: Vec; mid: Vec; tip: Vec } {
  if (!pixels.length) return { base: pelvis, mid: pelvis, tip: pelvis };
  const c = centroid(pixels, w)!;
  let tip = c;
  let best = facing === "right" ? Infinity : -Infinity;
  for (const i of pixels) {
    const x = i % w;
    const y = (i - x) / w;
    if (facing === "right" ? x < best : x > best) {
      best = x;
      tip = { x, y };
    }
  }
  return {
    base: { x: pelvis.x * 0.6 + c.x * 0.4, y: pelvis.y * 0.5 + c.y * 0.5 },
    mid: c,
    tip,
  };
}

function centroid(pixels: number[], w: number): Vec | null {
  if (!pixels.length) return null;
  let sx = 0;
  let sy = 0;
  for (const i of pixels) {
    sx += i % w;
    sy += (i - (i % w)) / w;
  }
  return { x: sx / pixels.length, y: sy / pixels.length };
}

function blankRig(width: number, height: number, facing: Facing, groundY: number): QuadrupedRig {
  const joints = {} as QuadrupedRig["joints"];
  for (const name of JOINT_NAMES) joints[name] = { x: width / 2, y: height / 2 };
  return { width, height, facing, groundY, joints };
}

function emptyLegs(w: number, h: number): Record<LegId, LegLayers> {
  const blank = () => ({ upper: empty(w, h), lower: empty(w, h) });
  return { bl: blank(), br: blank(), fl: blank(), fr: blank() };
}

/** Pixel sprites under 128px get an integer nearest-neighbour scale so the columns stay crisp. */
function upscaleSmall(source: Image): Image {
  const longest = Math.max(source.width, source.height);
  if (longest >= 128) return source;
  const factor = Math.max(2, Math.round(180 / longest));
  const w = source.width * factor;
  const h = source.height * factor;
  const out = empty(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const si = ((y / factor | 0) * source.width + (x / factor | 0)) * 4;
      const di = (y * w + x) * 4;
      out.data[di] = source.data[si];
      out.data[di + 1] = source.data[si + 1];
      out.data[di + 2] = source.data[si + 2];
      out.data[di + 3] = source.data[si + 3];
    }
  }
  return out;
}

/** Turn a flat near-white or solid corner colour into transparency. */
export function keyFlatBackground(source: Image): Image {
  const { width: w, height: h, data } = source;
  const corners = [0, (w - 1) * 4, ((h - 1) * w) * 4, ((h - 1) * w + w - 1) * 4];
  const opaque = corners.filter((i) => data[i + 3] > 200);
  if (opaque.length < 3) return source;
  const br = opaque.reduce((s, i) => s + data[i], 0) / opaque.length;
  const bg = opaque.reduce((s, i) => s + data[i + 1], 0) / opaque.length;
  const bb = opaque.reduce((s, i) => s + data[i + 2], 0) / opaque.length;
  const out = empty(w, h);
  for (let i = 0; i < data.length; i += 4) {
    const dr = data[i] - br;
    const dg = data[i + 1] - bg;
    const db = data[i + 2] - bb;
    if (data[i + 3] > 20 && dr * dr + dg * dg + db * db < 36 * 36) continue;
    out.data[i] = data[i];
    out.data[i + 1] = data[i + 1];
    out.data[i + 2] = data[i + 2];
    out.data[i + 3] = data[i + 3];
  }
  return out;
}

function bounds(mask: Uint8Array, w: number, h: number): Box | null {
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x > x1) x1 = x;
      if (y > y1) y1 = y;
    }
  }
  return x1 < 0 ? null : { x0, y0, x1, y1 };
}

function rowRuns(mask: Uint8Array, w: number, y: number, x0: number, x1: number): Run[] {
  const runs: Run[] = [];
  let start = -1;
  for (let x = x0; x <= x1; x++) {
    const on = x < x1 && mask[y * w + x] === 1;
    if (on && start < 0) start = x;
    else if (!on && start >= 0) {
      if (x - start >= 2) runs.push({ x0: start, x1: x - 1 });
      start = -1;
    }
  }
  const merged: Run[] = [];
  for (const run of runs) {
    const prev = merged[merged.length - 1];
    if (prev && run.x0 - prev.x1 <= 4) prev.x1 = run.x1;
    else merged.push({ ...run });
  }
  return merged;
}

function distSeg(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const abx = bx - ax;
  const aby = by - ay;
  const len2 = abx * abx + aby * aby;
  let t = len2 > 0 ? ((px - ax) * abx + (py - ay) * aby) / len2 : 0;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  return Math.hypot(px - (ax + abx * t), py - (ay + aby * t));
}
