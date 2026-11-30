// =============================================================================
// Animation pipeline — plan → key frames → (optional) in-betweens → assemble
// =============================================================================
// Shared by /api/animate and the test scripts.
//   1. Claude plans a pose per key frame for this sprite's anatomy
//   2. the image model draws the key frames in a grid
//   3. smooth mode: the key frames go back to the model, which draws the pose
//      halfway between each neighbouring pair → twice the frames
//   4. everything is assembled on one anchor, pixel grid and palette
// Tiles (water, lava…) skip the planner and background removal: every grid
// cell is one full seamless frame.
// =============================================================================

import sharp from "sharp";
import { planAnimation, type AnimationPlan } from "@/lib/animation-planner";
import { generateAnimationGrid } from "@/lib/runware";
import {
  assembleAnimation,
  assembleTileAnimation,
  extractFrames,
  extractTileFrames,
  isSlicedFrame,
  interleave,
  referenceGrid,
  type AnimationResult,
  type Frame,
} from "@/lib/image/animation";
import {
  animationFrameOption,
  buildAnimationPrompt,
  buildInbetweenPrompt,
  buildTileAnimationPrompt,
  buildRotationPrompt,
  buildOtherViewsPrompt,
  buildWalkCyclePrompt,
  CARDINAL_VIEWS,
  referenceFacing,
  type CardinalView,
  buildWalkSetPrompt,
  buildWalkRowPrompt,
  pouncePoses,
  walkCyclePoses,
  type RotationOption,
  gridFor,
  type MotionAnchor,
} from "@/config/animations";
import {
  AnimationQualityError,
  assessAnimationFrames,
  framesMeasurable,
  multiSubjectIndexes,
  normalizeFrameScale,
  referenceContentAspect,
  scaleModeFor,
  type ScaleMode,
} from "@/lib/image/animation-qa";
import { hasHorizontalSeam, quadrupedGaitAlternates, walkRowFrozen, walkRowScore } from "@/lib/image/walk-check";
import { contentBox, cutoutFromWhite, dropDuplicateView, dropLightExtra, isSameProfile, matchCharacterHeight, placeCardinalViews, withMirroredLeft } from "@/lib/image/walk-lock";
import { dehaloFrames } from "@/lib/image/halo";
import { canSpend } from "@/lib/billing/ledger";
import {
  AnimationTimeBudgetError,
  canStartOptionalPass,
  canStartRequiredPass,
  workDeadline,
} from "@/lib/services/animation-budget";
import { PRICE } from "@/lib/billing/features";
import { makeI2vWalk } from "@/lib/i2v/walk";

/** List price of one image pass at this sheet size — for the per-operation cost cap. */
const passPrice = (size: number) => (size > 1024 ? PRICE.grid2048 : PRICE.grid1024);

export interface MakeAnimationInput {
  /** The sprite on white, 512px. */
  reference: Buffer;
  prompt: string;
  categoryId: string | null;
  motion: string;
  frames: number;
  smooth: boolean;
  pixel: boolean;
  anchor: MotionAnchor;
  /** One-shot motions (attack, hurt…) ease back instead of looping. */
  loop: boolean;
  /** Seamless tile: full-square frames, no background removal. */
  tile?: boolean;
  /** Debug: receives each raw grid the model returned (scripts only). */
  onGrid?: (stage: "keys" | "betweens" | "tile", image: Buffer) => void;
  /**
   * Epoch ms by which all image work must be done (see animation-budget.ts).
   * The route passes workDeadline(request start); defaults to one from now.
   */
  deadline?: number;
  /**
   * Height of the sprite the user uploaded. Delivered frames are at least this
   * tall (pixel art: whole-pixel scale only). Omit in tests that stub assembly.
   */
  sourceHeight?: number;
}

export interface MakeAnimationOutput {
  anim: AnimationResult;
  plan: AnimationPlan;
  prompt: string;
  cost: number;
  /** False when smooth was requested but the in-between pass didn't line up. */
  smoothed: boolean;
  /** A walk/run whose legs still barely move after one redraw (the caller refunds it). */
  stiffWalk?: boolean;
}

/**
 * The /api/animate route has maxDuration 300 s. Every image call is bounded by
 * one deadline from the start of the request, and a further call (redraw,
 * in-betweens) only starts while it can still finish — otherwise the function
 * is killed before credits are refunded (see animation-budget.ts).
 */
