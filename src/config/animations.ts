// =============================================================================
// Animation presets — which motions make sense for which asset type.
// Shared by the /animate UI and /api/animate (client-safe).
// =============================================================================

/**
 * Frame-count options. Priced so Starter (£5 / 250 credits, 2p gross per
 * credit) returns at least 1.5× the reserved provider cost, and a full smooth
 * job still covers its spend cap on Studio. `smoothExtra` pays for the
 * in-between pass. Nov 2026: 4/6/9 frames were 7/11/12, smooth extra 5/7/7.
 * Live prices customers pay are these constants: 4 frames 11, 6 frames 15,
 * smooth 9 frames 23 (15+8), rig `RIG_CREDITS` 4. Do not change them here.
 */
export const ANIMATION_FRAME_OPTIONS = [
  { frames: 4, cols: 2, rows: 2, size: 1024, credits: 11, smoothExtra: 5, label: "4 frames", hint: "Classic retro loop" },
  { frames: 6, cols: 3, rows: 2, size: 2048, credits: 15, smoothExtra: 8, label: "6 frames", hint: "Smoother" },
  { frames: 9, cols: 3, rows: 3, size: 2048, credits: 15, smoothExtra: 8, label: "9 frames", hint: "Most detail" },
] as const;
export type AnimationFrameOption = (typeof ANIMATION_FRAME_OPTIONS)[number];

export const DEFAULT_ANIMATION_FRAMES = 4;

export function animationFrameOption(frames: number | null | undefined): AnimationFrameOption {
  return ANIMATION_FRAME_OPTIONS.find((o) => o.frames === frames) ?? ANIMATION_FRAME_OPTIONS[0];
}

/**
 * Rigged idles: the original sprite is deformed (breathing / hovering)
 * instead of redrawn per frame, so nothing flickers. Flat price, no AI cost.
 */
/** Was 3. Raised so a Claude joint pass clears 1.5× on Starter. */
export const RIG_CREDITS = 4;
export const RIG_FRAMES = 24;

/** Rigid-item motions (src/lib/image/item-motion.ts): the drawing is moved, never redrawn. */
export type ItemMotionKind = "swing" | "thrust" | "spin" | "shine" | "pulse";
export type RigMotionKind = "breathe" | "float" | ItemMotionKind;

/** Things that don't bend: a sword swings as one piece, a gem glows in place. */
const RIGID_CATEGORIES = ["WEAPONS", "ARMOR", "CONSUMABLES", "RESOURCES", "UI_ELEMENTS"];

export function isItemMotion(kind: string | null | undefined): kind is ItemMotionKind {
  return kind === "swing" || kind === "thrust" || kind === "spin" || kind === "shine" || kind === "pulse";
}

// Someone who draws "a knight with a zweihander" under Weapons gets a figure,
// not a blade: swinging that as one rigid piece tips the whole knight over
// (3 of 5 sword swings in Oct 2026 were characters). Prompts naming a person
// or creature take the AI path instead. ASCII  misses accented letters,
// so the words are matched between non-letters.
const LIVING_SUBJECT = new RegExp(
  "(?<!\\p{L})(?:" + [
    "character", "hero", "heroine", "warrior", "knight", "assassin", "soldier", "guard", "fighter", "paladin", "rogue", "ranger", "archer",
    "wizard", "witch", "mage", "sorcer\\p{L}*", "necromancer", "priest", "cleric", "druid", "monk", "ninja", "samurai", "pirate", "viking", "barbarian",
    "man", "woman", "girl", "boy", "guy", "lady", "person", "people", "player", "npc", "villain", "boss", "enemy", "enemies", "adventurer",
    "monster", "creature", "beast", "dragon", "goblin", "orc", "elf", "dwarf", "troll", "ogre", "demon", "zombie", "skeleton", "ghost", "golem", "slime",
    "robot", "mech", "android", "cyborg", "alien", "wielding", "holding", "swinging", "riding",
    // Polish / Portuguese / Spanish / German / French / Italian (stems, so endings vary)
    "rycerz\\p{L}*", "wojownik\\p{L}*", "posta[cć]\\p{L}*", "bohater\\p{L}*", "kobiet\\p{L}*", "m[eę][zż]czyzn\\p{L}*", "dziewczyn\\p{L}*", "ch[lł]opak\\p{L}*", "czarodziej\\p{L}*", "czarownic\\p{L}*", "[lł]ucznik\\p{L}*", "zab[oó]jc\\p{L}*", "[zż]o[lł]nierz\\p{L}*", "potw[oó]r\\p{L}*", "stw[oó]r\\p{L}*", "smok\\p{L}*",
    "cavaleir\\p{L}*", "caballer\\p{L}*", "guerreir\\p{L}*", "guerrer\\p{L}*", "personagem", "personaje", "her[oó][ie]\\p{L}*", "assassin\\p{L}*", "soldad\\p{L}*", "mag[oa]", "monstr\\p{L}*", "homem", "mulher", "hombre", "mujer",
    "ritter", "krieger\\p{L}*", "charakter", "held", "heldin", "k[aä]mpfer\\p{L}*", "zauberer", "chevalier", "guerrier\\p{L}*", "personnage", "sorci[eè]re?", "cavaliere", "guerriero", "personaggio",
  ].join("|") + ")(?!\\p{L})",
  "iu",
);

/** True when the sprite's prompt describes a person or creature rather than an object. */
export function describesLivingSubject(prompt: string | null | undefined): boolean {
  return !!prompt && LIVING_SUBJECT.test(prompt);
}

/**
 * Motions that are better as a rig than as redrawn frames. `prompt` is the
 * sprite's own prompt: a character filed under Weapons is still a character.
 */
