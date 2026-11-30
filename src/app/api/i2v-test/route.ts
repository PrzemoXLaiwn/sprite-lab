// Scratch route for round 3. Turnaround sheet, then a walk from the right-profile cell.
// Delete after the preview calls. Refuses production and does not touch billing.
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextResponse } from "next/server";
import sharp from "sharp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 90;

const TOKEN = "NepQI8j_mm2eEljci3mNxUIm-ibVqsmlB3RDtcz_Vyk";
const EXPIRES_AT = Date.parse("2026-12-01T06:00:00.000Z");
const RUNWARE_API = "https://api.runware.ai/v1";
const IMAGE_MODEL = "google:4@3";
const VIDEO_MODEL = "prunaai:p-video@2-pro";

const WALK =
  "locked static camera, side view, the character walks in place facing right, a smooth natural biped walk cycle, the legs clearly alternate, each foot lifts off the ground and plants, arms swing opposite the legs, the weapon stays in the same hand, if a robe or dress covers the legs each foot still steps out from under the hem and the hem swings with the step, looping, the same art style, flat solid green background including the gaps between the legs";

const SPRITES: Record<string, { file: string; pixel: boolean; subject: string }> = {
  knight: { file: "knight.png", pixel: true, subject: "armored knight with a sword and a shield" },
  witch: { file: "witch.png", pixel: true, subject: "witch in a pointed hat holding a broom and a staff" },
  fox: { file: "fox.png", pixel: false, subject: "cute fox mage in a purple hat and robe holding a staff" },
};

interface RunwareError { code?: string; message?: string; taskUUID?: string; parameter?: string; cost?: number }
interface RunwareBody { data?: Array<Record<string, unknown>>; errors?: RunwareError[] }

function tokenOk(given: string | null): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(TOKEN);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function refPath(file: string): string {
  return join(process.cwd(), "src/app/api/i2v-test/refs", file);
}

function errorText(errors: RunwareError[] | undefined): string {
  if (!errors?.length) return "Runware returned no task";
  return errors.map((e) => [e.code, e.parameter, e.message].filter(Boolean).join(" ")).join("; ").slice(0, 800);
}

function costOf(row?: Record<string, unknown>, err?: RunwareError): number | null {
  if (typeof row?.cost === "number") return row.cost;
  return typeof err?.cost === "number" ? err.cost : null;
}

async function runware(apiKey: string, tasks: unknown[], ms = 55_000): Promise<{ http: number; json: RunwareBody }> {
  const res = await fetch(RUNWARE_API, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify(tasks),
    signal: AbortSignal.timeout(ms),
  });
  const json = (await res.json().catch(() => ({}))) as RunwareBody;
  return { http: res.status, json };
}

function pick(json: RunwareBody, taskUUID: string) {
  return {
    row: json.data?.find((d) => d.taskUUID === taskUUID) ?? json.data?.[0],
    err: json.errors?.find((e) => e.taskUUID === taskUUID) ?? json.errors?.[0],
  };
}

function rotationPrompt(spec: { pixel: boolean; subject: string }): string {
  const style = spec.pixel ? "pixel art" : "2D game art";
  const names = [
    "front (facing the viewer)",
    "right side (profile, facing the right edge of the image)",
    "back (facing away from the viewer)",
    "left side (profile, facing the left edge of the image)",
  ];
  return [
    `Using the reference image, draw a 4-direction rotation sheet of EXACTLY this same ${style} sprite (${spec.subject}) for a top-down / isometric game.`,
    "Identical design, colors, proportions, outline, size and art style in every view. Standing in the same neutral pose — only the viewing direction changes. Held items stay in the same hand.",
    "Scale lock: every view is the same height. Do not zoom in on any view, and do not slide a view off the shared ground line.",
    "Every view is this same individual from that angle: same species, same hair, same skin, same outfit colours and the same accessories. A back view is the back of this character, not a different creature or costume.",
    "Layout: ONE row of exactly 4 views on one blank white page, side by side from left to right. Each figure is small and narrow — no wider than one sixth of the page — with a clear white gap wider than a figure between neighbours, so no two views ever touch or overlap. Every view is the same height and stands on the same invisible ground level.",
    ...names.map((n, i) => `View ${i + 1}: ${n}.`),
    "Exactly 4 figures on the page, each direction drawn once. Never draw a direction twice, never add mirrored copies, and no angles other than the 4 listed.",
    "Plain flat solid pure white background, like a blank sheet of paper. Do not draw any lines on the background: no grid, no guide lines, no boxes, no arrows, no labels or text of any kind, no ground, no shadows.",
  ].join("\n");
}

function allowedSheet(raw: string): URL | null {
  try {
    const url = new URL(raw);
    const host = url.hostname;
    if (url.protocol !== "https:") return null;
    if (host !== "im.runware.ai" && host !== "vm.runware.ai" && !host.endsWith(".runware.ai")) return null;
    return url;
  } catch {
    return null;
  }
}

