// =============================================================================
// Quadruped walk cycle
// =============================================================================
// Eight frames, seamless. Lateral-sequence walk: each foot falls alone, in
// the order back-left, front-left, back-right, front-right. A planted paw
// travels backward at one steady speed (the in-place ground speed) and stays
// on the ground line. Knees bend forward, elbows backward.

import { angleDelta, dist, segmentAngle } from "./raster";
import {
  LEGS,
  LEG_IDS,
  FOOTFALL_OFFSET,
  FOOTFALL_ORDER,
  WALK_FRAME_COUNT,
  type Facing,
  type LegId,
  type PoseName,
  type QuadrupedRig,
  type Vec,
} from "./types";

/** Absolute bend away from a straight leg, in radians. */
export const MAX_BEND = (110 * Math.PI) / 180;

/** One step drops and rises the torso by this many pixels. */
export const BOB_PX = 2;
const TILT_RAD = (1.5 * Math.PI) / 180;
const TAIL_RAD = (8 * Math.PI) / 180;

/**
 * One cycle of the leading pair. `forward` is -1..1 of the horizontal room
 * the leg has while keeping its length. `lift` is 0 on the ground, 1 at the
 * top of the swing.
 */
const CYCLE: ReadonlyArray<{ pose: PoseName; forward: number; lift: number }> = [
  // Stance is five frames. `forward` steps by the same amount each frame, so
  // every planted paw moves backward at one speed instead of scrubbing.
  { pose: "contact", forward: 0.84, lift: 0 },
  { pose: "down", forward: 0.42, lift: 0 },
  { pose: "down", forward: 0, lift: 0 },
  { pose: "passing", forward: -0.42, lift: 0 },
  { pose: "passing", forward: -0.84, lift: 0 },
  { pose: "up", forward: -0.28, lift: 0.7 },
  { pose: "up", forward: 0.22, lift: 1 },
  { pose: "contact", forward: 0.62, lift: 0.28 },
];

export interface LegCycleSample {
  pose: PoseName;
  /** -1..1, + is toward the head. */
  forward: number;
  /** 0 planted, 1 fully lifted. */
  lift: number;
}

export function legSample(frame: number, leg: LegId): LegCycleSample {
  const local = ((frame + FOOTFALL_OFFSET[leg]) % WALK_FRAME_COUNT + WALK_FRAME_COUNT) % WALK_FRAME_COUNT;
  return CYCLE[local];
}

/** The foot that strikes on this frame. Contacts are two frames apart. */
export function contactLeg(frame: number): LegId {
  const step = ((frame % WALK_FRAME_COUNT) + WALK_FRAME_COUNT) % WALK_FRAME_COUNT;
  return FOOTFALL_ORDER[Math.floor(step / 2) % FOOTFALL_ORDER.length];
}

export function leadingPose(frame: number): PoseName {
  return CYCLE[((frame % WALK_FRAME_COUNT) + WALK_FRAME_COUNT) % WALK_FRAME_COUNT].pose;
}

/**
 * +1 pops the joint to screen-left of a downward bone (front elbow, facing
 * right). -1 pops it to screen-right (hind knee, facing right).
 */
export function anatomicalBend(kind: "front" | "hind", facing: Facing): 1 | -1 {
  if (facing === "right") return kind === "hind" ? -1 : 1;
  return kind === "hind" ? 1 : -1;
}

export interface TwoBone {
  joint: Vec;
  /** True when the target was inside the reachable annulus. */
  reached: boolean;
}

/** Two-bone IK. `bend` picks the side of the hip–target line the joint sits on. */
export function solveTwoBone(root: Vec, target: Vec, lenUpper: number, lenLower: number, bend: 1 | -1): TwoBone {
  let dx = target.x - root.x;
  let dy = target.y - root.y;
  let distTo = Math.hypot(dx, dy);
  const max = Math.max(1e-3, lenUpper + lenLower - 0.001);
  const min = Math.abs(lenUpper - lenLower) + 0.001;
  let reached = true;
  if (distTo > max) {
    reached = false;
    const s = max / distTo;
    dx *= s;
    dy *= s;
    distTo = max;
  } else if (distTo < min) {
    reached = false;
    const s = min / Math.max(distTo, 1e-6);
    dx *= s;
    dy *= s;
    distTo = min;
  }
  const angle = Math.atan2(dy, dx);
  const cosA = clamp((lenUpper * lenUpper + distTo * distTo - lenLower * lenLower) / (2 * lenUpper * distTo), -1, 1);
  const offset = Math.acos(cosA);
  const upper = angle + bend * offset;
  return {
    joint: {
      x: root.x + Math.cos(upper) * lenUpper,
      y: root.y + Math.sin(upper) * lenUpper,
    },
    reached,
  };
}