export function rigMotionFor(id: string, label?: string, categoryId?: string | null, prompt?: string | null): RigMotionKind | null {
  const text = `${id} ${label ?? ""}`.toLowerCase();
  if (RIGID_CATEGORIES.includes((categoryId ?? "").toUpperCase()) && !describesLivingSubject(prompt)) {
    // Image models redraw a "swinging" sword in place and add a white arc;
    // rotating the real drawing around its grip is what a game animator does
    if (/\b(swing|slash|strike|chop|cleave|hack|attack|smash)/.test(text)) return "swing";
    if (/\b(thrust|stab|lunge|poke|jab|pierce)/.test(text)) return "thrust";
    if (/\b(spin|rotat|twirl|whirl|turn)/.test(text)) return "spin";
    if (/\b(shine|gleam|glint|sparkle|shimmer|polish|glisten)/.test(text)) return "shine";
    if (/\b(glow|power|charge|pulse|enchant|empower|aura|ignite|light)/.test(text)) return "pulse";
    if (/\b(float|hover|bob|pickup|pick up|levitat|idle)/.test(text)) return "float";
  }
  if (/\b(walk|run|attack|jump|hit|hurt|cast|fly|swim|turn|death|die|dash)/.test(text)) return null;
  if (/\b(hover|float|levitat|bob)/.test(text)) return "float";
  if (/\b(idle|breath|breathing|rest|resting|stand|standing|wait|waiting|calm)\b/.test(text)) return "breathe";
  return null;
}

/**
 * Directional views for top-down / isometric games ("rotations"): the same
 * sprite seen from 4 or 8 directions. One image-model pass on a 1024 (4) or
 * 2048 (8) grid — priced like the matching animation.
 */
export const ROTATIONS = [
  // One row of views: asked for a 2×2 page, the model drew turnaround sheets of
  // 8 figures (two per direction, mirrored copies) and the first four were
  // shipped as "front, right, back, left" (measured Oct 2026: 3 of 5 pages)
  { id: "rotate4", kind: "views" as const, label: "4 directions", directions: 4 as const, frames: 4, cols: 4, rows: 1, size: 1024 as const, credits: 8, hint: "front · right · back · left" },
  { id: "rotate8", kind: "views" as const, label: "8 directions", directions: 8 as const, frames: 8, cols: 4, rows: 2, size: 2048 as const, credits: 12, hint: "every 45° — isometric & top-down" },
  { id: "walk4dir", kind: "walk" as const, label: "4-direction walk", directions: 4 as const, frames: 16, cols: 4, rows: 3, size: 2048 as const, credits: 20, hint: "RPG sheet: 4 rows × 4 steps" },
];
export type RotationOption = (typeof ROTATIONS)[number];

export function rotationFor(id: string | null | undefined): RotationOption | null {
  return ROTATIONS.find((r) => r.id === id) ?? null;
}

/**
 * A suggested or typed "turnaround" is the direction sheet (front / side / back),
 * not a 6-frame pose cycle. Pose-cycle turnarounds collapse the front and back
 * into a thin torso because that prompt forbids changing the facing.
 */
export function directionSheetForMotion(label: string, motion: string): "rotate4" | "rotate8" | null {
  const text = `${label}\n${motion}`;
  if (!/\bturn-?arounds?\b/i.test(text)) return null;
  if (/\b(8|eight)\s*(directions?|views?)\b/i.test(text)) return "rotate8";
  return "rotate4";
}

/** Things that face a direction: people and monsters. */
export function supportsRotation(categoryId: string | null | undefined): boolean {
  return ["CHARACTERS", "CREATURES"].includes((categoryId ?? "").toUpperCase());
}

export const DIRECTION_NAMES: Record<4 | 8, string[]> = {
  4: ["front (facing the viewer)", "right side (profile, facing the right edge of the image)", "back (facing away from the viewer)", "left side (profile, facing the left edge of the image)"],
  8: ["front (facing the viewer)", "front-right three-quarter view", "right side (profile, facing right)", "back-right three-quarter view (seen mostly from behind)", "back (facing away from the viewer)", "back-left three-quarter view (seen mostly from behind)", "left side (profile, facing left)", "front-left three-quarter view"],
};

/** Short labels for file names / UI, same order as DIRECTION_NAMES. */
export const DIRECTION_KEYS: Record<4 | 8, string[]> = {
  4: ["S", "E", "N", "W"],
  8: ["S", "SE", "E", "NE", "N", "NW", "W", "SW"],
};

export const CARDINAL_VIEWS = ["front", "right", "back", "left"] as const;
export type CardinalView = (typeof CARDINAL_VIEWS)[number];

/**
 * Which way the uploaded sprite already faces, so that view is not redrawn.
 * A wide silhouette is a side profile even when the prompt never says so —
 * a side-view cat was being filed as "front" and the real profile landed in
 * the front slot.
 */
export function referenceFacing(prompt: string, contentAspect = 0): CardinalView {
  if (/\bfacing left\b|\bleft side\b|\bside view facing left\b/i.test(prompt)) return "left";
  if (/\b(back view|from behind|facing away)\b/i.test(prompt)) return "back";
  if (/\b(side[- ]?view|profile|facing right)\b/i.test(prompt)) return "right";
  if (contentAspect >= 1.12) return "right";
  return "front";
}

const CARDINAL_LINE: Record<CardinalView, string> = {
  front: "front, facing the viewer, full width of the chest and both sides of the head",
  right: "right side profile, facing the right edge of the image",
  back: "back, facing away, full back of the head and body, not a thin edge",
  left: "left side profile, facing the left edge of the image",
};

/**
 * The views we do not already have. One row, standing still, facing those
 * directions. Not a spin and not the view the reference already is.
 */
export function buildOtherViewsPrompt(opts: { pixel: boolean; subject: string; views: CardinalView[]; have: CardinalView; strict?: boolean; found?: number }): string {
  const style = opts.pixel ? "pixel art" : "2D game art";
  const n = opts.views.length;
  return [
    `Using the reference image, draw exactly ${n} standing views of this same ${style} character (${opts.subject.slice(0, 180)}).`,
    "Each view is the character standing still, facing that direction. This is not an animation and not a spin. Do not draw in-between angles.",
    `Do not draw the ${opts.have} view. We already have it. Do not draw a left-facing profile. Do not add any view that is not listed.`,
    opts.have === "right" || opts.have === "left"
      ? "The front view faces the camera and shows the chest. It is narrower than the side profile. Do not draw another side profile in that slot."
      : "",
    `Layout: ONE row of exactly ${n} figures. Each figure is at most one sixth of the page width, with a white gap wider than a figure so they never touch.`,
    ...opts.views.map((view, i) => `View ${i + 1}: ${CARDINAL_LINE[view]}.`),
    `Exactly ${n} figures. Same colours, markings and proportions as the reference.`,
    ...(opts.strict
      ? [
          opts.found && opts.found !== n
            ? `The previous sheet was rejected: it had ${opts.found} figures. Draw exactly ${n}, smaller, with wider gaps.`
            : "The previous sheet was rejected. Draw fewer, smaller figures with wider gaps.",
          `One row only. Count the figures. There must be exactly ${n}.`,
        ]
      : []),
    "Plain flat solid pure white background. No grid, labels, text, arrows, ground or shadows.",
  ].filter(Boolean).join("\n");
}