async function profileOnGreen(png: Buffer, crop: { left: number; top: number; width: number; height: number } | null): Promise<Buffer> {
  const meta = await sharp(png).metadata();
  const sheetW = meta.width ?? 0;
  const sheetH = meta.height ?? 0;
  const rect = crop ?? { left: Math.floor(sheetW / 4), top: 0, width: Math.floor(sheetW / 4), height: sheetH };
  const { data, info } = await sharp(png).ensureAlpha().extract(rect).raw().toBuffer({ resolveWithObject: true });
  const w = info.width;
  const h = info.height;
  const bg = (p: number) => {
    const r = data[p], g = data[p + 1], b = data[p + 2], a = data[p + 3];
    if (a < 16) return true;
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    return mn >= 215 && mx - mn <= 36;
  };
  const seen = new Uint8Array(w * h);
  const stack: number[] = [];
  const push = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const p = y * w + x;
    if (seen[p] || !bg(p * 4)) return;
    seen[p] = 1;
    stack.push(p);
  };
  for (let x = 0; x < w; x++) { push(x, 0); push(x, h - 1); }
  for (let y = 0; y < h; y++) { push(0, y); push(w - 1, y); }
  while (stack.length) {
    const p = stack.pop()!;
    const x = p % w;
    const y = (p - x) / w;
    push(x - 1, y); push(x + 1, y); push(x, y - 1); push(x, y + 1);
  }
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (seen[y * w + x]) continue;
    if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y;
  }
  if (x1 < x0) throw new Error("profile cell is empty");
  const cw = x1 - x0 + 1;
  const ch = y1 - y0 + 1;
  const scale = Math.max(1, Math.round(460 / Math.max(cw, ch)));
  const rgba = Buffer.alloc(cw * ch * 4);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const s = ((y0 + y) * w + (x0 + x)) * 4;
      const d = (y * cw + x) * 4;
      if (seen[(y0 + y) * w + (x0 + x)]) { rgba[d + 3] = 0; continue; }
      rgba[d] = data[s]; rgba[d + 1] = data[s + 1]; rgba[d + 2] = data[s + 2]; rgba[d + 3] = 255;
    }
  }
  const scaled = await sharp(rgba, { raw: { width: cw, height: ch, channels: 4 } })
    .resize(cw * scale, ch * scale, { kernel: "nearest" })
    .png()
    .toBuffer();
  return sharp({ create: { width: 640, height: 640, channels: 3, background: { r: 0, g: 255, b: 0 } } })
    .composite([{ input: scaled, gravity: "centre" }])
    .png()
    .toBuffer();
}

