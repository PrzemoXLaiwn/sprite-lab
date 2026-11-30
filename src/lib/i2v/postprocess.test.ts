import { describe, expect, it } from "vitest";
import { addedParts, chooseCycle, greenRimCount, isSideView, keyAndClean, type Rgba } from "./postprocess";

function blank(w: number, h: number, fill: [number, number, number, number] = [0, 0, 0, 0]): Rgba {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = fill[0]; data[i + 1] = fill[1]; data[i + 2] = fill[2]; data[i + 3] = fill[3];
  }
  return { data, width: w, height: h };
}

function paint(frame: Rgba, x0: number, y0: number, x1: number, y1: number, color: [number, number, number]) {
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const p = (y * frame.width + x) * 4;
    frame.data[p] = color[0]; frame.data[p + 1] = color[1]; frame.data[p + 2] = color[2]; frame.data[p + 3] = 255;
  }
}

describe("i2v walk post-process", () => {
  it("removes a green rim and leaves the body", () => {
    const frame = blank(12, 12);
    paint(frame, 2, 2, 8, 9, [40, 40, 80]);
    paint(frame, 1, 2, 1, 9, [0, 255, 0]);
    const cleaned = keyAndClean(frame);
    expect(greenRimCount(cleaned)).toBe(0);
    expect(cleaned.data[(5 * 12 + 5) * 4 + 3]).toBe(255);
  });

  it("treats a centred figure as front view and an offset head as side view", () => {
    const front = blank(40, 60);
    paint(front, 14, 4, 26, 16, [20, 20, 20]);
    paint(front, 10, 18, 30, 55, [20, 20, 20]);
    expect(isSideView(front)).toBe(false);
    const side = blank(70, 40);
    paint(side, 40, 4, 62, 14, [20, 20, 20]);
    paint(side, 8, 16, 60, 36, [20, 20, 20]);
    expect(isSideView(side)).toBe(true);
  });

  it("lists a shape the profile added and stays quiet when nothing was added", () => {
    const source = blank(48, 48);
    paint(source, 0, 0, 0, 0, [30, 30, 30]);
    paint(source, 47, 47, 47, 47, [30, 30, 30]);
    paint(source, 16, 8, 32, 40, [30, 30, 30]);
    expect(addedParts(source, source)).toEqual([]);
    const profile = blank(48, 48);
    paint(profile, 0, 0, 0, 0, [30, 30, 30]);
    paint(profile, 47, 47, 47, 47, [30, 30, 30]);
    paint(profile, 16, 8, 32, 40, [30, 30, 30]);
    paint(profile, 36, 18, 46, 22, [80, 80, 80]);
    const added = addedParts(source, profile);
    expect(added.length).toBeGreaterThan(0);
    expect(added.some((p) => /weapon|front|extra/i.test(p.name))).toBe(true);
  });

  it("keeps one continuous cycle and rejects a clip whose feet never separate", () => {
    const still = Array.from({ length: 12 }, () => {
      const f = blank(30, 40);
      paint(f, 8, 4, 20, 36, [10, 10, 10]);
      return f;
    });
    expect(chooseCycle(still).found).toBe(false);
    const walking = Array.from({ length: 24 }, (_, i) => {
      const f = blank(48, 40);
      paint(f, 18, 2, 28, 18, [10, 10, 10]);
      const phase = i % 12;
      const spread = phase < 6 ? phase * 2 : (11 - phase) * 2;
      paint(f, 14 - spread, 28, 20, 37, [10, 10, 10]);
      paint(f, 26, 28, 32 + spread, 37, [10, 10, 10]);
      return f;
    });
    const cycle = chooseCycle(walking);
    expect(cycle.found).toBe(true);
    expect(cycle.indices.length).toBeGreaterThanOrEqual(6);
    for (let i = 1; i < cycle.indices.length; i++) {
      expect(Math.abs(cycle.indices[i] - cycle.indices[i - 1])).toBeLessThanOrEqual(2);
    }
  });
});
