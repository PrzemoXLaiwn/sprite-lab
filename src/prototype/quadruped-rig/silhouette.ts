// =============================================================================
// Silhouette → joints
// =============================================================================
// Legs are the columns under the belly, traced up from each paw until they
// merge into the torso. The tail is the rear mass above the back, flood-filled
// so the whole plume moves together instead of a thin slice of it.

import { solidMask } from "./raster";
import { anatomicalBend } from "./gait";
import {
  JOINT_NAMES,
  LEGS,
  LEG_IDS,
  type Facing,
  type Image,
  type JointName,
  type LegId,
  type QuadrupedRig,
  type Vec,
} from "./types";

export const LABEL_TAIL = 1;
export const LABEL_HEAD = 6;

interface BBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface Run {
  x0: number;
  x1: number;
}

export interface Silhouette {
  rig: QuadrupedRig;
  /** 0 = torso (or empty), 1 = tail, 2+ = LEG_IDS index. */
  labels: Uint8Array;
  /**
   * Visible legs separate from the belly here. Pixels cut above this line
   * were torso and get filled back in.
   */
  crotchY: number;
}

export function readSilhouette(image: Image): Silhouette {
  const { width: w, height: h } = image;
  const mask = solidMask(image, 12);
  const box = boundsOf(mask, w, h);
  if (!box) throw new Error("Sprite is empty");
  const facing = detectFacing(mask, w, box);
  const labels = new Uint8Array(w * h);
  const traced = traceLegs(mask, labels, w, h, box, facing);
  traceTail(mask, labels, w, h, box, facing);
  traceHead(mask, labels, w, h, box, facing);
  dropSpecks(labels, w, h, LABEL_TAIL, 40);
  dropSpecks(labels, w, h, LABEL_HEAD, 40);
  for (const id of LEG_IDS) dropSpecks(labels, w, h, 2 + LEG_IDS.indexOf(id), 24);

  const joints = blankJoints();
  let groundY = box.y0;
  for (const leg of traced.legs) {
    const bones = LEGS[leg.id];
    joints[bones.hip] = leg.hip;
    joints[bones.knee] = bendKnee(leg.hip, leg.knee, leg.paw, anatomicalBend(bones.kind, facing));
    joints[bones.paw] = leg.paw;
    if (leg.paw.y > groundY) groundY = leg.paw.y;
  }

  const hind = traced.legs.filter((leg) => LEGS[leg.id].kind === "hind");
  const front = traced.legs.filter((leg) => LEGS[leg.id].kind === "front");
  const contentH = box.y1 - box.y0;
  joints.pelvis = {
    x: average(hind.map((leg) => leg.hip.x)),
    y: average(hind.map((leg) => leg.hip.y)) - contentH * 0.06,
  };
  joints.chest = {
    x: average(front.map((leg) => leg.hip.x)),
    y: average(front.map((leg) => leg.hip.y)) - contentH * 0.05,
  };
  const headSide = facing === "right" ? "right" : "left";
  const head = upperCentroid(mask, w, box, headSide);
  joints.head = head;
  joints.neck = {
    x: joints.chest.x * 0.4 + head.x * 0.6,
    y: joints.chest.y * 0.35 + head.y * 0.65,
  };
  const tail = tailJoints(labels, w, h, facing, joints.pelvis);
  joints.tailBase = tail.base;
  joints.tailMid = tail.mid;
  joints.tailTip = tail.tip;

  return {
    rig: { width: w, height: h, facing, groundY, joints },
    labels,
    crotchY: traced.crotchY,
  };
}

interface TracedLeg {
  id: LegId;
  hip: Vec;
  knee: Vec;
  paw: Vec;
}

