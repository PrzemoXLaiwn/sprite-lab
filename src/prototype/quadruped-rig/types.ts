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

export type StancePair = "fl+br" | "fr+bl";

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

/** Diagonal pairs step together. FL+BR lead; FR+BL are half a cycle later. */
export const PAIR_OFFSET: Record<LegId, number> = { fl: 0, br: 0, fr: 4, bl: 4 };

export interface Image {
  width: number;
  height: number;
  data: Buffer;
}
