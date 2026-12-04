// =============================================================================
// Quadruped walk prototype
// =============================================================================
// Drawn leg parts → lateral-sequence walk. Not wired into /api/animate.

import { animateParts } from "./generic-pipeline";
import { poseWalk, type WalkFrame } from "./gait";
import { applyOverride } from "./propose";
import { renderWalk } from "./render";
import { WALK_FRAME_COUNT, type Image, type QuadrupedRig, type RigOverride } from "./types";

export interface QuadrupedWalk {
  /** Joints the frames were skinned to, after a JSON override. */
  rig: QuadrupedRig;
  /** Joints read off the silhouette, before an override. */
  detected: QuadrupedRig;
  frames: Image[];
  poses: WalkFrame[];
  /** Torso pixels filled where a leg or the tail root used to be. */
  filled: number;
  /** Source pixels a rotation would have placed outside the canvas. */
  clipped: number;
}

export function animateQuadruped(image: Image, override?: RigOverride): QuadrupedWalk {
  const cutout = animateParts(image);
  const detected = cutout.rig;
  const rig = applyOverride(detected, override);
  const parts = cutout.parts;
  const poses = poseWalk(rig, WALK_FRAME_COUNT);
  const rendered = renderWalk(parts, rig, poses);
  return {
    rig,
    detected,
    frames: rendered.frames,
    poses,
    filled: parts.filled,
    clipped: rendered.clipped,
  };
}
