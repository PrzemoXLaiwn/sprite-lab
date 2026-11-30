// Direction sheets ask for one figure per direction in a single row (4) or two rows (8):
// a 2×2 request came back as 8-figure turnarounds with mirrored copies.
import { describe, expect, it } from "vitest";
import { buildRotationPrompt, ROTATIONS } from "./animations";

describe("buildRotationPrompt", () => {
  it("4 directions: one row, exactly four figures, no duplicates", () => {
    const r = ROTATIONS.find((x) => x.id === "rotate4")!;
    expect([r.cols, r.rows]).toEqual([4, 1]);
    const p = buildRotationPrompt({ directions: 4, cols: r.cols, rows: r.rows, pixel: true, subject: "a knight" });
    expect(p).toMatch(/ONE row of exactly 4 views/);
    expect(p).toMatch(/Exactly 4 figures on the page, each direction drawn once/);
    expect(p).toMatch(/never add mirrored copies/);
    expect(p).toMatch(/same individual/);
    expect(p).toMatch(/Scale lock/);
    expect(p).toMatch(/Do not zoom/);
    expect(p).toMatch(/paper-thin/);
    expect(p).not.toMatch(/previous sheet was rejected/);
    expect(p).not.toMatch(/Leave the last/);
  });

  it("redraw: smaller figures, one row, and an exact count", () => {
    const p = buildRotationPrompt({ directions: 4, cols: 4, rows: 1, pixel: true, subject: "a knight", strict: true });
    expect(p).toMatch(/previous sheet was rejected/);
    expect(p).toMatch(/One row only/);
    expect(p).toMatch(/There must be exactly 4/);
    expect(p).toMatch(/at most one eighth of the page width/);
  });

  it("redraw names the wrong figure count from the previous sheet", () => {
    const p = buildRotationPrompt({ directions: 4, cols: 4, rows: 1, pixel: true, subject: "a knight", strict: true, found: 6 });
    expect(p).toMatch(/had 6 separate figures/);
    expect(p).toMatch(/exactly 4/);
  });

  it("8 directions: two rows of four, nothing left empty", () => {
    const r = ROTATIONS.find((x) => x.id === "rotate8")!;
    expect([r.cols, r.rows]).toEqual([4, 2]);
    const p = buildRotationPrompt({ directions: 8, cols: r.cols, rows: r.rows, pixel: false, subject: "a knight" });
    expect(p).toMatch(/2 rows of 4 views/);
    expect(p).toMatch(/Exactly 8 figures/);
    expect(p).not.toMatch(/Leave the last/);
  });
});
