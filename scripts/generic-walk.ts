// Runs the same automatic walk on every test sprite. No per-sprite joint edits.
//   npx tsx scripts/generic-walk.ts
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import ffmpegPath from "ffmpeg-static";
import { animateParts } from "../src/prototype/quadruped-rig/generic-pipeline";
import { animateQuadruped } from "../src/prototype/quadruped-rig/pipeline";
import { empty, savePng, spriteSheet } from "../src/prototype/quadruped-rig/raster";
import type { Image } from "../src/prototype/quadruped-rig/types";

const root = process.cwd();
const outRoot = path.join(root, "src/prototype/quadruped-rig/output/generic");

async function load(file: string): Promise<Image> {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data: new Uint8Array(data) };
}

async function sprites(): Promise<Array<{ id: string; image: Image }>> {
  const dogPath = path.join(outRoot, "_sources", "dog.png");
  const witchPath = path.join(outRoot, "_sources", "witch.png");
  mkdirSync(path.dirname(dogPath), { recursive: true });
  if (!ffmpegPath) throw new Error("ffmpeg-static did not provide a binary");
  execFileSync(ffmpegPath, ["-y", "-i", path.join(root, "public/showcase/anim-dog-jump.gif"), "-frames:v", "1", dogPath], { stdio: "pipe" });
  await sharp(path.join(root, "public/showcase/sheet-witch-walk.png"))
    .extract({ left: 0, top: 0, width: 256, height: 256 })
    .png()
    .toFile(witchPath);
  return [
    { id: "cat", image: await load(path.join(root, "src/prototype/quadruped-rig/fixtures/cat-frame1.png")) },
    { id: "dog", image: await load(dogPath) },
    { id: "witch", image: await load(witchPath) },
    { id: "knight", image: await load(path.join(root, "public/showcase/knight.png")) },
    { id: "fox", image: await load(path.join(root, "public/showcase/fox-mage.png")) },
  ];
}

function encodeGif(framesDir: string, gif: string, pattern = "%02d.png"): void {
  if (!ffmpegPath) throw new Error("ffmpeg-static did not provide a binary");
  execFileSync(ffmpegPath, [
    "-y",
    "-framerate", "8",
    "-i", path.join(framesDir, pattern),
    "-vf", "split[s0][s1];[s0]palettegen=reserve_transparent=1:stats_mode=diff[p];[s1][p]paletteuse=alpha_threshold=128:dither=none",
    "-loop", "0",
    gif,
  ], { stdio: "pipe" });
}

function fitHeight(image: Image, height: number): Image {
  const width = Math.max(1, Math.round(image.width * (height / image.height)));
  const out = empty(width, height);
  for (let y = 0; y < height; y++) {
    const sy = Math.min(image.height - 1, Math.floor(y * image.height / height));
    for (let x = 0; x < width; x++) {
      const sx = Math.min(image.width - 1, Math.floor(x * image.width / width));
      const si = (sy * image.width + sx) * 4;
      const di = (y * width + x) * 4;
      out.data[di] = image.data[si];
      out.data[di + 1] = image.data[si + 1];
      out.data[di + 2] = image.data[si + 2];
      out.data[di + 3] = image.data[si + 3];
    }
  }
  return out;
}

async function main(): Promise<void> {
  const set = await sprites();
  const walks: Array<{ id: string; frames: Image[] }> = [];
  const report: Array<Record<string, unknown>> = [];
  for (const sprite of set) {
    const cut = animateParts(sprite.image);
    const walk = animateQuadruped(sprite.image);
    const dir = path.join(outRoot, sprite.id);
    mkdirSync(path.join(dir, "frames"), { recursive: true });
    await savePng(spriteSheet(walk.frames), path.join(dir, "sheet.png"));
    for (let i = 0; i < walk.frames.length; i++) {
      await savePng(walk.frames[i], path.join(dir, "frames", `${String(i).padStart(2, "0")}.png`));
    }
    encodeGif(path.join(dir, "frames"), path.join(dir, "walk.gif"));
    walks.push({ id: sprite.id, frames: walk.frames });
    report.push({
      id: sprite.id,
      classification: cut.classification,
      notes: cut.notes,
      filled: walk.filled,
      clipped: walk.clipped,
      size: `${walk.frames[0].width}x${walk.frames[0].height}`,
    });
    console.log(sprite.id, cut.notes.join(" | "));
  }

  const cellH = 180;
  const gap = 12;
  const fitted = walks.map((walk) => walk.frames.map((frame) => fitHeight(frame, cellH)));
  const rowW = fitted.reduce((sum, frames) => sum + frames[0].width, 0) + gap * (fitted.length + 1);
  const gridDir = path.join(outRoot, "grid-frames");
  mkdirSync(gridDir, { recursive: true });
  for (let i = 0; i < 8; i++) {
    const frame = empty(rowW, cellH + gap * 2);
    let x = gap;
    for (const frames of fitted) {
      const cell = frames[i];
      for (let y = 0; y < cell.height; y++) {
        for (let cx = 0; cx < cell.width; cx++) {
          const si = (y * cell.width + cx) * 4;
          if (cell.data[si + 3] < 16) continue;
          const di = ((y + gap) * rowW + x + cx) * 4;
          frame.data[di] = cell.data[si];
          frame.data[di + 1] = cell.data[si + 1];
          frame.data[di + 2] = cell.data[si + 2];
          frame.data[di + 3] = cell.data[si + 3];
        }
      }
      x += cell.width + gap;
    }
    await savePng(frame, path.join(gridDir, `${String(i).padStart(2, "0")}.png`));
  }
  encodeGif(gridDir, path.join(outRoot, "grid.gif"));
  writeFileSync(path.join(outRoot, "report.json"), JSON.stringify(report, null, 2));
  console.log("wrote", path.join(outRoot, "grid.gif"));
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.stack : err);
  process.exit(1);
});
