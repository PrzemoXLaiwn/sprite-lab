// Draw one walk frame. Far legs, then the tail, then the body, then the near
// legs. Every blit is a rigid rotation — the canvas size never changes.

import { blitRotated, closeCracks, empty, removeIslands, removeStrayPixels, type BlitStats } from "./raster";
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
  add(drawTailWave(parts, rig, pose, pivot, dst));

  add(blitRotated(parts.body, dst, pivot, { x: pivot.x, y: pivot.y + pose.bob }, pose.tilt));
  for (const id of near) add(drawLeg(parts, rig, pose, id, dst));
  const neck = transformBodyPoint(rig.joints.neck, pivot, pose.bob + pose.headBob, pose.tilt);
  add(blitRotated(parts.head, dst, rig.joints.neck, neck, pose.tilt + pose.headNod));
  closeCracks(dst, 1);
  removeStrayPixels(dst);
  removeIslands(dst, 12);
  return { image: dst, stats: { clipped } };
}

/**
 * The tail is one piece. Splitting a fluffy plume and rotating the halves
 * apart opens a hole through the fur, so the wave is the whole tail, lagged
 * a quarter cycle behind the torso pitch.
 */
function drawTailWave(parts: Segmented, rig: QuadrupedRig, pose: WalkFrame, pivot: { x: number; y: number }, dst: Image): BlitStats {
  const tail = empty(rig.width, rig.height);
  let any = false;
  for (const piece of parts.tail) {
    for (let i = 0; i < piece.data.length; i += 4) {
      if (piece.data[i + 3] === 0 || tail.data[i + 3] !== 0) continue;
      tail.data[i] = piece.data[i];
      tail.data[i + 1] = piece.data[i + 1];
      tail.data[i + 2] = piece.data[i + 2];
      tail.data[i + 3] = piece.data[i + 3];
      any = true;
    }
  }
  if (!any) return { clipped: 0 };
  const base = transformBodyPoint(rig.joints.tailBase, pivot, pose.bob, pose.tilt);
  const phase = (pose.index / 8) * Math.PI * 2;
  const lag = Math.sin(phase - 1.1) * (8 * Math.PI / 180);
  return blitRotated(tail, dst, rig.joints.tailBase, base, pose.tilt + lag);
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
