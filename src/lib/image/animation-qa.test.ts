import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { assembleAnimation, removeDetachedSpecks, type Frame } from "./animation";
import {
  assessAnimationFrames,
  contentBox,
  feetAnchor,
  multiSubjectIndexes,
  normalizeFrameScale,
  outputPaintedSize,
  outputPixelGrid,
  prepareAnimationReference,
  scaleModeFor,
  separatedSubjectCount,
} from "./animation-qa";

function paint(w: number, h: number, rects: [number, number, number, number][]): Frame {
  const data = Buffer.alloc(w * h * 4);
  for (const [x0, y0, x1, y1] of rects) {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = (y * w + x) * 4;
      data[i] = 200; data[i + 1] = 110; data[i + 2] = 40; data[i + 3] = 255;
    }
  }
  return { data, width: w, height: h };
}

describe("stray specks", () => {
  it("removes a dot cluster under the body and keeps a detached paw", () => {
    const w = 48, h = 70;
    const data = Buffer.alloc(w * h * 4);
    const fill = (x0: number, y0: number, x1: number, y1: number) => {
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const i = (y * w + x) * 4;
        data[i] = 200; data[i + 1] = 100; data[i + 2] = 40; data[i + 3] = 255;
      }
    };
    fill(12, 4, 36, 48);
    fill(0, 28, 4, 46);
    fill(22, 58, 25, 61);
    removeDetachedSpecks({ data, width: w, height: h });
    expect(data[(59 * w + 23) * 4 + 3]).toBe(0);
    expect(data[(36 * w + 1) * 4 + 3]).toBe(255);
    expect(data[(20 * w + 20) * 4 + 3]).toBe(255);
  });
});