/**
 * Signed bend at the joint. 0 is a straight line; the sign matches
 * `anatomicalBend` / the `bend` argument of `solveTwoBone` (negative = joint
 * to screen-right of a downward bone).
 */
export function bendOf(root: Vec, joint: Vec, paw: Vec): number {
  const ux = joint.x - root.x;
  const uy = joint.y - root.y;
  const lx = paw.x - joint.x;
  const ly = paw.y - joint.y;
  return Math.atan2(-(ux * ly - uy * lx), ux * lx + uy * ly);
}

/**
 * Rebuild the paw so the bend stays on the anatomical side and inside
 * `MAX_BEND`. Returns the paw (the joint stays put).
 */
export function clampBend(root: Vec, joint: Vec, paw: Vec, bend: 1 | -1, maxBend = MAX_BEND): Vec {
  let ang = bendOf(root, joint, paw);
  const wrongSide = ang !== 0 && Math.sign(ang) !== bend;
  const tooFar = Math.abs(ang) > maxBend;
  if (!wrongSide && !tooFar) return paw;
  ang = bend * Math.min(maxBend, Math.max(Math.abs(ang), 0.01));
  if (wrongSide) ang = bend * Math.min(maxBend, Math.max(Math.abs(bendOf(root, joint, paw)), 0.15));
  const ux = joint.x - root.x;
  const uy = joint.y - root.y;
  const ulen = Math.hypot(ux, uy) || 1;
  const llen = Math.hypot(paw.x - joint.x, paw.y - joint.y);
  // bendOf's sign is opposite this screen rotation, so rotate by -ang.
  const c = Math.cos(-ang);
  const s = Math.sin(-ang);
  const rx = (ux * c - uy * s) / ulen;
  const ry = (ux * s + uy * c) / ulen;
  return { x: joint.x + rx * llen, y: joint.y + ry * llen };
}

export interface LegPose {
  hip: Vec;
  knee: Vec;
  paw: Vec;
  /** Signed bend after the limit, radians. */
  bend: number;
  lift: number;
  pose: PoseName;
  upperAngle: number;
  lowerAngle: number;
}

export interface WalkFrame {
  index: number;
  bob: number;
  /** Extra vertical offset for the head, in pixels. */
  headBob: number;
  /** Nod added on top of the body tilt, radians. */
  headNod: number;
  tilt: number;
  tailSway: number;
  /** Foot that strikes on this frame. */
  contact: LegId;
  legs: Record<LegId, LegPose>;
}

/** +bob lowers the body. Two crouches per cycle, each ±`amplitude` pixels. */
export function bodyBob(frame: number, amplitude: number): number {
  const t = ((frame % WALK_FRAME_COUNT) + WALK_FRAME_COUNT) % WALK_FRAME_COUNT;
  return -Math.cos((t / WALK_FRAME_COUNT) * Math.PI * 4) * amplitude;
}

export function bodyTilt(frame: number): number {
  const t = ((frame % WALK_FRAME_COUNT) + WALK_FRAME_COUNT) % WALK_FRAME_COUNT;
  return Math.sin((t / WALK_FRAME_COUNT) * Math.PI * 2) * TILT_RAD;
}

export function tailSway(frame: number): number {
  const t = ((frame % WALK_FRAME_COUNT) + WALK_FRAME_COUNT) % WALK_FRAME_COUNT;
  return Math.sin((t / WALK_FRAME_COUNT) * Math.PI * 2) * TAIL_RAD;
}

/** Move a rest-pose body point by the frame's bob and tilt. */
export function transformBodyPoint(p: Vec, pivot: Vec, bob: number, tilt: number): Vec {
  const c = Math.cos(tilt);
  const s = Math.sin(tilt);
  const dx = p.x - pivot.x;
  const dy = p.y - pivot.y;
  return { x: pivot.x + c * dx - s * dy, y: pivot.y + s * dx + c * dy + bob };
}

export function spinePivot(rig: QuadrupedRig): Vec {
  return {
    x: (rig.joints.pelvis.x + rig.joints.chest.x) / 2,
    y: (rig.joints.pelvis.y + rig.joints.chest.y) / 2,
  };
}

function legLengths(rig: QuadrupedRig, leg: LegId): { upper: number; lower: number } {
  const bones = LEGS[leg];
  return {
    upper: Math.max(1, dist(rig.joints[bones.hip], rig.joints[bones.knee])),
    lower: Math.max(1, dist(rig.joints[bones.knee], rig.joints[bones.paw])),
  };
}

