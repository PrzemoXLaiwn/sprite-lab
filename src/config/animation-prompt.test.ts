import { describe, expect, it } from "vitest";
import { buildAnimationPrompt, buildCharacterTurnaroundPrompt, buildInbetweenPrompt, buildWalkCyclePrompt, directionSheetForMotion, gamePresetsFor, pouncePoses, walkCyclePoses } from "./animations";

describe("animation prompt scale lock", () => {
  it("tells the model to keep one height and not slide the body", () => {
    const p = buildAnimationPrompt({
      motion: "walk cycle in place",
      pixel: true,
      subject: "a knight",
      cols: 2,
      rows: 2,
      frames: ["contact", "passing", "contact", "passing"],
    });
    expect(p).toMatch(/Scale lock/);
    expect(p).toMatch(/same in every frame/);
    expect(p).toMatch(/Do not zoom, crop, or slide the body/);
    expect(p).toMatch(/Exactly one character in each pose/);
  });

  it("spells out a quadruped walk and a pounce", () => {
    const walk = buildAnimationPrompt({
      motion: "Walk cycle in place",
      pixel: false,
      subject: "orange tabby cat",
      cols: 3,
      rows: 2,
      frames: ["a", "b", "c", "d", "e", "f"],
      bodyType: "quadruped",
    });
    expect(walk).toMatch(/Diagonal pairs alternate/);
    expect(walkCyclePoses(4, "quadruped", "side").map((p) => p.split(".")[0])).toEqual(["Contact, diagonal A", "Passing, diagonal A", "Contact, diagonal B", "Passing, diagonal B"]);
    expect(walkCyclePoses(6, "quadruped", "side")[4]).toMatch(/right lead/);
    expect(pouncePoses(4).map((p) => p.split(".")[0])).toEqual(["Crouch", "Launch", "Leap", "Land"]);
    const pounce = buildAnimationPrompt({
      motion: "pounce on a toy",
      pixel: false,
      subject: "orange tabby cat",
      cols: 3,
      rows: 2,
      frames: ["a", "b", "c", "d", "e", "f"],
    });
    expect(pounce).toMatch(/Pounce, one animal only/);
    expect(pounce).not.toMatch(/previous sheet was rejected/);
  });

  it("puts walk and attack on the first screen, and leaves turnaround to the directions card", () => {
    expect(gamePresetsFor("CREATURES").map((p) => p.id)).toEqual(["idle", "walk", "run", "attack", "jump", "hurt", "death"]);
    expect(gamePresetsFor("CREATURES").find((p) => p.id === "walk")?.label).toBe("Walk");
    expect(gamePresetsFor("WEAPONS")).toEqual([]);
  });

  it("routes a turnaround suggestion to the direction sheet", () => {
    expect(directionSheetForMotion("Turnaround", "Standing views from the front, side and back")).toBe("rotate4");
    expect(directionSheetForMotion("Turnaround", "eight directions")).toBe("rotate8");
    expect(directionSheetForMotion("Walk", "walk cycle in place")).toBeNull();
    expect(directionSheetForMotion("Pounce", "crouch and pounce")).toBeNull();
  });

  it("redraws a walk with one animal and a quadruped gait", () => {
    const p = buildWalkCyclePrompt({ pixel: false, subject: "tabby cat", view: "side", frames: 6, cols: 3, rows: 2, body: "quadruped" });
    expect(p).toMatch(/Exactly one character per pose/);
    expect(p).toMatch(/Contact, left lead/);
    expect(p).toMatch(/Do not rotate the character to face the camera/);
    expect(p).toMatch(/6 poses/);
  });

  it("describes a turnaround as four standing views, not a spin", () => {
    const p = buildCharacterTurnaroundPrompt({ pixel: false, subject: "orange tabby cat" });
    expect(p).toMatch(/NOT an animation and NOT a spin/);
    expect(p).toMatch(/three-quarter view/);
    expect(p).toMatch(/pure right side profile/);
    expect(p).toMatch(/View 4: back/);
    expect(p).toMatch(/do not draw in-between angles of a turn/);
  });

  it("asks in-betweens not to zoom", () => {
    const p = buildInbetweenPrompt({ count: 4, cols: 2, rows: 2, pixel: true, subject: "a knight", loop: true });
    expect(p).toMatch(/Do not zoom or crop/);
  });
});