/** 4-direction walk: one row per direction (front, right, back, left), 4 steps each. */
export function buildWalkSetPrompt(opts: { pixel: boolean; subject: string }): string {
  const style = opts.pixel ? "pixel art" : "2D game art";
  const steps = "4 frames of a walk cycle in place — 1: left foot forward, 2: feet passing, 3: right foot forward, 4: feet passing — arms swinging opposite to the legs";
  return [
    `Using the reference image, draw a top-down RPG character walking sprite sheet of EXACTLY this same ${style} sprite (${opts.subject.slice(0, 200)}).`,
    "Identical design, colors, proportions, outline, size and art style in every frame. Held items stay in the same hand.",
    "Layout: 3 rows of 4 figures on one blank white page, evenly spaced with wide empty white space so no two figures touch; every figure is the same height and all stand on the same invisible ground level within their row.",
    `Row 1: facing the viewer (front), ${steps}.`,
    `Row 2: facing right (side profile), ${steps}.`,
    `Row 3: facing away from the viewer (back), ${steps}.`,
    "Plain flat solid pure white background, like a blank sheet of paper. Do not draw any lines on the background: no grid, no guide lines, no boxes, no arrows, no labels or text of any kind, no ground, no shadows, no motion blur.",
  ].join("\n");
}

/**
 * Redraw of one walk row that came back frozen (same pose four times). Poses
 * are spelled out per frame so the legs visibly alternate.
 */
export function buildWalkRowPrompt(opts: { pixel: boolean; subject: string; view: "front" | "side" | "back" }): string {
  const style = opts.pixel ? "pixel art" : "2D game art";
  const facing = { front: "facing the viewer (front view)", side: "facing right (side profile)", back: "facing away from the viewer (back view)" }[opts.view];
  const poses = opts.view === "side"
    ? [
        "1: contact — left leg stretched far forward with the heel on the ground, right leg stretched far back, wide stride, right arm forward",
        "2: passing — legs together under the body, right knee lifted and bent, body slightly higher",
        "3: contact — right leg stretched far forward with the heel on the ground, left leg stretched far back, wide stride, left arm forward",
        "4: passing — legs together under the body, left knee lifted and bent, body slightly higher",
      ]
    : [
        "1: left foot stepping forward and slightly lower, right foot back, right arm forward",
        "2: feet together, body slightly higher",
        "3: right foot stepping forward and slightly lower, left foot back, left arm forward",
        "4: feet together, body slightly higher",
      ];
  return [
    `Using the reference image, draw 4 frames of EXACTLY this same ${style} character (${opts.subject.slice(0, 200)}) walking in place, ${facing}.`,
    "Identical design, colors, proportions, outline, size and art style in every frame. Held items stay in the same hand.",
    "The four poses must be clearly different from each other — the legs must visibly move:",
    "If a robe, dress, coat or cloak covers the legs, each foot still clearly steps out from under the hem in turn, the hem swings to the side of the leading foot and the body bobs up and down.",
    ...poses,
    "Layout: 2 rows of 2 figures on one blank white page, in reading order, evenly spaced with wide empty white space so no two figures touch; every figure is the same height and stands on the same invisible ground level.",
    "Plain flat solid pure white background, like a blank sheet of paper. Do not draw any lines on the background: no grid, no guide lines, no boxes, no arrows, no labels or text of any kind, no ground, no shadows, no motion blur.",
  ].join("\n");
}

export function buildRotationPrompt(opts: { directions: 4 | 8; cols: number; rows: number; pixel: boolean; subject: string; strict?: boolean; found?: number }): string {
  const style = opts.pixel ? "pixel art" : "2D game art";
  const names = DIRECTION_NAMES[opts.directions];
  const empty = opts.cols * opts.rows - names.length;
  return [
    `Using the reference image, draw a ${opts.directions}-direction rotation sheet of EXACTLY this same ${style} sprite (${opts.subject.slice(0, 200)}) for a top-down / isometric game.`,
    "Identical design, colors, proportions, outline, size and art style in every view. Standing in the same neutral pose — only the viewing direction changes. Held items stay in the same hand.",
    "Scale lock: every view is the same height. Do not zoom in on any view, and do not slide a view off the shared ground line.",
    "Front and back views show the full width of the body from that angle: both sides of the head, chest and hips. Never a paper-thin edge-on torso. A back view is as solid as the front view.",
    "Every view is this same individual from that angle: same species, same hair, same skin, same outfit colours and the same accessories. A back view is the back of this character, not a different creature or costume.",
    opts.rows === 1
      ? `Layout: ONE row of exactly ${names.length} views on one blank white page, side by side from left to right. Each figure is small and narrow — no wider than one sixth of the page — with a clear white gap wider than a figure between neighbours, so no two views ever touch or overlap. Every view is the same height and stands on the same invisible ground level.`
      : `Layout: ${opts.rows} rows of ${opts.cols} views on one blank white page, in reading order (left to right, then top to bottom), evenly spaced with wide empty white space so no two views touch. Every view is the same height and stands on the same invisible ground level.`,
    ...names.map((n, i) => `View ${i + 1}: ${n}.`),
    `Exactly ${names.length} figures on the page, each direction drawn once. Never draw a direction twice, never add mirrored copies, and no angles other than the ${names.length} listed.`,
    empty > 0 ? `Leave the last ${empty === 1 ? "place" : empty + " places"} empty.` : "",
    ...(opts.strict
      ? [
          opts.found && opts.found !== names.length
            ? `The previous sheet was rejected: it had ${opts.found} separate figures and this task needs exactly ${names.length}.`
            : "The previous sheet was rejected. Draw the page again, with smaller figures and wider gaps.",
          "Each figure is at most one eighth of the page width, and the white gap between two figures is wider than a figure. No figure touches another.",
          opts.rows === 1
            ? "One row only. Do not draw a second row, a duplicate, or a mirror."
            : "Exactly two rows. Do not draw a third row, a duplicate, or a mirror.",
          `Before finishing, count the figures. There must be exactly ${names.length}.`,
        ]
      : []),
    "Plain flat solid pure white background, like a blank sheet of paper. Do not draw any lines on the background: no grid, no guide lines, no boxes, no arrows, no labels or text of any kind, no ground, no shadows.",
  ].filter(Boolean).join("\n");
}