function traceLegs(mask: Uint8Array, labels: Uint8Array, w: number, h: number, box: BBox, facing: Facing): { legs: TracedLeg[]; crotchY: number } {
  const runs = footRuns(mask, w, box);
  // A standing side view usually shows two fused columns (hind pair, front pair).
  // Each column is one mesh shared by the near and far leg so the whole limb
  // can step. Four already-separated columns keep their own meshes.
  const fused = runs.length < 4;
  const ids: LegId[] = fused
    ? (facing === "right" ? ["bl", "fl"] : ["fl", "bl"])
    : (facing === "right" ? ["br", "bl", "fr", "fl"] : ["fl", "fr", "bl", "br"]);
  const yMin = Math.floor(box.y0 + (box.y1 - box.y0) * 0.35);
  const legs: TracedLeg[] = [];
  const tops: number[] = [];

  runs.forEach((seed, index) => {
    const id = ids[Math.min(index, ids.length - 1)];
    const column = followColumn(mask, labels, w, box, seed, yMin, id);
    if (!column) return;
    const hip = {
      x: column.cx,
      // The socket sits up in the haunch, not at the crotch, so the thigh rotates too.
      y: column.topY - column.height * 0.55,
    };
    const paw = { x: column.pawX, y: column.pawY };
    const knee = {
      x: hip.x + (paw.x - hip.x) * 0.52,
      y: hip.y + (paw.y - hip.y) * 0.52,
    };
    paintThigh(mask, labels, w, h, hip, { x: column.cx, y: column.topY }, id, column.footWidth);
    tops.push(column.topY);
    if (fused) {
      // Two bones through the one drawn column, so each half of the fur
      // belongs to a different leg instead of both legs using the whole limb.
      const far: LegId = id === "bl" ? "br" : id === "fl" ? "fr" : id === "br" ? "bl" : "fl";
      const sign = facing === "right" ? 1 : -1;
      const shift = Math.max(16, column.footWidth * 0.32);
      const place = (which: "near" | "far") => {
        const s = which === "near" ? sign : -sign;
        return {
          hip: { x: hip.x + s * shift * 0.45, y: hip.y },
          knee: { x: knee.x + s * shift * 0.45, y: knee.y },
          paw: { x: paw.x + s * shift * 0.35, y: paw.y },
        };
      };
      const nearPose = place("near");
      const farPose = place("far");
      legs.push({ id, ...nearPose });
      legs.push({ id: far, ...farPose });
    } else {
      legs.push({ id, hip, knee, paw });
    }
  });

  for (const id of LEG_IDS) {
    if (legs.some((leg) => leg.id === id)) continue;
    const x = box.x0 + ((box.x1 - box.x0) * (LEG_IDS.indexOf(id) + 0.5)) / 4;
    legs.push({
      id,
      hip: { x, y: box.y0 + (box.y1 - box.y0) * 0.55 },
      knee: { x, y: box.y0 + (box.y1 - box.y0) * 0.75 },
      paw: { x, y: box.y1 },
    });
  }
  const crotchY = tops.length ? Math.round(tops.reduce((s, y) => s + y, 0) / tops.length) : Math.round(box.y0 + (box.y1 - box.y0) * 0.72);
  return { legs, crotchY };
}

interface Column {
  topY: number;
  height: number;
  cx: number;
  pawX: number;
  pawY: number;
  footWidth: number;
}

function followColumn(mask: Uint8Array, labels: Uint8Array, w: number, box: BBox, seed: Run, yMin: number, id: LegId): Column | null {
  let x0 = seed.x0;
  let x1 = seed.x1;
  const footWidth = Math.max(10, seed.x1 - seed.x0 + 1);
  const maxWidth = Math.max(footWidth * 2.4, 110);
  const rows: Array<{ y: number; x0: number; x1: number }> = [];
  const code = 2 + LEG_IDS.indexOf(id);
  for (let y = box.y1; y >= yMin; y--) {
    const overlapping = rowRuns(mask, w, y, box.x0, box.x1 + 1)
      .filter((run) => run.x1 >= x0 - 8 && run.x0 <= x1 + 8);
    if (!overlapping.length) {
      if (rows.length > 6) break;
      continue;
    }
    const cx = (x0 + x1) / 2;
    overlapping.sort((a, b) => Math.abs((a.x0 + a.x1) / 2 - cx) - Math.abs((b.x0 + b.x1) / 2 - cx));
    // Toes of one foot sit a few pixels apart. Fold them into the column
    // unless that would also swallow the other pair.
    const run = { ...overlapping[0] };
    for (const extra of overlapping.slice(1)) {
      const gap = extra.x0 > run.x1 ? extra.x0 - run.x1 : run.x0 - extra.x1;
      const union = Math.max(run.x1, extra.x1) - Math.min(run.x0, extra.x0) + 1;
      if (gap <= 16 && union <= maxWidth) {
        run.x0 = Math.min(run.x0, extra.x0);
        run.x1 = Math.max(run.x1, extra.x1);
      }
    }
    const width = run.x1 - run.x0 + 1;
    if (rows.length >= 6 && width > maxWidth) break;
    rows.push({ y, x0: run.x0, x1: run.x1 });
    for (let x = run.x0; x <= run.x1; x++) {
      if (mask[y * w + x] && labels[y * w + x] === 0) labels[y * w + x] = code;
    }
    x0 = run.x0;
    x1 = run.x1;
  }
  if (rows.length < 4) return null;
  const bottom = rows[0];
  const top = rows[rows.length - 1];
  const paw = centerOf(mask, w, bottom);
  const topC = centerOf(mask, w, top);
  return {
    topY: top.y,
    height: bottom.y - top.y + 1,
    cx: topC.x,
    pawX: paw.x,
    pawY: paw.y,
    footWidth,
  };
}

