// =============================================================================
// Quadruped rig prototype — types
// =============================================================================
// Isolated from /api/animate. Nothing in the app imports this folder.
// Joints are pixel coordinates in the source sprite (origin top-left, y down)
// and round-trip through normalized 0–1 JSON so a later UI can drag them.

export const WALK_FRAME_COUNT = 8;

export const JOINT_NAMES = [
  "pelvis", "chest", "neck", "head",
  "tailBase", "tailMid", "tailTip",
  "blHip", "blKnee", "blPaw",
  "brHip", "brKnee", "brPaw",
  "flShoulder", "flElbow", "flPaw",
  "frShoulder", "frElbow", "frPaw",
] as const;

export type JointName = (typeof JOINT_NAMES)[number];

/** Near side is the animal's left (bl, fl) when it faces right. */
export type LegId = "bl" | "br" | "fl" | "fr";

export type Facing = "left" | "right";

export type PoseName = "contact" | "down" | "passing" | "up";

/** Lateral-sequence footfall: back-left, front-left, back-right, front-right. */
export type Footfall = LegId;

export interface Vec {
  x: number;
  y: number;
}

export interface QuadrupedRig {
  width: number;
  height: number;
  facing: Facing;
  /** Pixel y the stance paws plant on. */
  groundY: number;
  joints: Record<JointName, Vec>;
}

/** Normalized override. `joints` and `groundY` are 0–1 in sprite space. */
export interface RigOverride {
  facing?: Facing;
  groundY?: number;
  joints?: Partial<Record<JointName, Vec>>;
}

export interface LegBones {
  hip: JointName;
  knee: JointName;
  paw: JointName;
  kind: "front" | "hind";
}

export const LEGS: Record<LegId, LegBones> = {
  bl: { hip: "blHip", knee: "blKnee", paw: "blPaw", kind: "hind" },
  br: { hip: "brHip", knee: "brKnee", paw: "brPaw", kind: "hind" },
  fl: { hip: "flShoulder", knee: "flElbow", paw: "flPaw", kind: "front" },
  fr: { hip: "frShoulder", knee: "frElbow", paw: "frPaw", kind: "front" },
};

export const LEG_IDS: readonly LegId[] = ["bl", "br", "fl", "fr"];

/**
 * Lateral sequence. Local phase 0 is the footfall, so these offsets make the
 * contacts land on frames 0, 2, 4, 6 in the order back-left, front-left,
 * back-right, front-right.
 */
export const FOOTFALL_OFFSET: Record<LegId, number> = { bl: 0, fl: 6, br: 4, fr: 2 };

export const FOOTFALL_ORDER: readonly LegId[] = ["bl", "fl", "br", "fr"];

export interface Image {
  width: number;
  height: number;
  data: Buffer;
}
