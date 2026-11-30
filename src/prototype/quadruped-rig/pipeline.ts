// =============================================================================
// Quadruped walk prototype
// =============================================================================
// propose joints → cut legs and tail → pose an 8-frame diagonal walk →
// nearest-neighbour composite. Not wired into /api/animate.

import { poseWalk, type WalkFrame } from "./gait";
import { applyOverride, overrideTouchesLegs } from "./propose";
import { renderWalk } from "./render";
import { segmentSprite } from "./segment";
import { readSilhouette } from "./silhouette";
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
  const silhouette = readSilhouette(image);
  const detected = silhouette.rig;
  const rig = applyOverride(detected, override);
  // A dragged leg changes which pixels belong to it. Anything else keeps the
  // column trace, which follows the fur better than a bone radius.
  const traced = overrideTouchesLegs(override) ? undefined : silhouette.labels;
  const parts = segmentSprite(image, rig, traced, silhouette.crotchY);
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