/** Credits for an AI animation; smooth adds the in-between pass. */
export function animationCredits(frames: number, smooth: boolean): number {
  const o = animationFrameOption(frames);
  return o.credits + (smooth ? o.smoothExtra : 0);
}

/** Lowest price, shown in places that don't know the frame count yet. */
export const ANIMATION_CREDITS = ANIMATION_FRAME_OPTIONS[0].credits;

/**
 * How frames are lined up on the shared canvas:
 *   ground — feet on one baseline, body kept still (idle, walk, attack…)
 *   air    — body kept still sideways, height kept from the drawing (jump, fly, float, hop)
 *   cell   — position kept from the drawing in both axes (thrust, dash, knockback, shake)
 *   center — centred each frame (rotations: spin, swing, pulse)
 */
export type MotionAnchor = "ground" | "air" | "cell" | "center";
export const MOTION_ANCHORS: readonly MotionAnchor[] = ["ground", "air", "cell", "center"];

export interface AnimationPreset {
  id: string;
  label: string;
  /** What should happen across the frames (the planner turns it into poses). */
  motion: string;
  anchor?: MotionAnchor;
  /** Cycles (idle, walk…) vs one-shots (attack, hurt…). */
  loop?: boolean;
  /** Suggested number of key poses. */
  frames?: 4 | 6 | 9;
}

const CHARACTER: AnimationPreset[] = [
  { id: "idle", label: "Idle", anchor: "ground", loop: true, frames: 4, motion: "Idle loop that is clearly visible at game size: deep breathing (chest and shoulders rise and sink), weight shift from leg to leg, head tilt, held weapon or staff swaying, cape/hair/robe/tail swinging behind the body, a blink — every frame noticeably different" },
  { id: "walk", label: "Walk", anchor: "ground", loop: true, frames: 6, motion: "Walk cycle in place, same facing as the reference: contact, down, passing, up, then the opposite foot. Arms swing opposite the legs. Do not turn to face the camera." },
  { id: "run", label: "Run", anchor: "ground", loop: true, frames: 6, motion: "Run cycle in place: body leans forward, long strides, strong arm pumping, one airborne frame, hair and cape stream behind" },
  { id: "attack", label: "Attack", anchor: "ground", loop: false, frames: 6, motion: "Attack using its own weapon or natural attack (sword slash, bow shot, staff blast, claws, bite, fire breath for dragons): anticipation, strike, impact, recovery" },
  { id: "cast", label: "Cast", anchor: "ground", loop: false, frames: 6, motion: "Spell cast: raise staff, wand or hands, gather glowing energy, release a burst forward, recover" },
  { id: "jump", label: "Jump", anchor: "air", loop: false, frames: 6, motion: "Jump: crouch, take-off with arms up, rising, peak high in the air with legs tucked, falling, landing with knees bent — the body really leaves the ground" },
  { id: "hurt", label: "Hurt", anchor: "ground", loop: false, frames: 4, motion: "Hit reaction: flinch backwards, recoil with a pained face, stagger, recover to the stance" },
  { id: "death", label: "Defeat", anchor: "ground", loop: false, frames: 6, motion: "Defeat: stagger, knees buckle, collapse, lying down (or fading for ghosts)" },
  { id: "turnaround", label: "Turnaround", anchor: "ground", loop: false, frames: 4, motion: "Turnaround: the same neutral standing pose from the front, the right side, the back and the left side, one view each, identical height on one ground line" },
];

const CREATURE: AnimationPreset[] = [
  { id: "idle", label: "Idle", anchor: "ground", loop: true, frames: 4, motion: "Idle loop: breathing, head and neck sway, tail flick, wings settle, jaws or eyes move slightly" },
  { id: "walk", label: "Walk", anchor: "ground", loop: true, frames: 6, motion: "Walk cycle in place, same facing as the reference: contact, down, passing, up, then the opposite paws. A snake slithers and a slime hops instead. Do not turn to face the camera." },
  { id: "pounce", label: "Pounce", anchor: "air", loop: false, frames: 4, motion: "Pounce, one animal, same side view: crouch low, leap with the front paws stretched out, then land. Never a second copy of the animal." },
  { id: "run", label: "Run", anchor: "ground", loop: true, frames: 6, motion: "Run cycle in place: longer strides or a faster slither or hop, body leaning forward, one moment off the ground if it has feet" },
  { id: "attack", label: "Attack", anchor: "ground", loop: false, frames: 6, motion: "Its natural attack — breath attack for dragons (fire/ice/poison stream from the jaws), otherwise bite, claw swipe, tail whip, horn charge or slam; never a human punch: anticipation, strike, impact, recovery" },
  { id: "jump", label: "Jump", anchor: "air", loop: false, frames: 6, motion: "Jump: crouch, leave the ground, hang at the top, then land. The body really changes height" },
  { id: "special", label: "Roar / Special", anchor: "ground", loop: false, frames: 6, motion: "Its signature move: a mighty roar with the head thrown back, a spit or magic burst, a ground-slam shockwave, or its breath at full power" },
  { id: "bite", label: "Bite / Claw", anchor: "ground", loop: false, frames: 4, motion: "Close-range melee: lunge forward with a snapping bite or a claw swipe, impact, pull back" },
  { id: "fly", label: "Fly", anchor: "air", loop: true, frames: 6, motion: "Flying or hovering in place: full wing beats (up-stroke, down-stroke), body rises on the down-stroke and dips on the up-stroke; if it has no wings it levitates and sways" },
  { id: "hurt", label: "Hurt", anchor: "ground", loop: false, frames: 4, motion: "Hit reaction: recoil, flinch with a pained face, stagger, recover" },
  { id: "death", label: "Defeat", anchor: "ground", loop: false, frames: 6, motion: "Defeat: stagger, collapse, lying down (or dissolve / fade for slimes and spirits)" },
  { id: "turnaround", label: "Turnaround", anchor: "ground", loop: false, frames: 4, motion: "Turnaround: the same neutral standing pose from the front, the right side, the back and the left side, one view each, identical height on one ground line" },
];

