import { describe, expect, it } from "vitest";
import { addedParts, chooseCycle, greenRimCount, isSideView, keyAndClean, keyPixelCount, removeInteriorKey, sourcePalette, type Rgba } from "./postprocess";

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
  it("recolours an enclosed chroma blob and clears green that touches the outside", () => {
    const frame = blank(20, 20);
    paint(frame, 2, 2, 17, 17, [90, 92, 96]);
    paint(frame, 8, 8, 11, 11, [40, 220, 50]);
    paint(frame, 2, 2, 5, 2, [30, 200, 40]);
    const cleaned = removeInteriorKey(frame);
    expect(keyPixelCount(cleaned)).toBe(0);
    const inside = (9 * 20 + 9) * 4;
    expect(cleaned.data[inside + 3]).toBe(255);
    expect(cleaned.data[inside + 1]).toBeLessThan(cleaned.data[inside] + 20);
    expect(cleaned.data[(2 * 20 + 2) * 4 + 3]).toBe(0);
  });

  it("recolours pale anti-aliased key green that is not in the source palette", () => {
    const frame = blank(16, 16);
    paint(frame, 2, 2, 13, 13, [120, 122, 118]);
    const pales: Array<[number, number, number]> = [[129, 198, 133], [149, 224, 148], [144, 217, 153], [118, 184, 116]];
    pales.forEach((color, i) => paint(frame, 6, 4 + i, 8, 4 + i, color));
    const cleaned = removeInteriorKey(frame);
    expect(keyPixelCount(cleaned)).toBe(0);
    for (let i = 0; i < pales.length; i++) {
      const p = ((4 + i) * 16 + 7) * 4;
      expect(cleaned.data[p + 3]).toBe(255);
      expect(cleaned.data[p + 1]).toBeLessThan(cleaned.data[p] + 24);
    }
  });

  it("keeps a green that already belongs to the source sprite", () => {
    const source = blank(10, 10);
    paint(source, 1, 1, 8, 8, [40, 160, 50]);
    const palette = sourcePalette(source);
    const frame = blank(12, 12);
    paint(frame, 2, 2, 9, 9, [40, 160, 50]);
    const cleaned = removeInteriorKey(frame, palette);
    expect(keyPixelCount(cleaned, palette)).toBe(0);
    expect(cleaned.data[(5 * 12 + 5) * 4 + 1]).toBe(160);
  });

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
