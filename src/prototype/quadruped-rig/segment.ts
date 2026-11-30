// Cut the traced legs and tail into layers. The torso keeps everything else,
// with a few pixels of the cut filled from nearby torso colour so the socket
// isn't a hole when a leg swings away.

import { cloneImage, distToSegment, empty, opaqueBounds, opaqueCount, removeStrayPixels, solidMask } from "./raster";
import { LABEL_HEAD, LABEL_TAIL } from "./silhouette";
import { LEGS, LEG_IDS, type Image, type LegId, type QuadrupedRig } from "./types";

const BODY = 0;

export interface LegLayers {
  upper: Image;
  lower: Image;
}

export interface Segmented {
  body: Image;
  head: Image;
  tail: [Image, Image];
  legs: Record<LegId, LegLayers>;
  /** Torso pixels filled along the cut. */
  filled: number;
  labels: Uint8Array;
}

export function segmentSprite(image: Image, rig: QuadrupedRig, traced?: Uint8Array, crotchY?: number): Segmented {
  const { width: w, height: h } = image;
  const labels = traced ? new Uint8Array(traced) : labelFromRig(image, rig);
  assignFringe(image, labels);

  const body = empty(w, h);
  const head = empty(w, h);
  const tailInner = empty(w, h);
  const tailOuter = empty(w, h);
  const legs: Record<LegId, LegLayers> = {
    bl: { upper: empty(w, h), lower: empty(w, h) },
    br: { upper: empty(w, h), lower: empty(w, h) },
    fl: { upper: empty(w, h), lower: empty(w, h) },
    fr: { upper: empty(w, h), lower: empty(w, h) },
  };

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const si = (y * w + x) * 4;
      if (image.data[si + 3] === 0) continue;
      const label = labels[y * w + x];
      if (label === BODY || label === 0) {
        copyPixel(image, si, body);
        continue;
      }
      if (label === LABEL_HEAD) {
        copyPixel(image, si, head);
        continue;
      }
      if (label === LABEL_TAIL) {
        const p = { x: x + 0.5, y: y + 0.5 };
        const inner = distToSegment(p, rig.joints.tailBase, rig.joints.tailMid);
        const outer = distToSegment(p, rig.joints.tailMid, rig.joints.tailTip);
        copyPixel(image, si, inner <= outer ? tailInner : tailOuter);
        continue;
      }
      const id = LEG_IDS[label - 2];
      if (!id) {
        copyPixel(image, si, body);
        continue;
      }
      const p = { x: x + 0.5, y: y + 0.5 };
      const owners = legOwners(id);
      let bestD = boneDistance(p, rig, owners[0]);
      for (const other of owners.slice(1)) {
        const d = boneDistance(p, rig, other);
        if (d < bestD) {
          bestD = d;
          best = other;
        }
      }
      for (const owner of owners) {
        const d = boneDistance(p, rig, owner);
        if (d > bestD + 14) continue;
        paintLegPixel(image, si, legs[owner], rig, owner, p, owner !== id && ownerIsFar(owner));
      }
    }
  }

  // The standing drawing only has two visible columns. The far leg is a
  // darker, narrower core along the same bones — a separate bitmap, drawn
  // behind the body, not a second copy of the fluffy near leg.
  for (const [far, near] of [["br", "bl"], ["fr", "fl"]] as const) {
    if (opaqueCount(legs[far].upper) + opaqueCount(legs[far].lower) >= 40) continue;
    const bones = LEGS[near];
    legs[far] = {
      upper: shadeCore(legs[near].upper, rig.joints[bones.hip], rig.joints[bones.knee]),
      lower: shadeCore(legs[near].lower, rig.joints[bones.knee], rig.joints[bones.paw]),
    };
  }
  removeStrayPixels(body);
  removeStrayPixels(head);
  removeStrayPixels(tailInner);
  removeStrayPixels(tailOuter);
  for (const id of LEG_IDS) {
    removeStrayPixels(legs[id].upper);
    removeStrayPixels(legs[id].lower);
  }
  const cutY = crotchY ?? averageKnee(rig);
  const filled = fillCut(body, labels, cutY, rig);
  return { body, head, tail: [tailInner, tailOuter], legs, filled, labels };
}