/** Fur between the socket and the free column. This is the upper leg. */
function paintThigh(mask: Uint8Array, labels: Uint8Array, w: number, h: number, hip: Vec, columnTop: Vec, id: LegId, footWidth: number): void {
  const radius = Math.max(18, Math.min(30, footWidth * 0.62));
  const code = 2 + LEG_IDS.indexOf(id);
  const x0 = Math.max(0, Math.floor(Math.min(hip.x, columnTop.x) - radius));
  const x1 = Math.min(w - 1, Math.ceil(Math.max(hip.x, columnTop.x) + radius));
  const y0 = Math.max(0, Math.floor(hip.y - 4));
  const y1 = Math.min(h - 1, Math.ceil(columnTop.y + 6));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (!mask[y * w + x] || labels[y * w + x] !== 0) continue;
      const d = distToSeg(x + 0.5, y + 0.5, hip.x, hip.y, columnTop.x, columnTop.y);
      if (d <= radius) labels[y * w + x] = code;
    }
  }
}

function distToSeg(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const abx = bx - ax;
  const aby = by - ay;
  const len2 = abx * abx + aby * aby;
  let t = len2 > 0 ? ((px - ax) * abx + (py - ay) * aby) / len2 : 0;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  return Math.hypot(px - (ax + abx * t), py - (ay + aby * t));
}

/** Lowest row near the ground that still shows separate feet. */
function footRuns(mask: Uint8Array, w: number, box: BBox): Run[] {
  const limit = box.y1 - Math.max(8, Math.round((box.y1 - box.y0) * 0.1));
  for (let y = box.y1; y >= limit; y--) {
    const runs = rowRuns(mask, w, y, box.x0, box.x1 + 1).filter((run) => run.x1 - run.x0 >= 10);
    if (runs.length >= 2) return runs.slice(0, 4);
  }
  return fallbackBins(box).slice(0, 2);
}

function dropSpecks(labels: Uint8Array, w: number, h: number, code: number, minSize: number): void {
  const seen = new Uint8Array(w * h);
  for (let i = 0; i < labels.length; i++) {
    if (labels[i] !== code || seen[i]) continue;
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
        if (seen[j] || labels[j] !== code) continue;
        seen[j] = 1;
        stack.push(j);
        comp.push(j);
      }
    }
    if (comp.length < minSize) for (const j of comp) labels[j] = 0;
  }
}

function centerOf(mask: Uint8Array, w: number, row: { y: number; x0: number; x1: number }): Vec {
  let n = 0;
  let sx = 0;
  for (let x = row.x0; x <= row.x1; x++) {
    if (!mask[row.y * w + x]) continue;
    n++;
    sx += x;
  }
  return { x: n ? sx / n : (row.x0 + row.x1) / 2, y: row.y };
}

/** A few pixels of anatomical bend so the knee has a side without leaving the leg. */
function bendKnee(hip: Vec, knee: Vec, paw: Vec, bend: 1 | -1): Vec {
  const dx = paw.x - hip.x;
  const dy = paw.y - hip.y;
  const len = Math.hypot(dx, dy) || 1;
  const px = -dy / len;
  const py = dx / len;
  // Enough offset that the two-bone chain is longer than the straight hip–paw
  // line, so a stance paw can travel forward and still reach the ground.
  const mag = Math.min(12, Math.max(8, len * 0.08)) * (bend === 1 ? 1 : -1);
  return { x: knee.x + px * mag, y: knee.y + py * mag };
}

