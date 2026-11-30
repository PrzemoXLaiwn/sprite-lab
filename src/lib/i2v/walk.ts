// One side-view walk: optional profile, MiniMax clip, then the same cleanup as the v8 experiment.
import { spawn } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ffmpeg from "ffmpeg-static";
import sharp from "sharp";
import { AnimationQualityError } from "@/lib/image/animation-qa";
import { encodeGif, type AnimationResult } from "@/lib/image/animation";
import { addedParts, chooseCycle, contentBox, isSideView, keyAndClean, keyPixelCount, removeInteriorKey, sourcePalette, type Rgba } from "./postprocess";
import { sideProfile, walkClip } from "./provider";

export interface I2vWalkInput {
  reference: Buffer;
  prompt: string;
  deadline?: number;
}

async function rgbaOf(png: Buffer): Promise<Rgba> {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8Array(data), width: info.width, height: info.height };
}

async function pngOf(frame: Rgba): Promise<Buffer> {
  return sharp(frame.data, { raw: { width: frame.width, height: frame.height, channels: 4 } }).png().toBuffer();
}

async function onGreen(png: Buffer): Promise<Buffer> {
  const frame = await rgbaOf(png);
  const box = contentBox(keyAndClean(frame)) ?? { x0: 0, y0: 0, x1: frame.width - 1, y1: frame.height - 1 };
  const crop = await sharp(png).extract({ left: box.x0, top: box.y0, width: box.x1 - box.x0 + 1, height: box.y1 - box.y0 + 1 }).png().toBuffer();
  const meta = await sharp(crop).metadata();
  const scale = Math.round(640 * 0.72) / Math.max(meta.width ?? 1, meta.height ?? 1);
  const resized = await sharp(crop).resize(Math.max(2, Math.round((meta.width ?? 1) * scale)), Math.max(2, Math.round((meta.height ?? 1) * scale)), { kernel: "nearest" }).png().toBuffer();
  return sharp({ create: { width: 640, height: 640, channels: 3, background: { r: 0, g: 255, b: 0 } } })
    .composite([{ input: resized, gravity: "centre" }])
    .png()
    .toBuffer();
}

async function framesFrom(mp4: Buffer): Promise<Rgba[]> {
  const dir = await mkdtemp(join(tmpdir(), "i2v-"));
  try {
    const file = join(dir, "clip.mp4");
    await writeFile(file, mp4);
    await new Promise<void>((resolve, reject) => {
      if (!ffmpeg) return reject(new Error("ffmpeg is not available"));
      const child = spawn(ffmpeg, ["-y", "-i", file, "-vsync", "0", join(dir, "%04d.png")]);
      child.on("error", reject);
      child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error("could not read the walk video"))));
    });
    const names = (await readdir(dir)).filter((n) => n.endsWith(".png")).sort();
    const pngs = await Promise.all(names.map((n) => readFile(join(dir, n))));
    return Promise.all(pngs.map(async (png) => keyAndClean(await rgbaOf(png))));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function profileOrSource(reference: Buffer, deadline?: number): Promise<{ png: Buffer; cost: number; skipped: boolean }> {
  const source = await rgbaOf(reference);
  if (isSideView(source)) return { png: reference, cost: 0, skipped: true };
  let last = "";
  let cost = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    const made = await sideProfile(reference, deadline);
    cost += made.cost;
    const added = addedParts(source, await rgbaOf(made.png));
    if (added.length === 0) return { png: made.png, cost, skipped: false };
    last = added.map((p) => p.name).join(", ");
  }
  throw new AnimationQualityError(`the side profile added ${last || "objects"} that are not on the sprite`);
}

function reverseIfMoonwalk(frames: Rgba[], indices: number[]): number[] {
  const xs = indices.map((i) => {
    const box = contentBox(frames[i]);
    if (!box) return 0;
    const { data, width } = frames[i];
    let max = box.x0;
    for (let y = box.y1 - 3; y <= box.y1; y++) {
      for (let x = box.x0; x <= box.x1; x++) {
        if (data[(y * width + x) * 4 + 3] > 0 && x > max) max = x;
      }
    }
    return max;
  });
  const slides = xs.slice(1).map((x, i) => x - xs[i]).filter((s) => Math.abs(s) < 16);
  const sum = slides.reduce((a, b) => a + b, 0);
  return sum > 0 ? [...indices].reverse() : indices;
}

export async function makeI2vWalk(input: I2vWalkInput): Promise<{ anim: AnimationResult; cost: number; prompt: string }> {
  const profile = await profileOrSource(input.reference, input.deadline);
  const still = await onGreen(profile.png);
  const clip = await walkClip(still, input.deadline);
  const palette = sourcePalette(await rgbaOf(input.reference));
  const keyed = (await framesFrom(clip.mp4)).map((frame) => removeInteriorKey(frame, palette));
  const cycle = chooseCycle(keyed);
  if (!cycle.found || cycle.indices.length < 8) {
    throw new AnimationQualityError(cycle.reason || "walk cycle did not move");
  }
  const order = reverseIfMoonwalk(keyed, cycle.indices);
  const chosen = order.map((i) => keyed[i]);
  const green = chosen.reduce((n, frame) => n + keyPixelCount(frame, palette), 0);
  if (green > 0) throw new AnimationQualityError("green screen left inside the walk");
  const pngs = await Promise.all(chosen.map(pngOf));
  const meta = await sharp(pngs[0]).metadata();
  const fw = meta.width ?? 1;
  const fh = meta.height ?? 1;
  const sheetPng = await sharp({
    create: { width: fw * pngs.length, height: fh, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  }).composite(pngs.map((input, i) => ({ input, left: i * fw, top: 0 }))).png().toBuffer();
  const gif = await encodeGif(pngs, 8);
  const anim: AnimationResult = { sheetPng, gif, frameCount: pngs.length, frameWidth: fw, frameHeight: fh, frames: pngs, fps: 8 };
  return { anim, cost: profile.cost + clip.cost, prompt: profile.skipped ? "side-view walk" : "side profile, then walk" };
}