/** Dark inner limb. Keeps the sole so the paw still reaches the ground. */
function shadeCore(src: Image, a: { x: number; y: number }, b: { x: number; y: number }): Image {
  const out = empty(src.width, src.height);
  const bounds = opaqueBounds(src, 16);
  if (!bounds) return out;
  let widthSum = 0;
  let rows = 0;
  for (let y = bounds.y0; y <= bounds.y1; y++) {
    let x0 = -1;
    let x1 = -1;
    for (let x = bounds.x0; x <= bounds.x1; x++) {
      if (src.data[(y * src.width + x) * 4 + 3] <= 16) continue;
      if (x0 < 0) x0 = x;
      x1 = x;
    }
    if (x0 >= 0) {
      widthSum += x1 - x0 + 1;
      rows++;
    }
  }
  const radius = Math.max(14, Math.min(28, (rows ? widthSum / rows : 28) * 0.42));
  const sole = bounds.y1 - 8;
  for (let y = bounds.y0; y <= bounds.y1; y++) {
    for (let x = bounds.x0; x <= bounds.x1; x++) {
      const si = (y * src.width + x) * 4;
      if (src.data[si + 3] <= 16) continue;
      const d = distToSegment({ x: x + 0.5, y: y + 0.5 }, a, b);
      const limit = y >= sole ? radius + 6 : radius;
      if (d > limit) continue;
      const shade = y >= sole ? 0.72 : 0.5;
      out.data[si] = Math.round(src.data[si] * shade);
      out.data[si + 1] = Math.round(src.data[si + 1] * shade);
      out.data[si + 2] = Math.round(src.data[si + 2] * shade);
      out.data[si + 3] = src.data[si + 3];
    }
  }
  return out;
}

function legOwners(id: LegId): LegId[] {
  if (id === "bl" || id === "br") return ["bl", "br"];
  return ["fl", "fr"];
}

function ownerIsFar(id: LegId): boolean {
  return id === "br" || id === "fr";
}

function boneDistance(p: { x: number; y: number }, rig: QuadrupedRig, id: LegId): number {
  const bones = LEGS[id];
  return Math.min(
    distToSegment(p, rig.joints[bones.hip], rig.joints[bones.knee]),
    distToSegment(p, rig.joints[bones.knee], rig.joints[bones.paw]),
  );
}

function paintLegPixel(
  image: Image,
  si: number,
  layers: LegLayers,
  rig: QuadrupedRig,
  id: LegId,
  p: { x: number; y: number },
  darken: boolean,
): void {
  const bones = LEGS[id];
  const knee = rig.joints[bones.knee];
  const upperD = distToSegment(p, rig.joints[bones.hip], knee);
  const lowerD = distToSegment(p, knee, rig.joints[bones.paw]);
  const nearKnee = Math.hypot(p.x - knee.x, p.y - knee.y) < 36;
  const shade = darken ? 0.52 : 1;
  const write = (dest: Image) => {
    dest.data[si] = Math.round(image.data[si] * shade);
    dest.data[si + 1] = Math.round(image.data[si + 1] * shade);
    dest.data[si + 2] = Math.round(image.data[si + 2] * shade);
    dest.data[si + 3] = image.data[si + 3];
  };
  if (nearKnee || upperD <= lowerD) write(layers.upper);
  if (nearKnee || lowerD < upperD) write(layers.lower);
}

function averageKnee(rig: QuadrupedRig): number {
  let sum = 0;
  for (const id of LEG_IDS) sum += rig.joints[LEGS[id].knee].y;
  return sum / LEG_IDS.length;
}

function labelFromRig(image: Image, rig: QuadrupedRig): Uint8Array {
  const { width: w, height: h } = image;
  const mask = solidMask(image, 12);
  const labels = new Uint8Array(w * h);
  const radii = pawRadii(image, rig);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      const p = { x: x + 0.5, y: y + 0.5 };
      const spine = distToSegment(p, rig.joints.pelvis, rig.joints.chest);
      let best = 0;
      let bestD = Number.POSITIVE_INFINITY;
      const tailD = Math.min(
        distToSegment(p, rig.joints.tailBase, rig.joints.tailMid),
        distToSegment(p, rig.joints.tailMid, rig.joints.tailTip),
      );
      if (tailD < 18 && tailD + 6 < spine) {
        best = LABEL_TAIL;
        bestD = tailD;
      }
      for (const id of LEG_IDS) {
        const bones = LEGS[id];
        const hip = rig.joints[bones.hip];
        if (p.y < hip.y - 6) continue;
        const d = Math.min(
          distToSegment(p, hip, rig.joints[bones.knee]),
          distToSegment(p, rig.joints[bones.knee], rig.joints[bones.paw]),
        );
        if (d > radii[id] || spine + 6 < d || d >= bestD) continue;
        bestD = d;
        best = 2 + LEG_IDS.indexOf(id);
      }
      labels[y * w + x] = best;
    }
  }
  return labels;
}