const WEAPON: AnimationPreset[] = [
  { id: "swing", label: "Swing", anchor: "center", loop: false, frames: 6, motion: "Swing: the weapon rotates through a wide slashing arc from raised, to mid-swing with a motion trail, to struck down, to follow-through" },
  { id: "stab", label: "Thrust", anchor: "cell", loop: false, frames: 4, motion: "Thrust: the weapon pulls back, lunges forward, extends fully with a short trail, then returns" },
  { id: "spin", label: "Spin", anchor: "center", loop: true, frames: 6, motion: "Spin: a full 360° rotation of the weapon in equal steps" },
  { id: "glow", label: "Power-up", anchor: "center", loop: true, frames: 6, motion: "Power-up: the weapon glows brighter each frame with a growing aura and particles, then pulses" },
  { id: "float", label: "Pickup float", anchor: "air", loop: true, frames: 4, motion: "Loot pickup loop: the weapon floats, bobbing up and down with a gentle tilt and a glint travelling along the blade" },
];

const ITEM: AnimationPreset[] = [
  { id: "float", label: "Float", anchor: "air", loop: true, frames: 4, motion: "Floating loop: the item bobs up and down with a slight tilt, a sparkle travels across it" },
  { id: "spin", label: "Spin", anchor: "center", loop: true, frames: 6, motion: "Coin-style spin around its vertical axis (front, three-quarter, edge, back, three-quarter)" },
  { id: "glow", label: "Glow", anchor: "center", loop: true, frames: 4, motion: "Pulsing glow loop: the glow and sparkles grow and fade" },
  { id: "shake", label: "Shake", anchor: "cell", loop: false, frames: 4, motion: "Excited shake: wobble left, right, left, settle" },
  { id: "use", label: "Use / Open", anchor: "ground", loop: false, frames: 6, motion: "Being used: a chest or container opens with loot glinting, a potion bubbles and uncorks, a scroll unrolls, a key turns — whatever this item does when used" },
];

const ENVIRONMENT: AnimationPreset[] = [
  { id: "ambient", label: "Ambient", anchor: "ground", loop: true, frames: 6, motion: "Living ambient loop: leaves and branches sway in the wind, flames flicker, water drips, smoke curls from a chimney, flags wave, lights glow — whatever moves on this object" },
  { id: "shake", label: "Hit / Shake", anchor: "cell", loop: false, frames: 4, motion: "Struck: the object shakes and wobbles, bits and leaves fly off, then settles" },
  { id: "destroy", label: "Destroy", anchor: "ground", loop: false, frames: 6, motion: "Destroyed: cracks spread, it breaks apart into pieces and debris falls, ending as rubble" },
  { id: "glow", label: "Activate", anchor: "ground", loop: true, frames: 4, motion: "Activated: glowing parts light up and pulse, runes shine, sparks rise" },
];

const TILE: AnimationPreset[] = [
  { id: "flow", label: "Flow", anchor: "cell", loop: true, frames: 4, motion: "Looping surface animation: water ripples and flows, lava bubbles and churns, grass sways, sand drifts — the texture moves while staying a seamless tile" },
  { id: "shimmer", label: "Shimmer", anchor: "cell", loop: true, frames: 4, motion: "Subtle shimmer loop: highlights glint and travel across the surface, crystals sparkle, magic runes pulse" },
];

const UI: AnimationPreset[] = [
  { id: "pulse", label: "Pulse", anchor: "center", loop: true, frames: 4, motion: "Attention pulse: the icon scales up slightly and glows, then settles" },
  { id: "shine", label: "Shine", anchor: "center", loop: true, frames: 6, motion: "A bright shine sweeps diagonally across the icon from corner to corner" },
  { id: "ready", label: "Ready / Unlock", anchor: "center", loop: false, frames: 6, motion: "Becomes available: the icon brightens from greyed-out to full colour with a burst of sparkles" },
];

const EFFECT: AnimationPreset[] = [
  { id: "loop", label: "Loop", anchor: "center", loop: true, frames: 6, motion: "Seamless effect loop: flames, energy or particles swirl, flicker and pulse continuously" },
  { id: "burst", label: "Burst", anchor: "center", loop: false, frames: 6, motion: "One-shot: a small spark grows into the full effect, peaks, then dissipates into fading particles" },
  { id: "travel", label: "Projectile", anchor: "center", loop: true, frames: 4, motion: "Projectile in flight: the effect streaks forward with a flickering tail and trailing particles" },
];

/** The motions a game needs on the first screen: idle, walk, run, attack, jump, hurt, death, turnaround. */
const GAME_PRESET_ORDER = ["idle", "walk", "run", "attack", "jump", "hurt", "death", "turnaround"] as const;

export function gamePresetsFor(categoryId: string | null | undefined): AnimationPreset[] {
  const cat = (categoryId ?? "").toUpperCase();
  if (cat !== "CHARACTERS" && cat !== "CREATURES") return [];
  const all = animationPresetsFor(categoryId);
  return GAME_PRESET_ORDER.map((id) => all.find((p) => p.id === id)).filter((p): p is AnimationPreset => !!p);
}

