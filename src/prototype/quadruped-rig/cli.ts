// Standalone entry for the quadruped walk prototype.
//   npx tsx scripts/rig-walk-prototype.ts
//   npx tsx scripts/rig-walk-prototype.ts --rig joints.json --out dir

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import ffmpegPath from "ffmpeg-static";
import { animateQuadruped } from "./pipeline";
import { rigToNormalized } from "./propose";
import { colorLabels } from "./segment";
import { readSilhouette } from "./silhouette";
import { loadRgba, savePng, spriteSheet } from "./raster";
import type { RigOverride } from "./types";

export interface CliArgs {
  fixture: string;
  out: string;
  rig?: string;
}

export function parseArgs(argv: string[]): CliArgs {
  const root = process.cwd();
  let fixture = path.join(root, "src/prototype/quadruped-rig/fixtures/cat-frame1.png");
  let out = path.join(root, "src/prototype/quadruped-rig/output");
  let rig: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--fixture") fixture = path.resolve(argv[++i] ?? "");
    else if (arg === "--out") out = path.resolve(argv[++i] ?? "");
    else if (arg === "--rig") rig = path.resolve(argv[++i] ?? "");
  }
  return { fixture, out, rig };
}

export async function runPrototype(args: CliArgs): Promise<void> {
  const image = await loadRgba(args.fixture);
  const override = args.rig ? (JSON.parse(readFileSync(args.rig, "utf8")) as RigOverride) : undefined;
  const walk = animateQuadruped(image, override);
  mkdirSync(path.join(args.out, "frames"), { recursive: true });
  const sheet = spriteSheet(walk.frames);
  await savePng(sheet, path.join(args.out, "sheet.png"));
  for (let i = 0; i < walk.frames.length; i++) {
    await savePng(walk.frames[i], path.join(args.out, "frames", `${String(i).padStart(2, "0")}.png`));
  }
  writeFileSync(path.join(args.out, "rig.json"), JSON.stringify(rigToNormalized(walk.rig), null, 2));
  writeFileSync(path.join(args.out, "detected.json"), JSON.stringify(rigToNormalized(walk.detected), null, 2));
  await savePng(colorLabels(image, readSilhouette(image).labels), path.join(args.out, "segments.png"));
  const gif = path.join(args.out, "walk.gif");
  encodeGif(path.join(args.out, "frames"), gif);
  const planted = walk.poses.map((pose) => {
    const ids = pose.stance === "fl+br" ? (["fl", "br"] as const) : (["fr", "bl"] as const);
    const offs = ids.map((id) => Math.abs(pose.legs[id].paw.y - walk.rig.groundY));
    return `${pose.index}:${pose.stance}:${offs.map((n) => n.toFixed(1)).join(",")}`;
  });
  console.log(JSON.stringify({
    frames: walk.frames.length,
    width: walk.frames[0].width,
    height: walk.frames[0].height,
    facing: walk.rig.facing,
    groundY: Math.round(walk.rig.groundY),
    filled: walk.filled,
    clipped: walk.clipped,
    planted,
    gif,
    sheet: path.join(args.out, "sheet.png"),
  }, null, 2));
}

function encodeGif(framesDir: string, gif: string): void {
  if (!ffmpegPath) throw new Error("ffmpeg-static did not provide a binary");
  execFileSync(ffmpegPath, [
    "-y",
    "-framerate", "8",
    "-i", path.join(framesDir, "%02d.png"),
    "-vf", "split[s0][s1];[s0]palettegen=reserve_transparent=1:stats_mode=diff[p];[s1][p]paletteuse=alpha_threshold=128:dither=none",
    "-loop", "0",
    gif,
  ], { stdio: "pipe" });
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  await runPrototype(parseArgs(argv));
}
