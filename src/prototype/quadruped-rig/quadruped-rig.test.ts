import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { anatomicalBend, bendOf, contactLeg, legSample, MAX_BEND, poseWalk, solveTwoBone } from "./gait";
import { animateQuadruped } from "./pipeline";
import { applyOverride, proposeRig } from "./propose";
import { blitRotated, empty, loadRgba, opaqueBounds, opaqueCount } from "./raster";
import { segmentSprite } from "./segment";
import { LABEL_TAIL, readSilhouette } from "./silhouette";
import { FOOTFALL_OFFSET, JOINT_NAMES, LEGS, LEG_IDS, WALK_FRAME_COUNT, type JointName, type LegId, type QuadrupedRig, type Vec } from "./types";

function meanLuma(image: { width: number; height: number; data: Buffer }): number {
  let sum = 0;
  let n = 0;
  for (let i = 0; i < image.data.length; i += 4) {
    if (image.data[i + 3] < 24) continue;
    sum += image.data[i] * 0.3 + image.data[i + 1] * 0.5 + image.data[i + 2] * 0.2;
    n++;
  }
  return n ? sum / n : 0;
}

function joint(x: number, y: number): Vec {
  return { x, y };
}

/** Standing cat with enough leg slack to plant and stride. */
function syntheticRig(facing: "left" | "right" = "right"): QuadrupedRig {
  const flip = (x: number) => (facing === "right" ? x : 200 - x);
  const joints = {} as Record<JointName, Vec>;
  const set = (name: JointName, x: number, y: number) => {
    joints[name] = joint(flip(x), y);
  };
  set("pelvis", 78, 78);
  set("chest", 124, 76);
  set("neck", 148, 52);
  set("head", 168, 40);
  set("tailBase", 64, 76);
  set("tailMid", 40, 58);
  set("tailTip", 22, 36);
  // Vertical hip-to-ground is 56. Upper 36 + lower 34 = 70, so the paw can
  // leave the hip's column without stretching.
  set("blHip", 84, 94);
  set("blKnee", 98, 122);
  set("blPaw", 86, 150);
  set("brHip", 76, 96);
  set("brKnee", 90, 124);
  set("brPaw", 74, 150);
  set("flShoulder", 132, 92);
  set("flElbow", 118, 120);
  set("flPaw", 134, 150);
  set("frShoulder", 122, 94);
  set("frElbow", 108, 122);
  set("frPaw", 120, 150);
  return { width: 200, height: 180, facing, groundY: 150, joints };
}