function pawRadii(image: Image, rig: QuadrupedRig): Record<LegId, number> {
  const mask = solidMask(image, 12);
  const radii = {} as Record<LegId, number>;
  for (const id of LEG_IDS) {
    const paw = rig.joints[LEGS[id].paw];
    const y = Math.max(0, Math.min(image.height - 1, Math.round(paw.y)));
    let run = 0;
    let best = 0;
    const x0 = Math.max(0, Math.floor(paw.x) - 30);
    const x1 = Math.min(image.width - 1, Math.ceil(paw.x) + 30);
    for (let x = x0; x <= x1; x++) {
      if (mask[y * image.width + x]) run++;
      else {
        if (run > best) best = run;
        run = 0;
      }
    }
    if (run > best) best = run;
    radii[id] = Math.max(8, Math.min(22, (best || 12) * 0.7));
  }
  return radii;
}

function assignFringe(image: Image, labels: Uint8Array): void {
  const { width: w, height: h, data } = image;
  const next = new Uint8Array(labels);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (labels[i] || data[i * 4 + 3] === 0) continue;
      let best = 0;
      let bestD = 9;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const xx = x + dx;
          const yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const label = labels[yy * w + xx];
          if (!label) continue;
          const d = dx * dx + dy * dy;
          if (d < bestD) {
            bestD = d;
            best = label;
          }
        }
      }
      if (best) next[i] = best;
    }
  }
  labels.set(next);
}

/**
 * Fill every cut pixel above the crotch (the thigh that used to be torso)
 * from the nearest remaining torso pixel. The free leg below the crotch
 * stays empty so it doesn't leave a ghost limb.
 */
function fillCut(body: Image, labels: Uint8Array, crotchY: number, rig: QuadrupedRig): number {
  const w = body.width;
  const h = body.height;
  const target = new Uint8Array(w * h);
  const base = rig.joints.tailBase;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const label = labels[y * w + x];
      if (label >= 2 && label !== LABEL_HEAD && y < crotchY + 4) target[y * w + x] = 1;
      else if (label === LABEL_TAIL && Math.hypot(x - base.x, y - base.y) < 14) target[y * w + x] = 1;
      else if (label === LABEL_HEAD && Math.hypot(x - rig.joints.neck.x, y - rig.joints.neck.y) < 18) target[y * w + x] = 1;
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
  while (qs < qe) {
    const x = qx[qs];
    const y = qy[qs];
    const i = y * w + x;
    qs++;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const xx = x + dx;
      const yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      const j = yy * w + xx;
      if (seen[j] || !target[j]) continue;
      seen[j] = 1;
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

function copyPixel(src: Image, si: number, dst: Image): void {
  dst.data[si] = src.data[si];
  dst.data[si + 1] = src.data[si + 1];
  dst.data[si + 2] = src.data[si + 2];
  dst.data[si + 3] = src.data[si + 3];
}

const LABEL_COLORS: Record<number, [number, number, number]> = {
  [LABEL_TAIL]: [40, 200, 80],
  [LABEL_HEAD]: [220, 80, 160],
  2: [80, 140, 255],
  3: [40, 80, 180],
  4: [255, 170, 40],
  5: [200, 80, 40],
};

export function colorLabels(image: Image, labels: Uint8Array): Image {
  const preview = cloneImage(image);
  for (let i = 0; i < labels.length; i++) {
    const color = LABEL_COLORS[labels[i]];
    if (!color) {
      if (labels[i] === 0 && preview.data[i * 4 + 3] > 12) {
        preview.data[i * 4] = 90;
        preview.data[i * 4 + 1] = 90;
        preview.data[i * 4 + 2] = 90;
        preview.data[i * 4 + 3] = 255;
      }
      continue;
    }
    preview.data[i * 4] = color[0];
    preview.data[i * 4 + 1] = color[1];
    preview.data[i * 4 + 2] = color[2];
    preview.data[i * 4 + 3] = 255;
  }
  return preview;
}