export async function makeAnimation(input: MakeAnimationInput): Promise<MakeAnimationOutput> {
  const deadline = input.deadline ?? workDeadline(Date.now());
  const option = animationFrameOption(input.frames);
  if (input.tile) return makeTileAnimation({ ...input, deadline });
  // A walk is a video of the character stepping, not a sheet of redrawn poses.
  if (isWalkMotion(input.motion)) {
    const walk = await makeI2vWalk({ reference: input.reference, prompt: input.prompt, deadline });
    return {
      anim: walk.anim,
      plan: { bodyType: "biped", subject: (input.prompt || "character").slice(0, 120), consistency: "same character and the same props", frames: [], planned: false },
      prompt: walk.prompt,
      cost: walk.cost,
      smoothed: false,
    };
  }

  const plan = await planAnimation({
    image: input.reference,
    prompt: input.prompt,
    categoryId: input.categoryId,
    motion: input.motion,
    frameCount: option.frames,
  });
  const quadruped = plan.bodyType === "quadruped" || /\b(cat|kitten|dog|wolf|fox|lion|tiger|horse|quadruped)\b/i.test(`${plan.subject} ${input.prompt}`);
  const gaitView = walkViewFor(input.prompt);
  // Canonical phases, not the planner's free-form sentences. The image model
  // was drawing a shuffle or a spin when the pose text was vague.
  const scripted = isWalkMotion(input.motion)
    ? walkCyclePoses(option.frames, quadruped ? "quadruped" : "biped", gaitView)
    : /\bpounce\b/i.test(input.motion)
      ? pouncePoses(option.frames)
      : null;
  const built = (strict: boolean) => buildAnimationPrompt({
    motion: input.motion,
    pixel: input.pixel,
    subject: plan.subject || input.prompt,
    cols: option.cols,
    rows: option.rows,
    frames: scripted ?? plan.frames,
    consistency: plan.consistency,
    bodyType: quadruped ? "quadruped" : plan.bodyType,
    strict,
  });
  let prompt = built(false);
  // Things that hover never stand on a baseline: keep their bob.
  // A pounce that stays pinned to the ground loses the leap.
  let anchor = input.anchor;
  if (anchor === "ground" && /\bpounce\b/i.test(input.motion)) anchor = "air";
  if (anchor === "ground" && (plan.bodyType === "floating" || plan.bodyType === "winged" || plan.bodyType === "aquatic" || plan.bodyType === "effect")) anchor = "air";
  if (anchor === "ground" && (plan.bodyType === "object" || plan.bodyType === "ui")) anchor = "center";
  const scale = scaleModeFor(input.motion, anchor);

  // Key poses. The model sometimes breaks the layout (merged or missing
  // poses, a drawn grid) — check the frames and redraw once before giving up.
  let cost = 0;
  let keys: Frame[] = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt === 0 && !canStartRequiredPass(deadline)) throw new AnimationTimeBudgetError("key frame");
    // A redraw only happens while it can still finish, and within the operation's cost cap
    if (attempt > 0 && !canStartOptionalPass(deadline, option.size)) break;
    if (attempt > 0 && !canSpend(passPrice(option.size))) break;
    let found: Frame[];
    try {
      const usePrompt = attempt > 0 ? built(true) : prompt;
      prompt = usePrompt;
      const keyGrid = await generateAnimationGrid({ prompt: usePrompt, reference: input.reference, size: option.size, deadline });
      cost += keyGrid.cost;
      input.onGrid?.("keys", keyGrid.image);
      found = fitFrames(await extractFrames(keyGrid.image, option.cols, option.rows), option.frames);
    } catch (err) {
      // A failed redraw must not throw away usable frames from the first try
      if (attempt === 0 || keys.length < 2) throw err;
      console.warn("[Animate] Redraw failed, keeping the first attempt:", err instanceof Error ? err.message : err);
      break;
    }
    if (frameScore(found, option.frames) > frameScore(keys, option.frames)) keys = found;
    if (posesAcceptable(keys, option.frames, scale)) break;
    console.warn(`[Animate] Key frames look wrong (${found.length}/${option.frames}) — attempt ${attempt + 1}`);
  }
  if (!posesAcceptable(keys, option.frames, scale)) {
    const qa = framesMeasurable(keys) ? assessAnimationFrames(keys, option.frames, scale) : null;
    throw new AnimationQualityError(qa?.reasons.join("; ") || `found ${keys.length} of ${option.frames} frames`);
  }
  const baseFps = option.frames >= 9 ? 12 : option.frames >= 6 ? 10 : 8;

  // Walks and runs where the legs barely move, or a quadruped cycle that
  // doesn't alternate diagonals: one redraw with the stride spelled out.
  // A horizontal seam (the rejected torso paste) is refused the same way.
  let stiffWalk = false;
  const walkView = isWalkMotion(input.motion) ? walkViewFor(input.prompt) : null;
  const walkUnusable = () => walkRowFrozen(keys, walkView!)
    || (quadruped && walkView === "side" && !quadrupedGaitAlternates(keys))
    || keys.some(hasHorizontalSeam);
  if (walkView && keys.length >= 3 && framesMeasurable(keys) && walkUnusable()) {
    stiffWalk = true;
    if (canStartOptionalPass(deadline, option.size) && canSpend(passPrice(option.size))) {
      try {
        console.warn(`[Animate] Stiff ${walkView} walk — redrawing the stride`);
        const grid = await generateAnimationGrid({
          prompt: buildWalkCyclePrompt({
            pixel: input.pixel,
            subject: plan.subject || input.prompt,
            view: walkView,
            frames: option.frames,
            cols: option.cols,
            rows: option.rows,
            body: quadruped ? "quadruped" : "biped",
          }),
          reference: await frameOnWhite(keys[0]),
          size: option.size,
          deadline,
        });
        cost += grid.cost;
        input.onGrid?.("keys", grid.image);
        const found = fitFrames(await extractFrames(grid.image, option.cols, option.rows), option.frames);
        if (posesAcceptable(found, option.frames, scale)) {
          const k = median(keys.map((f) => f.height)) / median(found.map((f) => f.height));
          const redrawn = await Promise.all(found.map((f) => scaleFrame(f, k, input.pixel)));
          const usable = (frames: Frame[]) => !walkRowFrozen(frames, walkView)
            && !(quadruped && walkView === "side" && !quadrupedGaitAlternates(frames))
            && !frames.some(hasHorizontalSeam);
          if (usable(redrawn) || walkRowScore(redrawn) > walkRowScore(keys)) keys = redrawn;
        }
      } catch (err) {
        console.warn("[Animate] Stride redraw failed:", err instanceof Error ? err.message : err);
      }
      stiffWalk = walkUnusable();
    }
    // A walk that still doesn't step, or still has a seam, is not delivered.
    if (stiffWalk) {
      const seam = keys.some(hasHorizontalSeam);
      throw new AnimationQualityError(seam ? "walk had a seam across the body" : "walk cycle did not move");
    }
  }

  const posed = await dehaloFrames(await poseFrames(keys, input.pixel, scale), input.reference, input.pixel);
  const sizeOpts = deliverySize(input.sourceHeight);

  if (!input.smooth) {
    const anim = await assembleAnimation(posed, { pixel: input.pixel, ...sizeOpts, fps: baseFps, anchor });
    return { anim, plan, prompt, cost, smoothed: false, stiffWalk };
  }

  // Smooth: show the assembled key poses to the model, get the in-betweens
  const keyAnim = await assembleAnimation(posed, { pixel: input.pixel, ...sizeOpts, fps: baseFps, anchor });
  const layout = gridFor(keyAnim.frames.length);
  if (!canStartOptionalPass(deadline, layout.size)) {
    console.warn("[Animate] Smoothing skipped: out of time");
    return { anim: keyAnim, plan, prompt, cost, smoothed: false, stiffWalk };
  }
  if (!canSpend(passPrice(layout.size))) {
    console.warn("[Animate] Smoothing skipped: operation cost cap reached");
    return { anim: keyAnim, plan, prompt, cost, smoothed: false, stiffWalk };
  }
  // Like the key poses, the in-between sheet gets one redraw when the first
  // doesn't line up (measured Oct 2026: 6 of 26 smooth animations on paid
  // plans fell back to key frames, every time after a single rejected sheet)
  const betweenPrompt = buildInbetweenPrompt({
    count: keyAnim.frames.length,
    cols: layout.cols,
    rows: layout.rows,
    pixel: input.pixel,
    subject: plan.subject || input.prompt,
    loop: input.loop,
  });
  let sheet: Buffer;
  try {
    sheet = await referenceGrid(keyAnim.frames, layout.cols, layout.rows, 1024);
  } catch (err) {
    console.warn("[Animate] Smoothing skipped:", err instanceof Error ? err.message : err);
    return { anim: keyAnim, plan, prompt, cost, smoothed: false, stiffWalk };
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0 && !(canStartOptionalPass(deadline, layout.size) && canSpend(passPrice(layout.size)))) {
      console.warn("[Animate] Smoothing skipped: no time or budget for a redraw");
      break;
    }
    try {
      const betweenGrid = await generateAnimationGrid({ prompt: betweenPrompt, reference: sheet, size: layout.size, deadline });
      cost += betweenGrid.cost;
      input.onGrid?.("betweens", betweenGrid.image);
      const betweens = fitFrames(await extractFrames(betweenGrid.image, layout.cols, layout.rows), keys.length);
      if (!posesAcceptable(betweens, keys.length, scale)) throw new Error(`in-betweens don't line up (${betweens.length}/${keys.length})`);
      const all = await dehaloFrames(await poseFrames(await interleave(keys, betweens), input.pixel, scale), input.reference, input.pixel);
      const anim = await assembleAnimation(all, { pixel: input.pixel, ...sizeOpts, fps: baseFps * 2, anchor });
      return { anim, plan, prompt, cost, smoothed: true, stiffWalk };
    } catch (err) {
      console.warn(`[Animate] Smoothing attempt ${attempt + 1} failed:`, err instanceof Error ? err.message : err);
    }
  }
  return { anim: keyAnim, plan, prompt, cost, smoothed: false, stiffWalk };
}