function placePaw(hip: Vec, sample: LegCycleSample, lengths: { upper: number; lower: number }, facing: Facing, groundY: number): Vec {
  const total = lengths.upper + lengths.lower;
  const dir = facing === "right" ? 1 : -1;
  const liftPx = sample.lift * Math.min((groundY - hip.y) * 0.42, total * 0.26);
  const targetY = sample.lift === 0 ? groundY : groundY - liftPx;
  const dy = targetY - hip.y;
  const room = Math.sqrt(Math.max(0, total * total * 0.98 - dy * dy));
  return { x: hip.x + dir * sample.forward * room, y: targetY };
}

export function poseWalk(rig: QuadrupedRig, frameCount = WALK_FRAME_COUNT): WalkFrame[] {
  const pivot = spinePivot(rig);
  const frames: WalkFrame[] = [];
  for (let index = 0; index < frameCount; index++) {
    const bob = bodyBob(index, BOB_PX);
    const tilt = bodyTilt(index);
    const legs = {} as Record<LegId, LegPose>;
    for (const id of LEG_IDS) {
      const bones = LEGS[id];
      const hip = transformBodyPoint(rig.joints[bones.hip], pivot, bob, tilt);
      const lengths = legLengths(rig, id);
      const sample = legSample(index, id);
      // Weight sits on a planted limb and comes off one that is in the air.
      // The footfall schedule itself is unchanged.
      if (sample.lift === 0) hip.y += 2;
      else if (sample.lift > 0.5) hip.y -= 1;
      const bendSide = anatomicalBend(bones.kind, rig.facing);
      const target = placePaw(hip, sample, lengths, rig.facing, rig.groundY);
      const limited = solveLimited(hip, target, lengths.upper, lengths.lower, bendSide);
      const knee = limited.knee;
      const paw = limited.paw;
      const bend = limited.bend;
      legs[id] = {
        hip,
        knee,
        paw,
        bend,
        lift: sample.lift,
        pose: sample.pose,
        upperAngle: segmentAngle(hip, knee),
        lowerAngle: segmentAngle(knee, paw),
      };
    }
    frames.push({
      index,
      bob,
      headBob: -bob * 0.7,
      headNod: -tilt * 0.9,
      tilt,
      tailSway: tailSway(index),
      contact: contactLeg(index),
      legs,
    });
  }
  return frames;
}

/** Rest angles of a rig, used to turn IK poses into pixel rotations. */
export function restAngles(rig: QuadrupedRig, leg: LegId): { upper: number; lower: number } {
  const bones = LEGS[leg];
  return {
    upper: segmentAngle(rig.joints[bones.hip], rig.joints[bones.knee]),
    lower: segmentAngle(rig.joints[bones.knee], rig.joints[bones.paw]),
  };
}

export function legRotation(rig: QuadrupedRig, pose: LegPose, leg: LegId): { upper: number; lower: number } {
  const rest = restAngles(rig, leg);
  return {
    upper: angleDelta(rest.upper, pose.upperAngle),
    lower: angleDelta(rest.lower, pose.lowerAngle),
  };
}

/**
 * IK with the bend limit applied by lengthening the reach when the chain
 * would fold past `MAX_BEND`. Bone lengths stay intact, unlike nudging the
 * paw around a joint that was solved for a different target.
 */
function solveLimited(root: Vec, target: Vec, lenUpper: number, lenLower: number, bendSide: 1 | -1): { knee: Vec; paw: Vec; bend: number } {
  const total = lenUpper + lenLower;
  const dx = target.x - root.x;
  const dy = target.y - root.y;
  const want = Math.hypot(dx, dy) || 1;
  const solved = solveTwoBone(root, target, lenUpper, lenLower, bendSide);
  let paw = solved.reached ? target : {
    x: root.x + (dx / want) * (total - 0.001),
    y: root.y + (dy / want) * (total - 0.001),
  };
  let knee = solved.joint;
  let bend = bendOf(root, knee, paw);
  if (Math.abs(bend) <= MAX_BEND && (Math.abs(bend) < 0.02 || Math.sign(bend) === bendSide)) {
    return { knee, paw, bend };
  }
  const ux = dx / want;
  const uy = dy / want;
  let lo = Math.min(dist(root, paw), total - 0.001);
  let hi = total - 0.001;
  for (let i = 0; i < 14; i++) {
    const mid = (lo + hi) / 2;
    const candidate = { x: root.x + ux * mid, y: root.y + uy * mid };
    const next = solveTwoBone(root, candidate, lenUpper, lenLower, bendSide);
    const ang = bendOf(root, next.joint, candidate);
    knee = next.joint;
    paw = candidate;
    bend = ang;
    if (Math.abs(ang) > MAX_BEND) lo = mid;
    else hi = mid;
  }
  return { knee, paw, bend };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}
