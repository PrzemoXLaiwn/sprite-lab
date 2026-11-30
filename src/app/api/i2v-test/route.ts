// Scratch route for round 9. Delete after the preview calls. Refuses production.
import { randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextResponse } from "next/server";
import sharp from "sharp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 90;

const TOKEN = "bEWwuvxs2CCemK56gxRHWMaUzJO6joQf";
const EXPIRES_AT = Date.parse("2026-12-02T00:00:00.000Z");
const RUNWARE_API = "https://api.runware.ai/v1";

const PROFILE = [
  "Using the reference image, draw this exact character once, the same outfit and the same props only.",
  "Strict side profile facing the right edge. The nose points right.",
  "Do NOT add shields, tails, wings, weapons, collars, backpacks, hats or any object that is not already in the reference.",
  "If the reference has no weapon, draw no weapon. If it has no tail, draw no tail. If it has no wings, draw no wings.",
  "Both legs, or every paw, are visible and apart. Same art style and the same palette.",
  "Plain flat solid white background. No text, no ground, no shadow, no second figure.",
].join(" ");

const WALK = [
  "locked static camera, side view, this same character walks in place facing right.",
  "Full natural steps: each foot or paw reaches forward, plants from heel to toe, then pushes back.",
  "The legs alternate. Arms or a free foreleg swing opposite the stepping leg.",
  "Anything held stays in the same hand and stays in front of the body or behind it, never through the torso.",
  "Do not add new objects. The body stays relaxed. Looping. Same art style. Flat solid green background.",
].join(" ");

interface RunwareError { code?: string; message?: string; taskUUID?: string; parameter?: string; cost?: number }
interface RunwareBody { data?: Array<Record<string, unknown>>; errors?: RunwareError[] }

function tokenOk(given: string | null): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(TOKEN);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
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

function spriteFile(name: string): string | null {
  if (!/^(witch|rat|skeleton)$/.test(name)) return null;
  const file = join(process.cwd(), "src/app/api/i2v-test/refs", `${name}.png`);
  try {
    readFileSync(file);
    return file;
  } catch {
    return null;
  }
}

function allowedImage(raw: string): URL | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:") return null;
    if (url.hostname !== "im.runware.ai" && !url.hostname.endsWith(".runware.ai")) return null;
    return url;
  } catch {
    return null;
  }
}