/**
 * Directional views (4 or 8) of the sprite in one pass. No planner: the
 * directions are the plan. Views share one ground line and scale.
 */
export async function makeRotation(input: { reference: Buffer; prompt: string; pixel: boolean; rotation: RotationOption; sourceHeight?: number; characterTurnaround?: boolean; onGrid?: MakeAnimationInput["onGrid"]; deadline?: number }): Promise<{ anim: AnimationResult; prompt: string; cost: number }> {
  const r = input.rotation;
  const deadline = input.deadline ?? workDeadline(Date.now());
  const aspect = r.kind === "views" ? await referenceContentAspect(input.reference) : 0;
  // 4 directions: the uploaded sprite already faces one way, so that view is
  // the original drawing. The model only draws the other three. A 4-across
  // sheet kept coming back as 5 figures (preview 15:00 UTC, request
  // 7wt6x-1796050818260-b8edc6b7abc7) and both retries repeated the count.
  const facing = referenceFacing(input.prompt, aspect);
  // Left is never drawn. It is the right profile flipped, so a model that
  // repeats the right side cannot land in frame 4. Preview 2c92d38 did that.
  const generatedViews: CardinalView[] = facing === "left"
    ? ["front", "back"]
    : CARDINAL_VIEWS.filter((v) => v !== facing && v !== "left");
  const refCutout = r.kind === "views" && r.directions === 4 ? await cutoutFromWhite(input.reference) : null;
  const basePrompt = refCutout
    ? buildOtherViewsPrompt({ pixel: input.pixel, subject: input.prompt, views: generatedViews, have: facing })
    : r.kind === "walk"
      ? buildWalkSetPrompt({ pixel: input.pixel, subject: input.prompt })
      : buildRotationPrompt({ directions: r.directions, cols: r.cols, rows: r.rows, pixel: input.pixel, subject: input.prompt });
  const sheetCols = refCutout ? generatedViews.length : r.cols;
  const sheetRows = refCutout ? 1 : r.rows;
  // Walk sets: the model draws front, right and back; left is the mirrored right row
  const expected = refCutout ? generatedViews.length : r.kind === "walk" ? r.cols * r.rows : r.frames;
  const frontSlot = generatedViews.indexOf("front");
  const acceptable = (frames: Frame[]) => {
    if (r.kind !== "views") return framesLookRight(frames, expected);
    // Front and back are generated without the side profile, so they will not
    // match a wide reference. Requiring that match rejected both passes on
    // e97f214 (2/2, "uneven size") for a sheet that was only those two views.
    const silhouetteRequired = !(refCutout && (facing === "right" || facing === "left"));
    if (!viewsLookRight(frames, expected, aspect, silhouetteRequired)) return false;
    if (framesMeasurable(frames) && multiSubjectIndexes(frames).length > 0) return false;
    // The front cell must not be a second copy of the side-view reference.
    if (refCutout && frontSlot >= 0 && frames[frontSlot] && isSameProfile(refCutout, frames[frontSlot])) return false;
    return true;
  };
  let cost = 0;
  let views: Frame[] = [];
  let prompt = basePrompt;
  let lastErr: unknown;
  // Preview, 30 Nov 2026: both retries kept the same wrong count (3, then 6).
  // The redraw has to say how many figures came back.
  let foundCount = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt === 0 && !canStartRequiredPass(deadline)) throw new AnimationTimeBudgetError("direction");
    if (attempt > 0 && !canStartOptionalPass(deadline, r.size)) break;
    if (attempt > 0 && !canSpend(passPrice(r.size))) break;
    // The identical prompt never salvaged a rotate8 sheet in production (0 of 6).
    // The redraw asks for fewer, smaller, more separated figures.
    if (attempt > 0 && refCutout) {
      prompt = buildOtherViewsPrompt({ pixel: input.pixel, subject: input.prompt, views: generatedViews, have: facing, strict: true, found: foundCount });
    } else if (attempt > 0 && r.kind === "views") {
      prompt = buildRotationPrompt({ directions: r.directions, cols: r.cols, rows: r.rows, pixel: input.pixel, subject: input.prompt, strict: true, found: foundCount });
    }
    let found: Frame[];
    try {
      const grid = await generateAnimationGrid({ prompt, reference: input.reference, size: r.size, deadline });
      cost += grid.cost;
      input.onGrid?.("keys", grid.image);
      found = r.kind === "views"
        ? await readDirectionFrames(grid.image, sheetCols, sheetRows, expected)
        : settleDirectionFrames(await extractFrames(grid.image, sheetCols, sheetRows), expected);
      if (refCutout && found.length !== expected) {
        let repaired = dropLightExtra(found, expected);
        if (repaired.length !== expected) repaired = dropDuplicateView(repaired.length > expected ? repaired : found, refCutout, expected);
        if (repaired.length === expected) found = repaired;
      }
    } catch (err) {
      lastErr = err;
      // A dropped connection on the first pass used to fail the job with no
      // second try (the catch rethrew whenever attempt === 0).
      if (attempt === 0 && isTransientProviderError(err)) {
        console.warn("[Rotate] Provider error, retrying once:", err instanceof Error ? err.message : err);
        continue;
      }
      // Keep a complete first attempt rather than failing the whole request
      if (attempt === 0 || views.length < expected) throw err;
      console.warn("[Rotate] Redraw failed, keeping the first attempt:", err instanceof Error ? err.message : err);
      break;
    }
    foundCount = found.length;
    if (attemptScore(found, expected, acceptable) > attemptScore(views, expected, acceptable)) views = found;
    if (acceptable(views)) break;
    console.warn(`[Rotate] Views look wrong (${found.length}/${expected}, ${viewRejectReason(found, expected)}) — attempt ${attempt + 1}`);
  }
  if (!acceptable(views)) {
    // No sheet at all: surface the provider error (timeout stays a timeout)
    if (views.length === 0 && lastErr) throw lastErr;
    if (views.length < expected) throw new Error(`only ${views.length} of ${expected} views found`);
    if (views.length > expected) throw new Error(`direction views: ${views.length} figures, wanted ${expected}`);
    // Never ship a direction sheet with a sliced or missing figure — fail and refund instead
    throw new Error("direction views came back broken (sliced or merged figures)");
  }
  if (refCutout) {
    const kept = dropLightExtra(views, generatedViews.length);
    if (kept.length !== generatedViews.length) throw new Error(`direction views: ${kept.length} figures, wanted ${generatedViews.length}`);
    const ordered = placeCardinalViews(facing, refCutout, generatedViews, kept);
    if (!ordered) throw new Error("direction views: no right profile");
    const refH = contentBox(refCutout)?.h;
    views = withMirroredLeft(await matchCharacterHeight(ordered, input.pixel, refH));
  } else if (r.kind === "views") {
    views = await normalizeViewHeights(views, input.pixel);
    if (framesMeasurable(views)) views = await normalizeFrameScale(views, input.pixel);
  }
  if (r.kind === "walk") {
    // Row redraws only while there's time left before the route's 300 s limit
    const fixed = canStartOptionalPass(deadline, 1024)
      ? await fixFrozenWalkRows(views, r.cols, { pixel: input.pixel, subject: input.prompt, deadline })
      : { views, cost: 0 };
    views = fixed.views;
    cost += fixed.cost;
    views = [...views, ...views.slice(r.cols, r.cols * 2).map(mirror)];
  }
  // Every view stands on the same ground line, centred (no body alignment —
  // a side view and a front view don't overlap)
  views = await dehaloFrames(views, input.reference, input.pixel);
  const anim = await assembleAnimation(views, {
    pixel: input.pixel,
    ...deliverySize(input.sourceHeight),
    fps: r.kind === "walk" ? 6 : 2,
    anchor: "ground",
    alignBodies: false,
  });
  // Walk sets: the classic RPG layout — one row per direction
  if (r.kind === "walk") anim.sheetPng = await gridSheet(anim.frames, r.cols, anim.frameWidth, anim.frameHeight);
  return { anim, prompt, cost };
}

