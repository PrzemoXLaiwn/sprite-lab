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
}

export function readSilhouette(image: Image): Silhouette {
  const { width: w, height: h } = image;
  const mask = solidMask(image, 12);
  const box = boundsOf(mask, w, h);
  if (!box) throw new Error("Sprite is empty");
  const facing = detectFacing(mask, w, box);
  const labels = new Uint8Array(w * h);
  const legs = traceLegs(mask, labels, w, h, box, facing);
  traceTail(mask, labels, w, h, box, facing);

  const joints = blankJoints();
  let groundY = box.y0;
  for (const leg of legs) {
    const bones = LEGS[leg.id];
    joints[bones.hip] = leg.hip;
    joints[bones.knee] = bendKnee(leg.hip, leg.knee, leg.paw, anatomicalBend(bones.kind, facing));
    joints[bones.paw] = leg.paw;
    if (leg.paw.y > groundY) groundY = leg.paw.y;
  }

  const hind = legs.filter((leg) => LEGS[leg.id].kind === "hind");
  const front = legs.filter((leg) => LEGS[leg.id].kind === "front");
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
  };
}

interface TracedLeg {
  id: LegId;
  hip: Vec;
  knee: Vec;
  paw: Vec;
}

function traceLegs(mask: Uint8Array, labels: Uint8Array, w: number, h: number, box: BBox, facing: Facing): TracedLeg[] {
  const yLo = Math.floor(box.y0 + (box.y1 - box.y0) * 0.55);
  let pawRuns: Run[] | null = null;
  for (let y = box.y1; y >= yLo; y--) {
    const runs = rowRuns(mask, w, y, box.x0, box.x1 + 1).filter((run) => run.x1 - run.x0 >= 3);
    if (runs.length >= 4) {
      const widest = [...runs].sort((a, b) => (b.x1 - b.x0) - (a.x1 - a.x0)).slice(0, 4).sort((a, b) => a.x0 - b.x0);
      if (!pawRuns) pawRuns = widest;
    }
  }
  const runs = pawRuns ?? fallbackBins(box);
  const ids: LegId[] = facing === "right" ? ["br", "bl", "fr", "fl"] : ["fl", "fr", "bl", "br"];
  const yMin = Math.floor(box.y0 + (box.y1 - box.y0) * 0.42);
  const legs: TracedLeg[] = [];

  runs.forEach((seed, index) => {
    const id = ids[Math.min(index, ids.length - 1)];
    let x0 = seed.x0;
    let x1 = seed.x1;
    const seedWidth = Math.max(8, seed.x1 - seed.x0 + 1);
    // Toes are narrower than the leg above them. Stop at the belly, not at the first wider row.
    const maxWidth = Math.max(48, seedWidth * 2.4);
    const rows: Array<{ y: number; x0: number; x1: number }> = [];
    for (let y = box.y1; y >= yMin; y--) {
      const overlapping = rowRuns(mask, w, y, box.x0, box.x1 + 1)
        .filter((run) => run.x1 >= x0 - 6 && run.x0 <= x1 + 6);
      if (!overlapping.length) {
        if (rows.length > 4) break;
        continue;
      }
      const cx = (x0 + x1) / 2;
      overlapping.sort((a, b) => Math.abs((a.x0 + a.x1) / 2 - cx) - Math.abs((b.x0 + b.x1) / 2 - cx));
      const run = overlapping[0];
      const width = run.x1 - run.x0 + 1;
      if (rows.length >= 8 && width > maxWidth) break;
      let fresh = 0;
      for (let x = run.x0; x <= run.x1; x++) if (mask[y * w + x] && labels[y * w + x] === 0) fresh++;
      if (rows.length >= 4 && fresh < width * 0.45) break;
      rows.push({ y, x0: run.x0, x1: run.x1 });
      for (let x = run.x0; x <= run.x1; x++) {
        if (!mask[y * w + x] || labels[y * w + x] !== 0) continue;
        labels[y * w + x] = 2 + LEG_IDS.indexOf(id);
      }
      x0 = run.x0;
      x1 = run.x1;
    }
    if (rows.length < 3) return;
    const bottom = rows[0];
    const top = rows[rows.length - 1];
    const mid = rows[Math.floor(rows.length * 0.5)];
    legs.push({
      id,
      paw: centerOf(mask, w, bottom),
      hip: centerOf(mask, w, top),
      knee: centerOf(mask, w, mid),
    });
  });

  // A missing column still needs a joint or the rig is incomplete.
  for (const id of LEG_IDS) {
    if (legs.some((leg) => leg.id === id)) continue;
    const x = box.x0 + ((box.x1 - box.x0) * (LEG_IDS.indexOf(id) + 0.5)) / 4;
    legs.push({
      id,
      hip: { x, y: box.y0 + (box.y1 - box.y0) * 0.62 },
      knee: { x, y: box.y0 + (box.y1 - box.y0) * 0.78 },
      paw: { x, y: box.y1 },
    });
  }
  return legs;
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
  const mag = Math.min(5, len * 0.08) * (bend === 1 ? 1 : -1);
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
  // Close one-pixel gaps inside the plume so a missed row doesn't stay on the torso.
  for (let pass = 0; pass < 2; pass++) {
    const next = new Uint8Array(labels);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        if (!mask[i] || labels[i] !== 0) continue;
        let around = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            if (labels[(y + dy) * w + (x + dx)] === LABEL_TAIL) around++;
          }
        }
        if (around >= 5) next[i] = LABEL_TAIL;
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