export function animationPresetsFor(categoryId: string | null | undefined): AnimationPreset[] {
  const cat = (categoryId ?? "").toUpperCase();
  if (cat === "CHARACTERS") return CHARACTER;
  if (cat === "CREATURES") return CREATURE;
  if (cat === "WEAPONS") return WEAPON;
  if (cat === "ENVIRONMENT" || cat === "ISOMETRIC") return ENVIRONMENT;
  if (cat === "TILESETS") return TILE;
  if (cat === "UI_ELEMENTS") return UI;
  if (cat === "EFFECTS" || cat === "PROJECTILES") return EFFECT;
  return ITEM;
}

/** Default anchor when a motion doesn't say: figures stand, objects centre. */
export function animationAnchor(categoryId: string | null | undefined): MotionAnchor {
  const cat = (categoryId ?? "").toUpperCase();
  if (cat === "CHARACTERS" || cat === "CREATURES" || cat === "ENVIRONMENT" || cat === "ISOMETRIC") return "ground";
  if (cat === "TILESETS") return "cell";
  return "center";
}

const POSITION_NAMES: Record<number, string[]> = {
  2: ["left", "right"],
  3: ["left", "middle", "right"],
};
const ROW_NAMES: Record<number, string[]> = {
  2: ["top", "bottom"],
  3: ["top", "middle", "bottom"],
};

/** Extra pose rules the image model keeps missing when the planner's frame text is vague. */
function motionHint(bodyType: string | undefined, motion: string): string {
  if (/\bpounce\b/i.test(motion)) {
    return "Pounce, one animal only, same camera angle as the reference: crouch, then leap, then land. Do not turn to face the camera. Do not draw a second animal.";
  }
  if (!/\b(walk|walking|walks|run|running|runs|jog|march|stride|sprint)\b/i.test(motion)) return "";
  const phases = "The cycle is contact, down, passing, up, then the opposite leg. Same facing as the reference. Do not turn to face the camera.";
  if (bodyType === "quadruped") {
    return "Quadruped walk in place, the gait a cat uses. Diagonal pairs alternate: the near foreleg plants with the far hind leg, then the other diagonal. Each paw lifts, swings forward and plants. The spine bobs a little. The last frame leads straight back into the first. Same facing as the reference. Do not turn to face the camera. Exactly one animal in every pose.";
  }
  return `Walk cycle in place. ${phases} Exactly one character in every pose.`;
}

/** Four keys of a quadruped walk: the two diagonal contacts and the two passing poses between them. */
const QUAD_SIDE_4 = [
  "Contact, diagonal A. Side profile, same facing as the reference. The near forepaw is stretched forward and planted, the far hind paw is stretched straight back and planted. The other two paws are tucked under the belly, just lifting. Body level. One animal.",
  "Passing, diagonal A. Those two planted paws push off and lift. The near hind paw and the far forepaw swing forward past them, clear of the ground. The body rises a little. Same side view. One animal.",
  "Contact, diagonal B. The opposite pair is now planted: the far forepaw reaches forward and down, the near hind paw stretches back. This is not a copy of the first frame. Body level. Same side view. One animal.",
  "Passing, diagonal B. That pair lifts and swings forward, the first diagonal reaches ahead again so the next frame is the first contact. The body dips slightly. Same side view. One animal. The loop is seamless.",
];

const QUAD_SIDE = [
  "Contact, left lead. Side profile, same facing as the reference. Near forepaw reaches forward and touches down, the opposite hind paw stretches straight back. The other diagonal is under the belly.",
  "Down. The body drops onto that planted diagonal and those legs bend. The belly is closest to the ground. Still the same side view.",
  "Passing. The free forepaw and free hind paw swing forward past the planted legs, clear of the ground. The body rises. Same side view.",
  "Up. The trailing hind paw pushes off, the reaching forepaw is in the air, the body is highest. Same side view.",
  "Contact, right lead. The other diagonal now touches down: the other forepaw in front, the other hind paw stretched back. Not a copy of the first contact. Same side view.",
  "Down, right lead. The body drops onto that new planted pair. Same side view.",
  "Passing, right lead. The free paws swing through under the body. Same side view.",
  "Up, right lead. Push off so the next frame is the first contact. The loop is seamless. Same side view.",
];

const QUAD_FRONT = [
  "Contact. Facing the same way as the reference. The left forepaw steps forward and down, the right hind paw pushes back.",
  "Down. Weight sinks, the body is lowest, the planted paws are bent.",
  "Passing. The right forepaw and left hind paw swing forward under the body. The body rises.",
  "Up. The back paw pushes off, the stepping paw lifts, the body is highest.",
  "Contact, other side. The right forepaw steps forward and the left hind paw pushes back.",
  "Down, other side. The body drops onto that pair.",
  "Passing, other side. The free paws swing through.",
  "Up, other side. Push off back toward the first contact.",
];

const BIPED_SIDE = [
  "Contact. Side profile, same facing as the reference. The left foot is forward, heel down, the right foot trails back, the right arm swings forward.",
  "Down. The body drops onto the front foot, that knee bends, the back foot stays behind.",
  "Passing. The right leg swings forward past the supporting left leg, the body rises, the left arm swings forward.",
  "Up. The left foot pushes off, the right foot reaches forward, the body is highest.",
  "Contact, other foot. The right foot is now forward, heel down, the left foot trails, the left arm swings forward.",
  "Down, other foot. The body drops onto the right foot.",
  "Passing, other foot. The left leg swings forward past the right.",
  "Up, other foot. The right foot pushes off toward the first contact.",
];

const BIPED_FRONT = [
  "Contact. Same facing as the reference. The left foot steps forward and down, the right arm swings forward.",
  "Down. Weight sinks onto the left foot, the body is lowest.",
  "Passing. The right foot swings forward past the left, the body rises, the left arm swings forward.",
  "Up. The left foot pushes off, the right foot reaches, the body is highest.",
  "Contact, other foot. The right foot steps forward, the left arm swings forward.",
  "Down, other foot. The body drops onto the right foot.",
  "Passing, other foot. The left foot swings forward.",
  "Up, other foot. Push off back toward the first contact.",
];

