// Joint JSON. The silhouette reader places the joints; this file only
// normalizes them and applies a hand edit.

import { JOINT_NAMES, LEGS, LEG_IDS, type Image, type JointName, type QuadrupedRig, type RigOverride, type Vec } from "./types";
import { readSilhouette } from "./silhouette";

export function proposeRig(image: Image): QuadrupedRig {
  return readSilhouette(image).rig;
}

export function applyOverride(rig: QuadrupedRig, override?: RigOverride): QuadrupedRig {
  if (!override) return rig;
  const joints = cloneJoints(rig.joints);
  for (const name of JOINT_NAMES) {
    const next = override.joints?.[name];
    if (!next) continue;
    joints[name] = { x: next.x * rig.width, y: next.y * rig.height };
  }
  return {
    ...rig,
    facing: override.facing ?? rig.facing,
    groundY: override.groundY == null ? rig.groundY : override.groundY * rig.height,
    joints,
  };
}

export function overrideTouchesLegs(override?: RigOverride): boolean {
  if (!override?.joints) return false;
  return LEG_IDS.some((id) => {
    const bones = LEGS[id];
    return Boolean(override.joints?.[bones.hip] || override.joints?.[bones.knee] || override.joints?.[bones.paw]);
  });
}

export function rigToNormalized(rig: QuadrupedRig): RigOverride & { width: number; height: number } {
  const joints = {} as Record<JointName, Vec>;
  for (const name of JOINT_NAMES) {
    joints[name] = {
      x: round4(rig.joints[name].x / rig.width),
      y: round4(rig.joints[name].y / rig.height),
    };
  }
  return {
    width: rig.width,
    height: rig.height,
    facing: rig.facing,
    groundY: round4(rig.groundY / rig.height),
    joints,
  };
}

function cloneJoints(joints: Record<JointName, Vec>): Record<JointName, Vec> {
  const copy = {} as Record<JointName, Vec>;
  for (const name of JOINT_NAMES) copy[name] = { ...joints[name] };
  return copy;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}
