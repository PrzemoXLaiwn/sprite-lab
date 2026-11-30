import { describe, expect, it } from "vitest";
import type { Frame } from "./animation";
import { clearFrameHalo, countResidualHalo, haloWithinLimit, paletteFrom, type SourcePalette } from "./halo";

function frame(w: number, h: number, fill: [number, number, number, number] = [0, 0, 0, 0]): Frame & {
  rect: (x0: number, y0: number, x1: number, y1: number, c: [number, number, number, number]) => void;
} {
  const data = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = fill[0]; data[i * 4 + 1] = fill[1]; data[i * 4 + 2] = fill[2]; data[i * 4 + 3] = fill[3];
  }
  const rect = (x0: number, y0: number, x1: number, y1: number, c: [number, number, number, number]) => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = (y * w + x) * 4;
      data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = c[3];
    }
  };
  return { data, width: w, height: h, rect };
}

const pixel = (raw: Frame, x: number, y: number) => {
  const i = (y * raw.width + x) * 4;
  return [raw.data[i], raw.data[i + 1], raw.data[i + 2], raw.data[i + 3]];
};

/** A brown cat: no white in the palette, so a white gap is background. */
function catPalette(): SourcePalette {
  const src = frame(8, 8, [90, 50, 30, 255]);
  return paletteFrom(src);
}

describe("animation halo", () => {
  it("clears a white gap between the legs that the source sprite does not contain", () => {
    const cat = catPalette();
    const img = frame(24, 20);
    img.rect(4, 2, 20, 10, [90, 50, 30, 255]);
    img.rect(4, 10, 9, 18, [90, 50, 30, 255]);
    img.rect(15, 10, 20, 18, [90, 50, 30, 255]);
    img.rect(9, 18, 15, 19, [90, 50, 30, 255]);
    img.rect(9, 10, 15, 18, [252, 252, 252, 255]);
    const out = clearFrameHalo(img, cat, true);
    expect(pixel(out, 11, 14)[3]).toBe(0);
    expect(pixel(out, 6, 14)[3]).toBe(255);
    expect(pixel(out, 6, 14).slice(0, 3)).toEqual([90, 50, 30]);
    expect(haloWithinLimit(countResidualHalo(out, cat))).toBe(true);
  });

  it("recolours a light rim and a green fringe to the body", () => {
    const cat = catPalette();
    const img = frame(20, 20);
    img.rect(4, 4, 16, 16, [90, 50, 30, 255]);
    img.rect(3, 3, 17, 4, [245, 245, 245, 255]);
    img.rect(3, 16, 17, 17, [245, 245, 245, 255]);
    img.rect(3, 3, 4, 17, [180, 230, 170, 255]);
    img.rect(16, 3, 17, 17, [245, 245, 245, 255]);
    const out = clearFrameHalo(img, cat, true);
    expect(pixel(out, 8, 3).slice(0, 3)).toEqual([90, 50, 30]);
    expect(pixel(out, 3, 8).slice(0, 3)).toEqual([90, 50, 30]);
    expect(pixel(out, 8, 3)[3]).toBe(255);
    const count = countResidualHalo(out, cat);
    expect(count.green).toBe(0);
    expect(count.light).toBeLessThanOrEqual(4);
  });

  it("keeps a white shirt whose colour is in the source sprite", () => {
    const shirt = frame(16, 16, [248, 248, 248, 255]);
    const palette = paletteFrom(shirt);
    const img = frame(20, 24);
    img.rect(2, 2, 18, 22, [250, 250, 250, 255]);
    const out = clearFrameHalo(img, palette, true);
    expect(pixel(out, 10, 12)).toEqual([250, 250, 250, 255]);
    expect(pixel(out, 2, 8)).toEqual([250, 250, 250, 255]);
    expect(countResidualHalo(out, palette)).toEqual({ green: 0, light: 0 });
  });
});