const WALK_VIEWS = ["front", "side", "back"] as const;

/**
 * The model sometimes draws one row of a walk set as the same pose four times
 * (the character slides instead of stepping). Such rows are redrawn on their
 * own, from one of their frames, with every pose spelled out — in parallel,
 * one small (1024) pass each. A redraw is only used when it walks better.
 */
async function fixFrozenWalkRows(views: Frame[], cols: number, opts: { pixel: boolean; subject: string; deadline: number }): Promise<{ views: Frame[]; cost: number }> {
  const rows = WALK_VIEWS.map((view, r) => ({ view, r, frames: views.slice(r * cols, r * cols + cols) }));
  const allFrozen = rows.filter((row) => walkRowFrozen(row.frames, row.view));
  if (!allFrozen.length) return { views, cost: 0 };
  // Side rows first (a frozen side walk is the most visible); stop at the cost cap
  allFrozen.sort((a, b) => Number(b.view === "side") - Number(a.view === "side"));
  const frozen = allFrozen.filter((_, i) => canSpend(PRICE.grid1024 * (i + 1)));
  if (!frozen.length) return { views, cost: 0 };
  console.warn(`[Walk] Frozen rows: ${frozen.map((f) => f.view).join(", ")} — redrawing`);
  const out = [...views];
  let cost = 0;
  await Promise.all(frozen.map(async (row) => {
    try {
      const reference = await frameOnWhite(row.frames[0]);
      const grid = await generateAnimationGrid({ prompt: buildWalkRowPrompt({ pixel: opts.pixel, subject: opts.subject, view: row.view }), reference, size: 1024, deadline: opts.deadline });
      cost += grid.cost;
      const found = (await extractFrames(grid.image, 2, 2)).slice(0, cols);
      if (!framesLookRight(found, cols)) return;
      // The redraw comes from a smaller sheet: bring it to the row's size so
      // the figure doesn't shrink when the rows share one canvas
      const k = median(row.frames.map((f) => f.height)) / median(found.map((f) => f.height));
      const redrawn = await Promise.all(found.map((f) => scaleFrame(f, k, opts.pixel)));
      if (walkRowScore(redrawn) <= walkRowScore(row.frames)) return;
      out.splice(row.r * cols, cols, ...redrawn);
    } catch (err) {
      // Keep the original row — a stiff walk beats a failed request
      console.warn(`[Walk] Redraw of the ${row.view} row failed:`, err instanceof Error ? err.message : err);
    }
  }));
  return { views: out, cost };
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

async function scaleFrame(f: Frame, k: number, pixel: boolean): Promise<Frame> {
  if (Math.abs(k - 1) < 0.02) return f;
  const width = Math.max(1, Math.round(f.width * k)), height = Math.max(1, Math.round(f.height * k));
  const data = await sharp(f.data, { raw: { width: f.width, height: f.height, channels: 4 } })
    .resize(width, height, { kernel: pixel ? "nearest" : "lanczos3", fit: "fill" })
    .ensureAlpha()
    .raw()
    .toBuffer();
  return { data, width, height };
}

/** A cut-out frame centred on white, 512px — the reference for a row redraw. */
async function frameOnWhite(f: Frame): Promise<Buffer> {
  const side = Math.round(Math.max(f.width, f.height) * 1.25);
  return sharp(f.data, { raw: { width: f.width, height: f.height, channels: 4 } })
    .extend({
      left: Math.floor((side - f.width) / 2), right: Math.ceil((side - f.width) / 2),
      top: Math.floor((side - f.height) / 2), bottom: Math.ceil((side - f.height) / 2),
      background: { r: 255, g: 255, b: 255, alpha: 0 },
    })
    .flatten({ background: "#ffffff" })
    .resize(512, 512, { kernel: "nearest" })
    .png()
    .toBuffer();
}

/** Horizontal mirror of a cut-out frame (left-facing row from the right-facing one). */
function mirror(f: Frame): Frame {
  const out = Buffer.alloc(f.data.length);
  for (let y = 0; y < f.height; y++) {
    for (let x = 0; x < f.width; x++) {
      f.data.copy(out, (y * f.width + (f.width - 1 - x)) * 4, (y * f.width + x) * 4, (y * f.width + x) * 4 + 4);
    }
  }
  return { data: out, width: f.width, height: f.height };
}

async function gridSheet(frames: Buffer[], cols: number, w: number, h: number): Promise<Buffer> {
  const rows = Math.ceil(frames.length / cols);
  return sharp({ create: { width: w * cols, height: h * rows, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite(frames.map((input, i) => ({ input, left: (i % cols) * w, top: Math.floor(i / cols) * h })))
    .png({ compressionLevel: 9 })
    .toBuffer();
}

async function makeTileAnimation(input: MakeAnimationInput & { deadline: number }): Promise<MakeAnimationOutput> {
  // Tiles don't need a pose planner or in-betweens — the motion is a texture
  // loop (a smooth request is refunded by the caller via smoothed: false)
  const option = animationFrameOption(input.frames);
  const prompt = buildTileAnimationPrompt({
    motion: input.motion,
    pixel: input.pixel,
    subject: input.prompt,
    cols: option.cols,
    rows: option.rows,
  });
  if (!canStartRequiredPass(input.deadline)) throw new AnimationTimeBudgetError("tile");
  const grid = await generateAnimationGrid({ prompt, reference: input.reference, size: option.size, deadline: input.deadline });
  const frames = await extractTileFrames(grid.image, option.cols, option.rows);
  const anim = await assembleTileAnimation(frames, { pixel: input.pixel, frameSize: input.sourceHeight ?? 256, fps: option.frames >= 6 ? 10 : 8 });
  const plan: AnimationPlan = { bodyType: "tile", subject: input.prompt, consistency: "", frames: [], planned: false };
  return { anim, plan, prompt, cost: grid.cost, smoothed: false };
}

/**
 * Cut a direction sheet. A light-grey floor between figures survives the
 * default key (distance ~43 from white, tolerance 32) and welds the row into
 * one blob that the grid fallback then slices. A looser key is kept only when
 * it scores better, so a pale costume that gets eaten does not replace a
 * usable tight cut.
 */
async function readDirectionFrames(image: Buffer, cols: number, rows: number, expected: number): Promise<Frame[]> {
  const tight = settleDirectionFrames(await extractFrames(image, cols, rows), expected);
  if (viewsLookRight(tight, expected)) return tight;
  try {
    const loose = settleDirectionFrames(await extractFrames(image, cols, rows, { tolerance: 56 }), expected);
    if (attemptScore(loose, expected, (frames) => viewsLookRight(frames, expected)) > attemptScore(tight, expected, (frames) => viewsLookRight(frames, expected))) return loose;
  } catch (err) {
    console.warn("[Rotate] Looser background key failed:", err instanceof Error ? err.message : err);
  }
  return tight;
}

/**
 * More figures than directions (a direction drawn twice, mirrored copies,
 * extra angles) must not be trimmed to the first few: that shipped sheets
 * with three right sides and no back. Such a page counts as wrong — redraw,
 * and after the second try fail and refund rather than deliver it.
 */
function settleDirectionFrames(extracted: Frame[], expected: number): Frame[] {
  const fitted = fitFrames(extracted, expected);
  if (figureCount(extracted) > expected) return extracted;
  return fitted;
}

/** Timeouts and gateway errors are worth one more pass. A bad sheet is not an error of this kind. */
function isTransientProviderError(err: unknown): boolean {
  const msg = err instanceof Error ? `${err.name} ${err.message}` : String(err);
  return /AbortError|aborted|timed out|timeout|ECONNRESET|EAI_AGAIN|fetch failed|socket|ETIMEDOUT|\b429\b|\b502\b|\b503\b|\b504\b/i.test(msg);
}

function attemptScore(frames: Frame[], expected: number, ok: (frames: Frame[]) => boolean): number {
  if (frames.length === 0) return -Infinity;
  return (ok(frames) ? 100 : 0) - Math.abs(frames.length - expected);
}

/** Why a direction sheet was refused, for the log line. */
function viewRejectReason(frames: Frame[], expected: number): string {
  if (frames.length !== expected) return `${frames.length} figures, wanted ${expected}`;
  if (frames.some((f) => isSlicedFrame(f))) return "sliced figure";
  return "uneven size";
}

/**
 * Direction views, as opposed to a walk cycle. A side profile is much
 * narrower than the front view, so width is judged against the narrower half
 * of the set and only a real sliver (under a fifth of the wide views) fails.
 * A half figure is still rejected: too short, or a cut through solid pixels.
 */
export function viewsLookRight(frames: Frame[], expected: number, referenceAspect = 0, requireReferenceSilhouette = true): boolean {
  if (frames.length !== expected) return false;
  const sorted = (xs: number[]) => [...xs].sort((a, b) => a - b);
  const heights = sorted(frames.map((f) => f.height));
  const widths = sorted(frames.map((f) => f.width));
  // Two generated views (front and back) use the taller one with a looser
  // band. With two numbers the old "median" was the taller frame, so a back
  // view at 75% of the front was refused as uneven.
  const heightRef = heights.length === 2 ? heights[1] : heights[Math.floor(heights.length / 2)];
  const heightRatio = heights.length === 2 ? 0.55 : 0.8;
  const upperW = widths[Math.floor(widths.length / 2)];
  const lowerW = widths[Math.floor((widths.length - 1) / 2)];
  const sized = frames.every((f) => f.height >= heightRef * heightRatio && f.width >= upperW * 0.18 && f.width >= lowerW * 0.4 && f.width / Math.max(1, f.height) >= 0.2 && !isSlicedFrame(f));
  if (!sized) return false;
  // A full sheet whose every view is a thin torso does not match a wide
  // reference. Skipped when the side profile is the original sprite and is
  // not in this generated pair.
  if (!requireReferenceSilhouette || !(referenceAspect > 0.15)) return true;
  return frames.some((f) => {
    const aspect = f.width / Math.max(1, f.height);
    return aspect > referenceAspect * 0.5 && aspect < referenceAspect * 1.85;
  });
}

function deliverySize(sourceHeight: number | undefined): { frameSize?: number; minFrameHeight?: number } {
  return sourceHeight && sourceHeight > 0 ? { minFrameHeight: sourceHeight } : { frameSize: 256 };
}

/** Standing motions share one height. Attacks and jumps only lose the slight zoom, not a real crouch. */
async function poseFrames(frames: Frame[], pixel: boolean, scale: ScaleMode): Promise<Frame[]> {
  if (!framesMeasurable(frames)) return frames;
  return normalizeFrameScale(frames, pixel, scale);
}

function posesAcceptable(frames: Frame[], expected: number, scale: ScaleMode): boolean {
  if (!framesLookRight(frames, expected)) return false;
  if (!framesMeasurable(frames)) return true;
  return assessAnimationFrames(frames, expected, scale).ok;
}

/**
 * One ground line is not one scale: the model draws some directions smaller.
 * Match heights that are already close. A much shorter piece is left alone
 * (scaling it up would hide a bad cut).
 */
export async function normalizeViewHeights(frames: Frame[], pixel: boolean): Promise<Frame[]> {
  if (frames.length < 2) return frames;
  const med = median(frames.map((f) => f.height));
  if (med < 1) return frames;
  return Promise.all(frames.map((f) => {
    const k = med / Math.max(1, f.height);
    if (k < 1 / 1.4 || k > 1.4) return f;
    return scaleFrame(f, k, pixel);
  }));
}

/**
 * A usable set of poses: the expected number, and no broken piece among them
 * (a half body or a sliver from a bad cut is much narrower or shorter than
 * the rest). Crouches and wing-folds stay well above these limits.
 */
function framesLookRight(frames: Frame[], expected: number): boolean {
  if (frames.length !== expected) return false;
  const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  const mh = med(frames.map((f) => f.height)), mw = med(frames.map((f) => f.width));
  // …and no figure sliced in half by one of our cuts (a crate's straight edge is fine)
  return frames.every((f) => f.height >= mh * 0.5 && f.width >= mw * 0.35 && !isSlicedFrame(f));
}

/** Pieces heavy enough to be figures rather than detached effects (sparks, a breath of fire). */
function figureCount(frames: Frame[]): number {
  const mass = (f: Frame) => { let n = 0; for (let i = 3; i < f.data.length; i += 4) if (f.data[i] >= 128) n++; return n; };
  const masses = frames.map(mass);
  const typical = median(masses);
  return masses.filter((m) => m >= typical * 0.45).length;
}

/** For picking the better of two attempts. */
function frameScore(frames: Frame[], expected: number): number {
  // An empty list must lose to any attempt — an off-by-one attempt (also -1)
  // used to never replace it, so 7-of-6 poses ended as "too few frames"
  if (frames.length === 0) return -Infinity;
  return (framesLookRight(frames, expected) ? 100 : 0) - Math.abs(frames.length - expected);
}

/**
 * More pieces than poses: a detached effect (a splash, a spark) cut out as its
 * own frame, or one pose too many. Drop pieces much lighter than the typical
 * pose first; if none stand out, keep the first `expected` in reading order.
 */
export function fitFrames(frames: Frame[], expected: number): Frame[] {
  if (frames.length <= expected) return frames;
  const mass = (f: Frame) => { let n = 0; for (let i = 3; i < f.data.length; i += 4) if (f.data[i] >= 128) n++; return n; };
  const masses = frames.map(mass);
  const typical = median(masses);
  const order = masses.map((m, i) => ({ m, i })).sort((a, b) => a.m - b.m);
  const drop = new Set<number>();
  for (const { m, i } of order) {
    if (frames.length - drop.size <= expected) break;
    if (m < typical * 0.5) drop.add(i);
  }
  return frames.filter((_, i) => !drop.has(i)).slice(0, expected);
}

/** Walks and runs get the stride check. */
export function isWalkMotion(motion: string): boolean {
  return /\b(walk|walking|walks|run|running|runs|jog|jogging|march|marching|stride|sprint)\b/i.test(motion);
}

/** Side walks for side-view sprites, front walks otherwise (the default view is three-quarter front). */
function walkViewFor(prompt: string): "side" | "front" {
  return /\b(side[- ]?view|profile|facing (right|left)|platformer|side[- ]scroll)/i.test(prompt) ? "side" : "front";
}