describe("animation frame QA", () => {
  it("counts two separated figures and ignores a small tail", () => {
    const pair = paint(80, 50, [[2, 4, 28, 46], [50, 4, 76, 46]]);
    const one = paint(40, 50, [[4, 4, 36, 46]]);
    const tailed = paint(70, 50, [[4, 4, 36, 46], [40, 30, 66, 40]]);
    expect(separatedSubjectCount(pair)).toBe(2);
    expect(separatedSubjectCount(one)).toBe(1);
    expect(separatedSubjectCount(tailed)).toBe(1);
  });

  it("flags a fused second copy by width and ink, not a wider stride", () => {
    const pose = paint(40, 50, [[4, 4, 36, 46]]);
    const stride = paint(56, 50, [[2, 4, 54, 46]]);
    const fused = paint(90, 50, [[2, 4, 88, 46]]);
    expect(multiSubjectIndexes([pose, pose, stride, pose])).toEqual([]);
    expect(multiSubjectIndexes([pose, fused, pose, pose])).toEqual([1]);
  });

  it("rejects a short sheet and a scale jump, and allows a pounce to squash", () => {
    const tall = paint(30, 100, [[2, 0, 28, 100]]);
    const crouch = paint(30, 50, [[2, 0, 28, 50]]);
    expect(assessAnimationFrames([tall, tall, tall], 4, "locked").ok).toBe(false);
    expect(assessAnimationFrames([tall, crouch, tall], 3, "locked").reasons.join(" ")).toMatch(/scale/);
    expect(assessAnimationFrames([tall, crouch, tall], 3, "loose").ok).toBe(true);
    expect(scaleModeFor("pounce forward", "air")).toBe("loose");
    expect(scaleModeFor("walk cycle", "ground")).toBe("locked");
  });

  it("snaps a slight zoom onto one height and pins feet to one bottom-centre", async () => {
    // 4% taller and shifted — the jitter Alfonso was correcting in Photoshop.
    const standing = paint(80, 70, [[20, 10, 44, 60]]);
    const zoomed = paint(90, 80, [[40, 18, 66, 70]]);
    const norm = await normalizeFrameScale([standing, zoomed], false);
    const hs = norm.map((f) => contentBox(f)?.h);
    expect(Math.abs((hs[0] ?? 0) - (hs[1] ?? 0))).toBeLessThanOrEqual(1);
    const anim = await assembleAnimation(norm, { pixel: false, anchor: "ground", frameSize: 120 });
    const { data, info } = await sharp(anim.sheetPng).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const measure = (index: number) => {
      const x0 = index * anim.frameWidth;
      let top = info.height;
      let bottom = -1;
      for (let y = 0; y < info.height; y++) {
        for (let x = x0; x < x0 + anim.frameWidth; x++) {
          if (data[(y * info.width + x) * 4 + 3] < 128) continue;
          if (y < top) top = y;
          if (y > bottom) bottom = y;
        }
      }
      const h = bottom - top + 1;
      const yCut = top + Math.max(1, Math.round(h * 0.58));
      const torso: number[] = [];
      for (let y = top; y < yCut; y++) {
        for (let x = x0; x < x0 + anim.frameWidth; x++) {
          if (data[(y * info.width + x) * 4 + 3] >= 128) torso.push(x - x0);
        }
      }
      torso.sort((p, q) => p - q);
      return { bottom, h, ax: torso[Math.floor(torso.length / 2)] ?? 0 };
    };
    const a = measure(0);
    const b = measure(1);
    expect(Math.abs(a.h - b.h)).toBeLessThanOrEqual(1);
    expect(a.bottom).toBe(b.bottom);
    expect(Math.abs(a.ax - b.ax)).toBeLessThanOrEqual(1);
    // A forward paw below the torso does not move the anchor.
    const planted = paint(60, 50, [[20, 4, 40, 48]]);
    const stride = paint(60, 50, [[20, 4, 40, 48], [42, 40, 56, 48]]);
    expect(Math.abs(feetAnchor(planted).ax - feetAnchor(stride).ax)).toBeLessThanOrEqual(1);
    expect(feetAnchor(planted).ay).toBe(feetAnchor(stride).ay);
  });

  it("pulls close frames onto one height and lines their feet up at the source size", async () => {
    const tall = paint(40, 80, [[0, 0, 40, 80]]);
    const short = paint(32, 64, [[0, 0, 32, 64]]);
    const norm = await normalizeFrameScale([tall, short], false);
    expect(norm.map((f) => contentBox(f)?.h)).toEqual([80, 80]);
    const anim = await assembleAnimation(norm, { pixel: false, anchor: "ground", minFrameHeight: 128 });
    expect(anim.frameHeight).toBeGreaterThanOrEqual(128);
    expect(anim.frameCount).toBe(2);
    const { data, info } = await sharp(anim.sheetPng).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const lowest = (index: number) => {
      let y1 = -1;
      for (let y = 0; y < info.height; y++) {
        for (let x = index * anim.frameWidth; x < (index + 1) * anim.frameWidth; x++) {
          if (data[(y * info.width + x) * 4 + 3] >= 128) y1 = y;
        }
      }
      return y1;
    };
    expect(lowest(0)).toBe(lowest(1));
    expect(lowest(0)).toBeGreaterThan(0);
  });

  it("never delivers a frame shorter than the source", () => {
    expect(outputPaintedSize(900, 900, 512)).toEqual({ frameW: 512, frameH: 512 });
    expect(outputPixelGrid(900, 900, 512).frameH).toBeGreaterThanOrEqual(512);
    expect(outputPixelGrid(2048, 2048, 512).frameH).toBe(512);
    const grown = outputPixelGrid(200, 180, 512);
    expect(grown.frameH).toBeGreaterThanOrEqual(512);
    expect(grown.frameH % grown.sampleH).toBe(0);
  });

  it("keeps a 512 upload at 512 and does not shrink a larger one", async () => {
    const small = await sharp({ create: { width: 64, height: 40, channels: 3, background: "#cc7722" } }).png().toBuffer();
    const big = await sharp({ create: { width: 800, height: 640, channels: 3, background: "#cc7722" } }).png().toBuffer();
    expect((await prepareAnimationReference(small, true)).frameHeight).toBe(512);
    expect((await prepareAnimationReference(big, false)).frameHeight).toBe(640);
  });
});