function traceTail(mask: Uint8Array, labels: Uint8Array, w: number, h: number, box: BBox, facing: Facing): void {
  // The plume is the rear run on rows where it is still separate from the head
  // and the back. Once it merges into a single body mass, stop — a vertical
  // cut through the rump reads as a torn sprite.
  const contentH = box.y1 - box.y0;
  const mergeY = box.y0 + contentH * 0.46;
  const mid = (box.x0 + box.x1) / 2;
  for (let y = box.y0; y <= mergeY; y++) {
    const runs = rowRuns(mask, w, y, box.x0, box.x1 + 1).filter((run) => run.x1 - run.x0 >= 2);
    if (!runs.length) continue;
    const rear = facing === "right" ? runs[0] : runs[runs.length - 1];
    const rearOnRearHalf = facing === "right" ? rear.x1 < mid + 8 : rear.x0 > mid - 8;
    if (!rearOnRearHalf) continue;
    if (runs.length === 1 && y > box.y0 + contentH * 0.36) break;
    for (let x = rear.x0; x <= rear.x1; x++) {
      if (mask[y * w + x] && labels[y * w + x] === 0) labels[y * w + x] = LABEL_TAIL;
    }
  }
  // Where the curl touches the back, one scanline is a single run that includes
  // the torso. Paint back the part that still sits inside the plume.
  reclaimTailInterior(mask, labels, w, h);
  // A missed scanline through the plume stays on the torso and reads as a cut.
  for (let pass = 0; pass < 3; pass++) {
    const next = new Uint8Array(labels);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        if (!mask[i] || labels[i] !== 0) continue;
        const up = labels[(y - 1) * w + x] === LABEL_TAIL;
        const down = labels[(y + 1) * w + x] === LABEL_TAIL;
        const left = labels[i - 1] === LABEL_TAIL;
        const right = labels[i + 1] === LABEL_TAIL;
        if ((up && down) || (left && right)) next[i] = LABEL_TAIL;
      }
    }
    labels.set(next);
  }
}

function traceHead(mask: Uint8Array, labels: Uint8Array, w: number, h: number, box: BBox, facing: Facing): void {
  const contentH = box.y1 - box.y0;
  const mergeY = box.y0 + contentH * 0.5;
  const mid = (box.x0 + box.x1) / 2;
  for (let y = box.y0; y <= mergeY; y++) {
    const runs = rowRuns(mask, w, y, box.x0, box.x1 + 1).filter((run) => run.x1 - run.x0 >= 2);
    if (!runs.length) continue;
    const front = facing === "right" ? runs[runs.length - 1] : runs[0];
    const onFront = facing === "right" ? front.x0 > mid - 12 : front.x1 < mid + 12;
    if (!onFront) continue;
    if (runs.length === 1 && y > box.y0 + contentH * 0.38) break;
    for (let x = front.x0; x <= front.x1; x++) {
      if (mask[y * w + x] && labels[y * w + x] === 0) labels[y * w + x] = LABEL_HEAD;
    }
  }
  reclaimInside(mask, labels, w, h, LABEL_HEAD);
}

function reclaimTailInterior(mask: Uint8Array, labels: Uint8Array, w: number, h: number): void {
  reclaimInside(mask, labels, w, h, LABEL_TAIL);
}

function reclaimInside(mask: Uint8Array, labels: Uint8Array, w: number, h: number, code: number): void {
  let y0 = h;
  let y1 = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (labels[y * w + x] !== code) continue;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (y1 < y0) return;
  for (let pass = 0; pass < 2; pass++) {
    const next = new Uint8Array(labels);
    for (let y = y0; y <= y1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        if (!mask[i] || labels[i] !== 0) continue;
        let inside = false;
        for (const dy of [-2, -1, 1, 2]) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          if (labels[yy * w + x] === code) inside = true;
        }
        if (inside) next[i] = code;
      }
    }
    labels.set(next);
  }
}