/** Canonical walk phases. A 4-frame quadruped cycle is the two diagonal contacts and the passing poses between them. */
export function walkCyclePoses(count: number, body: "biped" | "quadruped", view: "front" | "side" | "back"): string[] {
  const side = view !== "front";
  const phases = body === "quadruped" ? (side ? QUAD_SIDE : QUAD_FRONT) : (side ? BIPED_SIDE : BIPED_FRONT);
  const n = Math.max(1, count);
  if (body === "quadruped" && side && n <= 4) return QUAD_SIDE_4.slice(0, n);
  if (n <= 4) return phases.slice(0, n);
  if (n >= 8) return Array.from({ length: n }, (_, i) => phases[i % 8]);
  return phases.slice(0, n);
}

const POUNCE = [
  "Crouch. One animal only, same side view as the reference. Body low, haunches bent, weight back, both front paws still on the ground, eyes aimed forward.",
  "Coil. Hind legs load, chest drops, front paws lighten. Still one animal, same side view.",
  "Launch. Hind paws push off and leave the ground, the body starts to stretch forward. One animal.",
  "Leap. The animal is in the air, spine extended, both front paws stretched forward, hind legs trailing, clearly higher than the crouch. One animal, no second copy.",
  "Strike. Front paws come down ahead of the body. One animal, same side view.",
  "Land. Hind paws come down and the body settles low over the front paws. One animal.",
];

/** Crouch, leap, land. Four frames are crouch, launch, leap, land. */
export function pouncePoses(count: number): string[] {
  const order = count <= 3 ? [0, 3, 5] : count === 4 ? [0, 2, 3, 5] : [0, 1, 2, 3, 4, 5];
  return Array.from({ length: Math.max(1, count) }, (_, i) => POUNCE[order[i] ?? order[i % order.length]]);
}

export function buildWalkCyclePrompt(opts: {
  pixel: boolean;
  subject: string;
  view: "front" | "side" | "back";
  frames: number;
  cols: number;
  rows: number;
  body: "biped" | "quadruped";
}): string {
  const style = opts.pixel ? "pixel art" : "2D game art";
  const facing = { front: "facing the same way as the reference", side: "side profile, same facing as the reference", back: "facing the same way as the reference" }[opts.view];
  return [
    `Using the reference image, redraw EXACTLY this same ${style} character (${opts.subject.slice(0, 180)}) walking in place, ${facing}.`,
    "This is a walk cycle, not a turn. Every frame keeps the reference's camera angle. Do not rotate the character to face the camera.",
    opts.body === "quadruped"
      ? "Quadruped gait: diagonal pairs alternate. The near foreleg steps with the opposite hind leg, then the other pair. Each paw lifts, swings forward and plants. The body bobs slightly. Draw the whole animal in every frame, no pasted pieces and no seam across the belly."
      : "The legs change pose in every frame. The body keeps the reference's proportions.",
    "Identical design, colors, proportions, outline and size. Exactly one character per pose.",
    "The last frame leads back into the first so the loop has no jump.",
    ...walkCyclePoses(opts.frames, opts.body, opts.view).map((pose, i) => `Frame ${i + 1}: ${pose}`),
    `Layout: ${opts.rows} rows of ${opts.cols} poses, ${opts.frames} poses in reading order, with a white gap wider than the character between neighbours. Every figure is the same height and stands on the same ground line.`,
    "Plain flat solid pure white background. No grid, boxes, labels, text, ground, shadows or motion blur.",
  ].join("\n");
}

/**
 * A model sheet of standing views. Not a spin: the character does not rotate
 * through in-between angles. Each cell is a different camera direction.
 */
export function buildCharacterTurnaroundPrompt(opts: { pixel: boolean; subject: string; strict?: boolean; found?: number }): string {
  const style = opts.pixel ? "pixel art" : "2D game art";
  return [
    `Using the reference image, draw exactly four standing portraits of this same ${style} character (${opts.subject.slice(0, 180)}).`,
    "This is NOT an animation and NOT a spin. The character stands still in one neutral pose. Only the camera moves. Do not show the character rotating around its own axis, and do not draw in-between angles of a turn.",
    "Same individual in every view: same species, colours, markings, proportions and size. One character per view, never two.",
    "Exactly four figures. Do not draw the left side. Do not draw a second three-quarter view. Do not add the reference as a fifth figure.",
    "Layout: ONE row of exactly 4 standing views, left to right. Each figure is at most one sixth of the page width, with a white gap wider than a figure between neighbours so no two views touch. Every view is the same height and stands on the same ground line.",
    "View 1: front, facing the viewer. Show the full width of the chest, both sides of the head, and both front legs. Not a thin edge.",
    "View 2: three-quarter view, turned about 45 degrees toward screen-right. Both eyes can show. This is a standing angle, not a frame of a spin.",
    "View 3: pure right side profile, facing the right edge. If the reference is a side view, this view matches that reference.",
    "View 4: back, facing away. Show the full back of the head and the body, not a paper-thin torso.",
    ...(opts.strict
      ? [
          opts.found && opts.found !== 4
            ? `The previous sheet was rejected: it contained ${opts.found} separate figures. Draw exactly 4, smaller, with a wider white gap.`
            : "The previous sheet was rejected. Draw the page again with smaller figures and wider gaps.",
          "Each figure is at most one eighth of the page width. One row only. Do not draw a second row, a left-facing view, or a fifth figure.",
          "Before finishing, count the figures. There must be exactly 4.",
        ]
      : []),
    "Plain flat solid pure white background. No grid, boxes, labels, text, arrows, ground, shadows or motion blur.",
  ].filter(Boolean).join("\n");
}

