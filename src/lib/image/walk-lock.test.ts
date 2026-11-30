import { describe, expect, it } from "vitest";
import type { Frame } from "./animation";
import { dropDuplicateView, dropLightExtra, isSameProfile, matchCharacterHeight, mirrorFrame, withMirroredLeft } from "./walk-lock";
import { hasHorizontalSeam, quadrupedGaitAlternates } from "./walk-check";
import { downloadHref, safeDownloadName } from "../file-download";
import { referenceFacing } from "@/config/animations";

function solid(w: number, h: number, rects: [number, number, number, number][], colour: [number, number, number] = [200, 80, 30]): Frame {
  const data = Buffer.alloc(w * h * 4);
  for (const [x0, y0, x1, y1] of rects) {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = (y * w + x) * 4;
      data[i] = colour[0]; data[i + 1] = colour[1]; data[i + 2] = colour[2]; data[i + 3] = 255;
    }
  }
  return { data, width: w, height: h };
}

describe("walk gait and seam", () => {
  const body = [18, 4, 46, 28] as [number, number, number, number];

  it("accepts a side-view cycle whose contacts are wide and whose passing poses differ", () => {
    const frames = [
      solid(64, 40, [body, [2, 30, 12, 40], [52, 30, 62, 40]]),
      solid(64, 40, [body, [24, 30, 32, 40], [34, 32, 42, 40]]),
      solid(64, 40, [body, [6, 30, 16, 40], [46, 30, 58, 40]]),
      solid(64, 40, [body, [20, 32, 28, 40], [38, 30, 48, 40]]),
    ];
    expect(quadrupedGaitAlternates(frames)).toBe(true);
  });

  it("rejects a cycle that repeats one pose", () => {
    const pose = solid(64, 40, [body, [8, 30, 18, 40], [46, 30, 56, 40]]);
    expect(quadrupedGaitAlternates([pose, pose, pose, pose])).toBe(false);
  });

  it("rejects a hard horizontal colour cut and ignores a flat body", () => {
    const seamed = solid(40, 80, [[8, 0, 32, 40]], [200, 80, 30]);
    const legs = solid(40, 80, [[8, 40, 32, 80]], [10, 20, 200]);
    for (let i = 0; i < legs.data.length; i++) if (legs.data[i + 3]) seamed.data[i] = legs.data[i];
    expect(hasHorizontalSeam(seamed)).toBe(true);
    expect(hasHorizontalSeam(solid(40, 80, [[8, 0, 32, 80]]))).toBe(false);
  });
});

describe("direction repair", () => {
  it("drops one light extra and leaves five full bodies alone", () => {
    const body = solid(20, 40, [[2, 2, 18, 38]]);
    const speck = solid(20, 10, [[8, 2, 12, 8]]);
    expect(dropLightExtra([body, body, body, speck], 3)).toHaveLength(3);
    expect(dropLightExtra([body, body, body, body, body], 4)).toHaveLength(5);
  });

  it("drops a generated copy of the reference angle", () => {
    const side = solid(40, 20, [[0, 0, 40, 20]]);
    const front = solid(16, 20, [[0, 0, 16, 20]]);
    const back = solid(18, 20, [[0, 0, 18, 20]]);
    const extraSide = solid(40, 20, [[0, 0, 40, 20]]);
    const kept = dropDuplicateView([front, extraSide, back], side, 2);
    expect(kept).toHaveLength(2);
    expect(kept.map((f) => f.width)).toEqual([16, 18]);
  });

  it("does not accept a second side profile as the front view", () => {
    const side = solid(48, 24, [[0, 0, 48, 24]]);
    const anotherSide = solid(50, 26, [[0, 0, 50, 26]]);
    const front = solid(18, 28, [[0, 0, 18, 28]]);
    expect(isSameProfile(side, anotherSide)).toBe(true);
    expect(isSameProfile(side, front)).toBe(false);
  });

  it("scales every view to the reference character height", async () => {
    const tall = solid(20, 40, [[4, 0, 16, 40]]);
    const short = solid(16, 20, [[2, 0, 14, 20]]);
    const [a, b] = await matchCharacterHeight([tall, short], false, 40);
    expect(a.height).toBe(40);
    expect(b.height).toBe(40);
  });

  it("frame 4 is the horizontal mirror of frame 2", () => {
    const right = solid(8, 4, [[0, 0, 3, 4]], [9, 8, 7]);
    const sheet = [
      solid(8, 4, [[1, 0, 7, 4]]),
      right,
      solid(8, 4, [[2, 0, 6, 4]]),
      solid(8, 4, [[0, 0, 8, 4]], [255, 0, 0]),
    ];
    const out = withMirroredLeft(sheet);
    expect(Buffer.compare(out[3].data, mirrorFrame(out[1]).data)).toBe(0);
    const leftEdge = 0;
    const rightEdge = (8 - 1) * 4;
    expect(out[3].data[rightEdge]).toBe(right.data[leftEdge]);
    expect(out[3].data[leftEdge]).not.toBe(255);
  });

  it("treats a wide silhouette as a right-facing profile even without those words", () => {
    expect(referenceFacing("Fluffy cat, side view facing right")).toBe("right");
    expect(referenceFacing("a knight")).toBe("front");
    expect(referenceFacing("orange tabby", 1.45)).toBe("right");
  });
});

describe("gif download", () => {
  it("sends a cross-origin GIF through the same-origin download route", () => {
    const href = downloadHref("https://pub.example/a.gif", "walk.gif", "https://sprite-lab.com");
    expect(href.startsWith("/api/download?")).toBe(true);
    expect(decodeURIComponent(href)).toContain("walk.gif");
    expect(safeDownloadName("../etc/passwd")).toBe("passwd");
  });
});