async function uploadStill(apiKey: string, png: Buffer): Promise<{ image: string } | { error: string; cost: number | null }> {
  const taskUUID = randomUUID();
  const { http, json } = await runware(apiKey, [{ taskType: "imageUpload", taskUUID, image: `data:image/png;base64,${png.toString("base64")}` }]);
  const { row, err } = pick(json, taskUUID);
  const imageUUID = typeof row?.imageUUID === "string" ? row.imageUUID : null;
  if (!err && imageUUID) return { image: imageUUID };
  const imageURL = typeof row?.imageURL === "string" ? row.imageURL : null;
  if (!err && imageURL) return { image: imageURL };
  return { error: err ? errorText([err]) : `image upload HTTP ${http}`, cost: costOf(row, err) };
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const noStore = { headers: { "Cache-Control": "no-store" } };
  if (!tokenOk(url.searchParams.get("token"))) return NextResponse.json({ error: "unauthorized" }, { status: 401, ...noStore });
  if (Date.now() > EXPIRES_AT) return NextResponse.json({ error: "expired" }, { status: 410, ...noStore });
  if (process.env.VERCEL_ENV === "production") return NextResponse.json({ error: "disabled" }, { status: 403, ...noStore });
  if (url.searchParams.get("check") === "1") {
    const files = Object.entries(SPRITES).map(([name, spec]) => {
      const buf = readFileSync(refPath(spec.file));
      return { name, bytes: buf.length, sha256: createHash("sha256").update(buf).digest("hex") };
    });
    return NextResponse.json({ files }, noStore);
  }
  const apiKey = process.env.RUNWARE_API_KEY;
  if (!apiKey) return NextResponse.json({ error: "RUNWARE_API_KEY is not set on this deployment" }, { status: 500 });
  const sprite = url.searchParams.get("sprite") ?? "";
  const spec = SPRITES[sprite];
  const action = url.searchParams.get("action");
  const task = url.searchParams.get("task");
  if (task && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(task)) {
    return NextResponse.json({ error: "bad task id" }, { status: 400 });
  }

  try {
    if (task) {
      const deadline = Date.now() + 12_000;
      let last: Record<string, unknown> | undefined;
      while (Date.now() < deadline) {
        const { json } = await runware(apiKey, [{ taskType: "getResponse", taskUUID: task }], 20_000);
        const { row, err } = pick(json, task);
        if (err) return NextResponse.json({ status: "error", sprite, taskUUID: task, error: errorText([err]), cost: costOf(row, err), videoURL: null }, noStore);
        last = row;
        const videoURL = typeof row?.videoURL === "string" ? row.videoURL : null;
        const status = typeof row?.status === "string" ? row.status : undefined;
        if (videoURL && (status === "success" || !status)) {
          return NextResponse.json({ status: "success", sprite, taskUUID: task, videoURL, cost: costOf(row), model: VIDEO_MODEL }, noStore);
        }
        if (status === "error" || status === "failed") {
          return NextResponse.json({ status: "error", sprite, taskUUID: task, error: typeof row?.message === "string" ? row.message : status, cost: costOf(row), videoURL: null }, noStore);
        }
        await new Promise((r) => setTimeout(r, 3000));
      }
      return NextResponse.json({ status: "processing", sprite, taskUUID: task, progress: typeof last?.progress === "number" ? last.progress : null, cost: null, videoURL: null }, noStore);
    }

    if (!spec) return NextResponse.json({ error: "sprite must be knight, witch or fox" }, { status: 400 });

    if (action === "turn") {
      const taskUUID = randomUUID();
      const png = readFileSync(refPath(spec.file));
      const { http, json } = await runware(apiKey, [{
        taskType: "imageInference",
        taskUUID,
        model: IMAGE_MODEL,
        positivePrompt: rotationPrompt(spec).slice(0, 2900),
        referenceImages: [`data:image/png;base64,${png.toString("base64")}`],
        width: 1024,
        height: 1024,
        numberResults: 1,
        outputType: "URL",
        outputFormat: "PNG",
        includeCost: true,
      }]);
      const { row, err } = pick(json, taskUUID);
      const imageURL = typeof row?.imageURL === "string" ? row.imageURL : null;
      if (err || !imageURL) {
        return NextResponse.json({ status: "error", action, sprite, taskUUID, error: err ? errorText([err]) : `image HTTP ${http}`, cost: costOf(row, err), imageURL: null }, { status: 502, ...noStore });
      }
      console.info("[i2v-test] turn", sprite, taskUUID, costOf(row));
      return NextResponse.json({ status: "success", action, sprite, taskUUID, imageURL, cost: costOf(row), model: IMAGE_MODEL, width: row?.width ?? null, height: row?.height ?? null }, noStore);
    }

    if (action === "walk") {
      const sheet = allowedSheet(url.searchParams.get("sheet") ?? "");
      if (!sheet) return NextResponse.json({ error: "sheet must be a runware https url" }, { status: 400 });
      const nums = ["left", "top", "width", "height"].map((k) => Number(url.searchParams.get(k)));
      const crop = nums.every((n) => Number.isInteger(n) && n >= 0) && nums[2] > 8 && nums[3] > 8
        ? { left: nums[0], top: nums[1], width: nums[2], height: nums[3] }
        : null;
      const sheetRes = await fetch(sheet, { signal: AbortSignal.timeout(20_000) });
      if (!sheetRes.ok) return NextResponse.json({ error: `sheet download ${sheetRes.status}` }, { status: 502 });
      const sheetPng = Buffer.from(await sheetRes.arrayBuffer());
      const green = await profileOnGreen(sheetPng, crop);
      const uploaded = await uploadStill(apiKey, green);
      if ("error" in uploaded) {
        return NextResponse.json({ status: "error", stage: "upload", sprite, error: uploaded.error, cost: uploaded.cost, videoURL: null }, { status: 502, ...noStore });
      }
      const taskUUID = randomUUID();
      const { http, json } = await runware(apiKey, [{
        taskType: "videoInference",
        taskUUID,
        model: VIDEO_MODEL,
        positivePrompt: WALK,
        resolution: "480p",
        duration: 5,
        settings: { mode: "cost", promptUpsampling: "off" },
        inputs: { frameImages: [{ image: uploaded.image, frame: "first" }, { image: uploaded.image, frame: "last" }] },
        outputFormat: "MP4",
        deliveryMethod: "async",
        includeCost: true,
      }]);
      const { row, err } = pick(json, taskUUID);
      if (err || (http < 200 || http >= 300)) {
        return NextResponse.json({ status: "error", sprite, taskUUID, error: err ? errorText([err]) : `video HTTP ${http}`, cost: costOf(row, err), videoURL: null }, { status: 502, ...noStore });
      }
      console.info("[i2v-test] walk", sprite, taskUUID);
      const videoURL = typeof row?.videoURL === "string" ? row.videoURL : null;
      if (videoURL) return NextResponse.json({ status: "success", sprite, taskUUID, videoURL, cost: costOf(row), model: VIDEO_MODEL }, noStore);
      return NextResponse.json({ status: "processing", sprite, taskUUID, model: VIDEO_MODEL, cost: null, videoURL: null }, noStore);
    }

    return NextResponse.json({ error: "action must be turn or walk" }, { status: 400 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "request failed";
    return NextResponse.json({ status: "error", error: message.slice(0, 300), cost: null }, { status: 502 });
  }
}