async function greenStill(png: Buffer): Promise<Buffer> {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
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
  if (x1 < x0) throw new Error("profile is empty");
  const cw = x1 - x0 + 1;
  const ch = y1 - y0 + 1;
  const rgba = Buffer.alloc(cw * ch * 4);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const s = ((y0 + y) * w + (x0 + x)) * 4;
      const d = (y * cw + x) * 4;
      if (seen[(y0 + y) * w + (x0 + x)]) continue;
      rgba[d] = data[s]; rgba[d + 1] = data[s + 1]; rgba[d + 2] = data[s + 2]; rgba[d + 3] = 255;
    }
  }
  const target = Math.round(640 * 0.72);
  const scale = target / Math.max(cw, ch);
  const sw = Math.max(2, Math.round(cw * scale));
  const sh = Math.max(2, Math.round(ch * scale));
  const scaled = await sharp(rgba, { raw: { width: cw, height: ch, channels: 4 } }).resize(sw, sh, { kernel: "nearest" }).png().toBuffer();
  return sharp({ create: { width: 640, height: 640, channels: 3, background: { r: 0, g: 255, b: 0 } } })
    .composite([{ input: scaled, gravity: "centre" }])
    .png()
    .toBuffer();
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const noStore = { headers: { "Cache-Control": "no-store" } };
  if (!tokenOk(url.searchParams.get("token"))) return NextResponse.json({ error: "unauthorized" }, { status: 401, ...noStore });
  if (Date.now() > EXPIRES_AT) return NextResponse.json({ error: "expired" }, { status: 410, ...noStore });
  if (process.env.VERCEL_ENV === "production") return NextResponse.json({ error: "disabled" }, { status: 403, ...noStore });
  const apiKey = process.env.RUNWARE_API_KEY;
  if (!apiKey) return NextResponse.json({ error: "RUNWARE_API_KEY is not set on this deployment" }, { status: 500 });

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
        if (err) return NextResponse.json({ status: "error", taskUUID: task, error: errorText([err]), cost: costOf(row, err), videoURL: null }, noStore);
        last = row;
        const videoURL = typeof row?.videoURL === "string" ? row.videoURL : null;
        const status = typeof row?.status === "string" ? row.status : undefined;
        if (videoURL && (status === "success" || !status)) {
          return NextResponse.json({ status: "success", taskUUID: task, videoURL, cost: costOf(row) }, noStore);
        }
        if (status === "error" || status === "failed") {
          return NextResponse.json({ status: "error", taskUUID: task, error: typeof row?.message === "string" ? row.message : status, cost: costOf(row), videoURL: null }, noStore);
        }
        await new Promise((r) => setTimeout(r, 3000));
      }
      return NextResponse.json({ status: "processing", taskUUID: task, progress: typeof last?.progress === "number" ? last.progress : null, cost: null, videoURL: null }, noStore);
    }

    const sprite = url.searchParams.get("sprite") ?? "";
    const file = spriteFile(sprite);
    if (!file) return NextResponse.json({ error: "unknown sprite" }, { status: 400 });

    if (action === "profile") {
      const taskUUID = randomUUID();
      const png = readFileSync(file);
      const { http, json } = await runware(apiKey, [{
        taskType: "imageInference",
        taskUUID,
        model: "google:4@3",
        positivePrompt: PROFILE,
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
        return NextResponse.json({ status: "error", sprite, taskUUID, error: err ? errorText([err]) : `image HTTP ${http}`, cost: costOf(row, err), imageURL: null }, { status: 502, ...noStore });
      }
      return NextResponse.json({ status: "success", sprite, taskUUID, imageURL, cost: costOf(row), model: "google:4@3" }, noStore);
    }

    if (action === "walk") {
      const image = allowedImage(url.searchParams.get("image") ?? "");
      if (!image) return NextResponse.json({ error: "image must be a runware https url" }, { status: 400 });
      const fetched = await fetch(image, { signal: AbortSignal.timeout(30_000) });
      if (!fetched.ok) return NextResponse.json({ error: `profile download ${fetched.status}` }, { status: 502 });
      const still = await greenStill(Buffer.from(await fetched.arrayBuffer()) as Buffer);
      const uploadId = randomUUID();
      const uploaded = await runware(apiKey, [{ taskType: "imageUpload", taskUUID: uploadId, image: `data:image/png;base64,${still.toString("base64")}` }]);
      const up = pick(uploaded.json, uploadId);
      const imageRef = (typeof up.row?.imageUUID === "string" && up.row.imageUUID) || (typeof up.row?.imageURL === "string" && up.row.imageURL) || "";
      if (up.err || !imageRef) {
        return NextResponse.json({ status: "error", sprite, error: up.err ? errorText([up.err]) : "image upload failed", cost: costOf(up.row, up.err), videoURL: null }, { status: 502, ...noStore });
      }
      const taskUUID = randomUUID();
      const { json } = await runware(apiKey, [{
        taskType: "videoInference",
        taskUUID,
        model: "minimax:h3@lite",
        resolution: "480p",
        duration: 4,
        positivePrompt: WALK,
        inputs: { frameImages: [{ image: imageRef, frame: "first" }, { image: imageRef, frame: "last" }] },
        outputFormat: "MP4",
        deliveryMethod: "async",
        includeCost: true,
        numberResults: 1,
      }]);
      const { row, err } = pick(json, taskUUID);
      if (err) {
        return NextResponse.json({ status: "error", sprite, model: "minimax:h3@lite", taskUUID, error: errorText([err]), cost: costOf(row, err), videoURL: null }, { status: 502, ...noStore });
      }
      const videoURL = typeof row?.videoURL === "string" ? row.videoURL : null;
      return NextResponse.json({
        status: videoURL ? "success" : "processing",
        sprite, model: "minimax:h3@lite", taskUUID, videoURL, cost: costOf(row),
      }, noStore);
    }

    return NextResponse.json({ error: "action must be profile or walk" }, { status: 400 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "request failed";
    return NextResponse.json({ error: message.slice(0, 400) }, { status: 500, ...noStore });
  }
}
