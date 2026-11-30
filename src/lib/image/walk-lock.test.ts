import { describe, expect, it } from "vitest";
import type { Frame } from "./animation";
import { dropDuplicateView, dropLightExtra, lockUpperBody, torsoDeviation, torsoWithinLimit } from "./walk-lock";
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

describe("walk body lock", () => {
  const reference = solid(40, 80, [[8, 0, 32, 80]]);

  it("rejects a torso that is much narrower than the reference", () => {
    const squashed = solid(40, 80, [[16, 0, 24, 44], [10, 44, 30, 80]]);
    const dev = torsoDeviation(reference, squashed);
    expect(dev).not.toBeNull();
    expect(torsoWithinLimit(dev)).toBe(false);
  });

  it("accepts the same torso with different legs", () => {
    const stepped = solid(48, 80, [[12, 0, 36, 44], [4, 44, 20, 80], [28, 50, 44, 80]]);
    expect(torsoWithinLimit(torsoDeviation(reference, stepped))).toBe(true);
  });

  it("pastes the reference torso and keeps the generated legs", async () => {
    const stepped = solid(40, 80, [[8, 0, 32, 44], [2, 44, 14, 80], [26, 50, 38, 80]], [10, 20, 200]);
    const [locked] = await lockUpperBody(reference, [stepped], false);
    // Upper body pixel is the reference orange, not the generated blue.
    const top = (4 * locked.width + 12) * 4;
    expect(locked.data[top]).toBe(200);
    expect(locked.data[top + 2]).toBe(30);
    // A leg pixel below the cut stays the generated colour.
    let blue = 0;
    for (let i = 0; i < locked.data.length; i += 4) if (locked.data[i + 2] === 200 && locked.data[i + 3] === 255) blue++;
    expect(blue).toBeGreaterThan(10);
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

  it("treats a side-view cat as the right-facing reference", () => {
    expect(referenceFacing("Fluffy cat, side view facing right")).toBe("right");
    expect(referenceFacing("a knight")).toBe("front");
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