describe("quadruped walk cycle", () => {
  it("is an eight-frame lateral sequence: back-left, front-left, back-right, front-right", () => {
    expect(WALK_FRAME_COUNT).toBe(8);
    const poses = poseWalk(syntheticRig());
    expect(poses).toHaveLength(8);
    expect(poses.map((pose) => pose.contact)).toEqual(["bl", "bl", "fl", "fl", "br", "br", "fr", "fr"]);
    for (const frame of [0, 2, 4, 6]) {
      expect(contactLeg(frame)).toBe(poses[frame].contact);
      expect(poses[frame].legs[poses[frame].contact].lift).toBe(0);
      expect(poses[frame].legs[poses[frame].contact].pose).toBe("contact");
    }
    // Each strike is two frames after the previous foot, not a diagonal pair.
    expect(legSample(0, "bl").pose).toBe("contact");
    expect(legSample(2, "fl").pose).toBe("contact");
    expect(legSample(4, "br").pose).toBe("contact");
    expect(legSample(6, "fr").pose).toBe("contact");
    expect(legSample(0, "fl").lift).toBeGreaterThan(0);
  });

  it("plants stance paws on the ground and does not reverse them while they are down", () => {
    for (const facing of ["right", "left"] as const) {
      const rig = syntheticRig(facing);
      const poses = poseWalk(rig);
      const dir = facing === "right" ? -1 : 1;
      for (const id of LEG_IDS) {
        const phase = (frame: number) => (frame + FOOTFALL_OFFSET[id]) % 8;
        const planted = poses.filter((pose) => pose.legs[id].lift === 0).sort((a, b) => phase(a.index) - phase(b.index));
        expect(planted.length).toBeGreaterThanOrEqual(4);
        for (const pose of planted) {
          expect(Math.abs(pose.legs[id].paw.y - rig.groundY)).toBeLessThan(1.5);
        }
        for (let i = 1; i < planted.length; i++) {
          const step = (planted[i].legs[id].paw.x - planted[i - 1].legs[id].paw.x) * dir;
          expect(step).toBeGreaterThan(0);
        }
      }
    }
  });

  it("bends knees forward and elbows backward, and never past the limit", () => {
    const root = { x: 0, y: 0 };
    const target = { x: 0, y: 100 };
    expect(solveTwoBone(root, target, 60, 50, -1).joint.x).toBeGreaterThan(0);
    expect(solveTwoBone(root, target, 60, 50, 1).joint.x).toBeLessThan(0);
    expect(anatomicalBend("hind", "right")).toBe(-1);
    expect(anatomicalBend("front", "right")).toBe(1);
    expect(anatomicalBend("hind", "left")).toBe(1);
    expect(anatomicalBend("front", "left")).toBe(-1);

    for (const facing of ["right", "left"] as const) {
      const poses = poseWalk(syntheticRig(facing));
      for (const pose of poses) {
        for (const id of LEG_IDS) {
          const leg = pose.legs[id];
          const side = anatomicalBend(LEGS[id].kind, facing);
          const bend = bendOf(leg.hip, leg.knee, leg.paw);
          expect(Math.abs(bend)).toBeLessThanOrEqual(MAX_BEND + 1e-3);
          if (Math.abs(bend) > 0.05) expect(Math.sign(bend)).toBe(side);
        }
      }
    }
  });

  it("loops: frame 0 and the sample after the last frame are the same pose", () => {
    expect(legSample(0, "fl")).toEqual(legSample(8, "fl"));
    expect(legSample(0, "br")).toEqual(legSample(8, "br"));
    expect(contactLeg(0)).toBe(contactLeg(8));
  });
});

describe("nearest-neighbour blit", () => {
  it("copies a pixel exactly when the rotation is zero", () => {
    const src = empty(6, 6);
    const i = (2 * 6 + 3) * 4;
    src.data[i] = 10;
    src.data[i + 1] = 20;
    src.data[i + 2] = 30;
    src.data[i + 3] = 255;
    const dst = empty(6, 6);
    const stats = blitRotated(src, dst, { x: 0, y: 0 }, { x: 0, y: 0 }, 0);
    expect(dst.data[i]).toBe(10);
    expect(dst.data[i + 1]).toBe(20);
    expect(dst.data[i + 2]).toBe(30);
    expect(dst.data[i + 3]).toBe(255);
    expect(stats.clipped).toBe(0);
    expect(opaqueCount(dst)).toBe(1);
  });

  it("drops pixels that would land outside the canvas", () => {
    const src = empty(20, 20);
    for (let y = 4; y < 16; y++) {
      for (let x = 4; x < 16; x++) src.data[(y * 20 + x) * 4 + 3] = 255;
    }
    const dst = empty(8, 8);
    const stats = blitRotated(src, dst, { x: 10, y: 10 }, { x: 1, y: 1 }, 0.7);
    expect(dst.width).toBe(8);
    expect(dst.height).toBe(8);
    expect(dst.data.length).toBe(8 * 8 * 4);
    expect(stats.clipped).toBeGreaterThan(0);
  });
});