export function buildAnimationPrompt(opts: {
  motion: string;
  pixel: boolean;
  subject: string;
  cols: number;
  rows: number;
  frames: string[];
  consistency?: string;
  bodyType?: string;
  /** Second attempt, after a sheet with merged, missing or doubled figures. */
  strict?: boolean;
}): string {
  const style = opts.pixel ? "pixel art" : "2D game art";
  const n = opts.cols * opts.rows;
  const hint = motionHint(opts.bodyType, opts.motion);
  const head = [
    `Using the reference image, draw a ${n}-frame animation sprite sheet of EXACTLY this same ${style} sprite (${opts.subject.slice(0, 200)}).`,
    "Identical character design, colors, proportions, outline, size, facing direction and art style in every frame — only the pose changes, and it changes clearly between frames.",
    "Scale lock: the character's height from the top of the head to the feet is the same in every frame, and the torso stays on one vertical line. Do not zoom, crop, or slide the body sideways.",
    "Exactly one character in each pose. Never draw two copies, a reflection, or overlapping duplicates of the character in the same pose.",
    `Animation: ${opts.motion.slice(0, 300)}.`,
    hint,
    opts.consistency ? `Keep in every frame: ${opts.consistency.slice(0, 400)}` : "",
    // No "grid"/"cells" wording: it makes the model draw graph paper and divider lines
    `Layout: ${opts.rows} rows of ${opts.cols} poses on one blank white page, in reading order (left to right, then top to bottom), evenly spaced with wide empty white space between neighbours so no two poses touch. Every pose is the same scale and camera angle as the reference, and all poses in a row stand on the same invisible ground level; when the motion leaves the ground (jump, hop, fly, float, pounce) the pose is drawn higher by that amount.`,
    "Weapons, staffs and props are rigid: they stay straight, unbroken and full length in every frame.",
    ...(opts.strict
      ? [
          "The previous sheet was rejected.",
          "Draw the page again with smaller figures and a white gap wider than a figure between neighbours.",
          `Exactly ${n} poses, each with exactly one character. Count them before you finish.`,
        ]
      : []),
  ];
  const tail = "Plain flat solid pure white background everywhere, like a blank sheet of paper. Do not draw any lines on the background: no graph paper, no grid, no guide or divider lines, no boxes or borders, no frame numbers, no labels or captions, no text of any kind, no ground, no shadows, no motion blur.";
  // The image API takes ~2900 chars: share what's left between the frames
  const fixed = head.join("\n").length + tail.length + 2;
  const perFrame = Math.max(80, Math.floor((PROMPT_LIMIT - fixed) / n) - 30);
  const cells = opts.frames.slice(0, n).map((pose, i) => {
    const r = Math.floor(i / opts.cols), c = i % opts.cols;
    return `Frame ${i + 1} (${ROW_NAMES[opts.rows]?.[r] ?? `row ${r + 1}`} ${POSITION_NAMES[opts.cols]?.[c] ?? `column ${c + 1}`}): ${clip(pose, perFrame)}`;
  });
  return [...head, ...cells, tail].filter(Boolean).join("\n");
}

const PROMPT_LIMIT = 2900;

/** Animated seamless tile: every cell is the full square texture, a step of the loop. */
export function buildTileAnimationPrompt(opts: { motion: string; pixel: boolean; subject: string; cols: number; rows: number }): string {
  const n = opts.cols * opts.rows;
  const style = opts.pixel ? "pixel art" : "2D game art";
  return [
    `Using the reference image, draw a ${n}-frame looping animation of EXACTLY this ${style} seamless square texture tile (${opts.subject.slice(0, 160)}).`,
    `Animation: ${opts.motion.slice(0, 300)}.`,
    `Layout: a ${opts.cols} by ${opts.rows} grid of equal square cells in reading order. Every cell is completely filled edge to edge with the tile — the same texture, colours, scale and pattern, only the moving parts (waves, flow, bubbles, sway, glints) advance a little each frame so the last frame loops back into the first.`,
    "Each frame stays seamless: the pattern continues across all four edges. Separate the cells with a thin plain white gap. No text, no numbers, no borders inside the cells.",
  ].join("\n");
}

/** Grid used to show `n` key poses to the model (and to receive in-betweens). */
export function gridFor(n: number): { cols: number; rows: number; size: 1024 | 2048 } {
  if (n <= 4) return { cols: 2, rows: 2, size: 1024 };
  if (n <= 6) return { cols: 3, rows: 2, size: 2048 };
  return { cols: 3, rows: 3, size: 2048 };
}

/**
 * Second pass for smooth motion: the model sees the key poses and draws the
 * pose halfway between each neighbouring pair, in the same layout.
 */
export function buildInbetweenPrompt(opts: {
  count: number;
  cols: number;
  rows: number;
  pixel: boolean;
  subject: string;
  loop: boolean;
}): string {
  const style = opts.pixel ? "pixel art" : "2D game art";
  const empty = opts.cols * opts.rows - opts.count;
  return [
    `The reference image is a sprite sheet with ${opts.count} key poses of one ${style} animation (${opts.subject.slice(0, 160)}), in ${opts.rows} rows of ${opts.cols} in reading order: left to right, then top to bottom.`,
    `Draw a new sprite sheet with exactly the same layout, size and spacing, where pose k is the in-between pose exactly halfway between key pose k and key pose k+1. Every pose is drawn as large as the key poses, with wide empty white space between neighbours so no two poses touch.`,
    opts.loop
      ? `Pose ${opts.count} is halfway between key pose ${opts.count} and key pose 1, closing the loop.`
      : `Pose ${opts.count} is halfway between key pose ${opts.count} and key pose 1, easing back to the start.`,
    "Every in-between is a genuinely new pose between its two neighbours — limbs, weapon, cloth and effects halfway along their path — never a copy of either key pose.",
    "Exactly one character in each pose. Never two copies or an overlap.",
    "The body keeps the same size, height and place on the page as the key poses. Do not zoom or crop. A foot or paw that is planted in both neighbouring key poses stays planted in the same spot.",
    "Identical character design, colors, proportions, size, position, facing direction and art style as the key poses. Weapons and props stay rigid, straight and full length.",
    empty > 0 ? `Leave the last ${empty} place${empty === 1 ? "" : "s"} empty.` : "",
    "Plain flat solid pure white background, like a blank sheet of paper. Do not draw any lines on the background: no graph paper, no grid, no guide or divider lines, no boxes or borders, no numbers, no labels or captions, no text of any kind, no shadows, no motion blur.",
  ].filter(Boolean).join("\n");
}

function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const stop = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf(", "), cut.lastIndexOf("; "));
  return (stop > max * 0.6 ? cut.slice(0, stop) : cut.slice(0, cut.lastIndexOf(" "))).trim();
}