function tailJoints(labels: Uint8Array, w: number, h: number, facing: Facing, pelvis: Vec): { base: Vec; mid: Vec; tip: Vec } {
  let n = 0;
  let sx = 0;
  let sy = 0;
  let tipY = h;
  let tipX = 0;
  let tipN = 0;
  const towardBody = facing === "right" ? 1 : -1;
  let baseScore = -Infinity;
  let baseX = pelvis.x;
  let baseY = pelvis.y;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (labels[y * w + x] !== LABEL_TAIL) continue;
      n++;
      sx += x;
      sy += y;
      if (y < tipY + 6) {
        if (y < tipY) {
          tipY = y;
          tipX = 0;
          tipN = 0;
        }
        tipX += x;
        tipN++;
      }
      const score = x * towardBody - Math.abs(y - pelvis.y) * 0.15;
      if (score > baseScore) {
        baseScore = score;
        baseX = x;
        baseY = y;
      }
    }
  }
  if (!n) return { base: pelvis, mid: pelvis, tip: pelvis };
  const mid = { x: sx / n, y: sy / n };
  const tip = { x: tipN ? tipX / tipN : mid.x, y: tipY };
  // Pull the base slightly toward the plume so the pivot sits in fur, not on one edge pixel.
  const base = { x: baseX * 0.65 + mid.x * 0.35, y: baseY * 0.65 + mid.y * 0.35 };
  return { base, mid, tip };
}

export function detectFacing(mask: Uint8Array, w: number, box: BBox): Facing {
  const mid = (box.x0 + box.x1) / 2;
  let topLeft = box.y1;
  let topRight = box.y1;
  let leftCount = 0;
  let rightCount = 0;
  const band = box.y0 + (box.y1 - box.y0) * 0.45;
  for (let y = box.y0; y <= band; y++) {
    for (let x = box.x0; x <= box.x1; x++) {
      if (!mask[y * w + x]) continue;
      if (x < mid) {
        leftCount++;
        if (y < topLeft) topLeft = y;
      } else {
        rightCount++;
        if (y < topRight) topRight = y;
      }
    }
  }
  if (Math.abs(topLeft - topRight) > 6) return topLeft < topRight ? "right" : "left";
  return rightCount >= leftCount ? "right" : "left";
}

function boundsOf(mask: Uint8Array, w: number, h: number): BBox | null {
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
      runs.push({ x0: start, x1: x - 1 });
      start = -1;
    }
  }
  const merged: Run[] = [];
  for (const run of runs) {
    const prev = merged[merged.length - 1];
    if (prev && run.x0 - prev.x1 <= 3) prev.x1 = run.x1;
    else merged.push({ ...run });
  }
  return merged.filter((run) => run.x1 - run.x0 >= 2);
}

function fallbackBins(box: BBox): Run[] {
  const span = box.x1 - box.x0 + 1;
  const bins: Run[] = [];
  for (let i = 0; i < 4; i++) {
    bins.push({
      x0: Math.round(box.x0 + (span * i) / 4),
      x1: Math.round(box.x0 + (span * (i + 1)) / 4) - 1,
    });
  }
  return bins;
}

function upperCentroid(mask: Uint8Array, w: number, box: BBox, side: "left" | "right"): Vec {
  const mid = (box.x0 + box.x1) / 2;
  const y1 = box.y0 + (box.y1 - box.y0) * 0.42;
  let n = 0;
  let sx = 0;
  let sy = 0;
  for (let y = box.y0; y <= y1; y++) {
    for (let x = box.x0; x <= box.x1; x++) {
      if (!mask[y * w + x]) continue;
      if (side === "left" && x > mid) continue;
      if (side === "right" && x < mid) continue;
      n++;
      sx += x;
      sy += y;
    }
  }
  if (!n) return { x: side === "left" ? box.x0 : box.x1, y: box.y0 };
  return { x: sx / n, y: sy / n };
}

function blankJoints(): Record<JointName, Vec> {
  const joints = {} as Record<JointName, Vec>;
  for (const name of JOINT_NAMES) joints[name] = { x: 0, y: 0 };
  return joints;
}

function average(values: number[]): number {
  if (!values.length) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}