describe("cat fixture", () => {
  const fixture = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures/cat-frame1.png");

  it("proposes a right-facing quadruped and keeps every frame on the source canvas", async () => {
    const image = await loadRgba(fixture);
    expect(image.width).toBe(512);
    expect(image.height).toBe(512);
    const detected = proposeRig(image);
    expect(detected.facing).toBe("right");
    // Hind paws sit behind the front paws. A fused side view shares one
    // socket between the near and far leg of a pair.
    expect(detected.joints.blPaw.x).toBeLessThan(detected.joints.flPaw.x);
    expect(detected.joints.blHip.y).toBeLessThan(detected.joints.blPaw.y - 50);
    for (const name of JOINT_NAMES) {
      const p = detected.joints[name];
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThan(image.width);
      expect(p.y).toBeLessThan(image.height);
    }

    const walk = animateQuadruped(image);
    expect(walk.frames).toHaveLength(8);
    expect(walk.poses.map((pose) => pose.contact)).toEqual(["bl", "bl", "fl", "fl", "br", "br", "fr", "fr"]);
    for (const frame of walk.frames) {
      expect(frame.width).toBe(image.width);
      expect(frame.height).toBe(image.height);
      expect(frame.data.length).toBe(image.width * image.height * 4);
    }
    // The rig does not rescale the sprite. Opaque coverage stays in the same
    // ballpark: legs move, they are not redrawn at another size.
    const sourceCount = opaqueCount(image);
    for (const frame of walk.frames) {
      const count = opaqueCount(frame);
      expect(count).toBeGreaterThan(sourceCount * 0.7);
      expect(count).toBeLessThan(sourceCount * 1.35);
    }
    expect(walk.filled).toBeGreaterThan(0);
    // The whole leg swings: the paw travels, and a planted paw stays on the ground.
    const flX = walk.poses.map((pose) => pose.legs.fl.paw.x);
    const brX = walk.poses.map((pose) => pose.legs.br.paw.x);
    expect(Math.max(...flX) - Math.min(...flX)).toBeGreaterThan(24);
    expect(Math.max(...brX) - Math.min(...brX)).toBeGreaterThan(24);
    for (const pose of walk.poses) {
      expect(Math.abs(pose.bob)).toBeLessThanOrEqual(2);
      for (const id of LEG_IDS) {
        if (pose.legs[id].lift !== 0) continue;
        expect(Math.abs(pose.legs[id].paw.y - walk.rig.groundY)).toBeLessThan(1.25);
      }
    }
  });

  it("cuts the tail plume and four leg columns off the torso", async () => {
    const image = await loadRgba(fixture);
    const silhouette = readSilhouette(image);
    const counts = { tail: 0, bl: 0, br: 0, fl: 0, fr: 0 };
    for (const label of silhouette.labels) {
      if (label === LABEL_TAIL) counts.tail++;
      else if (label >= 2) counts[LEG_IDS[label - 2] as LegId]++;
    }
    expect(counts.tail).toBeGreaterThan(800);
    // The standing sprite fuses each pair into one column. That column is the
    // near leg's mesh, and it includes the thigh above the crotch.
    expect(counts.bl).toBeGreaterThan(500);
    expect(counts.fl).toBeGreaterThan(500);

    const parts = segmentSprite(image, silhouette.rig, silhouette.labels, silhouette.crotchY);
    expect(opaqueCount(parts.legs.bl.upper)).toBeGreaterThan(200);
    expect(opaqueCount(parts.legs.fl.upper)).toBeGreaterThan(200);
    expect(opaqueCount(parts.legs.br.upper)).toBeGreaterThan(80);
    expect(opaqueCount(parts.legs.fr.upper)).toBeGreaterThan(80);
    // Far legs are a darker, slimmer drawing, not the same pixels as the near legs.
    expect(parts.legs.br.upper).not.toBe(parts.legs.bl.upper);
    expect(meanLuma(parts.legs.br.upper)).toBeLessThan(meanLuma(parts.legs.bl.upper) * 0.85);
    expect(opaqueCount(parts.head)).toBeGreaterThan(400);
    const body = opaqueBounds(parts.body);
    expect(body).not.toBeNull();
    // Paws sit on the ground line. Once they're a layer, the torso ends above them.
    expect(body!.y1).toBeLessThan(image.height * 0.9);
  });

  it("honours a normalized joint override", async () => {
    const image = await loadRgba(fixture);
    const detected = proposeRig(image);
    const moved = detected.joints.head.x / image.width - 0.02;
    const walk = animateQuadruped(image, { joints: { head: { x: moved, y: detected.joints.head.y / image.height } } });
    expect(walk.rig.joints.head.x).toBeCloseTo(moved * image.width, 4);
    expect(walk.detected.joints.head.x).toBeCloseTo(detected.joints.head.x, 4);
    const again = applyOverride(detected, { facing: "left" });
    expect(again.facing).toBe("left");
    expect(again.joints.pelvis).toEqual(detected.joints.pelvis);
  });
});
