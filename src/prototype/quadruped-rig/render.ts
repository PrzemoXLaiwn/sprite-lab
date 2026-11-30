// Draw one walk frame. Far legs, then the tail, then the body, then the near
// legs. Every blit is a rigid rotation — the canvas size never changes.

import { blitImage, blitRotated, closeCracks, empty, removeIslands, removeStrayPixels, type BlitStats } from "./raster";
import { legRotation, spinePivot, transformBodyPoint } from "./gait";
import { LEGS, type Image, type LegId, type QuadrupedRig } from "./types";
import type { Segmented } from "./segment";
import type { WalkFrame } from "./gait";

export interface RenderStats {
  clipped: number;
}

export function renderFrame(parts: Segmented, rig: QuadrupedRig, pose: WalkFrame): { image: Image; stats: RenderStats } {
  const dst = empty(rig.width, rig.height);
  let clipped = 0;
  const add = (stats: BlitStats) => {
    clipped += stats.clipped;
  };
  const far: LegId[] = rig.facing === "right" ? ["br", "fr"] : ["bl", "fl"];
  const near: LegId[] = rig.facing === "right" ? ["bl", "fl"] : ["br", "fr"];
  for (const id of far) add(drawLeg(parts, rig, pose, id, dst));

  const pivot = spinePivot(rig);
  const base = transformBodyPoint(rig.joints.tailBase, pivot, pose.bob, pose.tilt);
  const sway = pose.tilt + pose.tailSway;
  // One rigid blit. Splitting the plume and rotating the halves separately
  // opens a seam across the fur.
  const tail = empty(rig.width, rig.height);
  blitImage(parts.tail[0], tail, 0, 0);
  blitImage(parts.tail[1], tail, 0, 0);
  add(blitRotated(tail, dst, rig.joints.tailBase, base, sway));

  add(blitRotated(parts.body, dst, pivot, { x: pivot.x, y: pivot.y + pose.bob }, pose.tilt));
  for (const id of near) add(drawLeg(parts, rig, pose, id, dst));
  const neck = transformBodyPoint(rig.joints.neck, pivot, pose.bob + pose.headBob, pose.tilt);
  add(blitRotated(parts.head, dst, rig.joints.neck, neck, pose.tilt + pose.headNod));
  closeCracks(dst, 1);
  removeStrayPixels(dst);
  removeIslands(dst, 12);
  return { image: dst, stats: { clipped } };
}

function drawLeg(parts: Segmented, rig: QuadrupedRig, pose: WalkFrame, id: LegId, dst: Image): BlitStats {
  const bones = LEGS[id];
  const leg = pose.legs[id];
  const rot = legRotation(rig, leg, id);
  const upper = blitRotated(parts.legs[id].upper, dst, rig.joints[bones.hip], leg.hip, rot.upper);
  const lower = blitRotated(parts.legs[id].lower, dst, rig.joints[bones.knee], leg.knee, rot.lower);
  return { clipped: upper.clipped + lower.clipped };
}

export function renderWalk(parts: Segmented, rig: QuadrupedRig, poses: WalkFrame[]): { frames: Image[]; clipped: number } {
  let clipped = 0;
  const frames = poses.map((pose) => {
    const drawn = renderFrame(parts, rig, pose);
    clipped += drawn.stats.clipped;
    return drawn.image;
  });
  return { frames, clipped };
}
