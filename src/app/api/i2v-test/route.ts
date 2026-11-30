// Scratch route for round 7. One profile and one walk per call.
// Delete after the preview calls. Refuses production and does not touch billing.
import { randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { NextResponse } from "next/server";
import sharp from "sharp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 90;

const TOKEN = "J1WjXm-lR0izrC0ng_zLzerpr3R1Ai3FzSzttEex08s";
const EXPIRES_AT = Date.parse("2026-12-02T00:00:00.000Z");
const RUNWARE_API = "https://api.runware.ai/v1";
const IMAGE_MODEL = "google:4@3";

const WALK = [
  "locked static camera, side view, this same character walks in place facing right.",
  "Full natural steps: each foot or paw reaches forward, plants from heel to toe, then pushes back.",
  "The legs alternate. Between steps the feet pass under the body.",
  "Arms, wings or a free foreleg swing opposite the stepping leg.",
  "Anything held stays in the same hand and stays in front of the body or behind it, never through the torso.",
  "The body stays relaxed, not stiff or robotic. Looping.",
  "Same art style and the same palette. Flat solid green background.",
  "No scenery, no new objects, no second character, no added clothing.",
].join(" ");

const MODELS: Record<string, Record<string, unknown>> = {
  "minimax:h3@lite": { model: "minimax:h3@lite", resolution: "480p", duration: 4 },
  "vidu:3@2": {
    model: "vidu:3@2",
    width: 720,
    height: 1280,
    duration: 4,
    providerSettings: { vidu: { movementAmplitude: "large", bgm: false } },
  },
  "bytedance:seedance@2.5-flash": { model: "bytedance:seedance@2.5-flash", resolution: "480p", duration: 4 },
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

function refsDir(): string {
  return join(process.cwd(), "src/app/api/i2v-test/refs");
}

function spriteFile(name: string): string | null {
  if (!/^[a-z0-9-]{1,40}$/.test(name)) return null;
  const file = join(refsDir(), `${name}.png`);
  try {
    readFileSync(file);
    return file;
  } catch {
    return null;
  }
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

function profilePrompt(retry: boolean): string {
  const base = [
    "Using the reference image, draw this exact character once.",
    "Strict side profile facing the right edge. The nose points right. Only one eye is visible.",
    "A tail, cape, shield or pack stays behind the body, on the left. A weapon points right, in front of the body.",
    "Both legs, or every paw, are visible and apart, with the feet on the ground.",
    "Do not add clothing, colours, collars or accessories that are not in the reference.",
    "Same art style and the same palette. Plain flat solid white background.",
    "No text, no ground, no shadow, no scenery, no second figure.",
  ];
  if (retry) {
    base.push("The previous drawing added colours or parts that are not in the reference. Remove every added part. Use only colours that already appear on the reference.");
  }
  return base.join(" ");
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

async function greenStill(png: Buffer, canvasW: number, canvasH: number): Promise<Buffer> {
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
  const target = Math.round(Math.min(canvasW, canvasH) * 0.72);
  const scale = target / Math.max(cw, ch);
  const sw = Math.max(2, Math.round(cw * scale));
  const sh = Math.max(2, Math.round(ch * scale));
  const scaled = await sharp(rgba, { raw: { width: cw, height: ch, channels: 4 } })
    .resize(sw, sh, { kernel: "nearest" })
    .png()
    .toBuffer();
  return sharp({ create: { width: canvasW, height: canvasH, channels: 3, background: { r: 0, g: 255, b: 0 } } })
    .composite([{ input: scaled, gravity: "centre" }])
    .png()
    .toBuffer();
}

async function uploadStill(apiKey: string, png: Buffer): Promise<{ image: string; cost: number | null } | { error: string; cost: number | null }> {
  const taskUUID = randomUUID();
  const { http, json } = await runware(apiKey, [{ taskType: "imageUpload", taskUUID, image: `data:image/png;base64,${png.toString("base64")}` }]);
  const { row, err } = pick(json, taskUUID);
  const imageUUID = typeof row?.imageUUID === "string" ? row.imageUUID : null;
  if (!err && imageUUID) return { image: imageUUID, cost: costOf(row, err) };
  const imageURL = typeof row?.imageURL === "string" ? row.imageURL : null;
  if (!err && imageURL) return { image: imageURL, cost: costOf(row, err) };
  return { error: err ? errorText([err]) : `image upload HTTP ${http}`, cost: costOf(row, err) };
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
    if (action === "sprites") {
      const names = readdirSync(refsDir()).filter((f) => f.endsWith(".png")).map((f) => f.slice(0, -4)).sort();
      return NextResponse.json({ names }, noStore);
    }

    if (task) {
      const deadline = Date.now() + 12_000;
      let last: Record<string, unknown> | undefined;
      while (Date.now() < deadline) {
        const { json } = await runware(apiKey, [{ taskType: "getResponse", taskUUID: task }], 20_000);
        const { row, err } = pick(json, task);
        if (err) return NextResponse.json({ status: "error", taskUUID: task, error: errorText([err]), cost: costOf(row, err), videoURL: null, imageURL: null }, noStore);
        last = row;
        const videoURL = typeof row?.videoURL === "string" ? row.videoURL : null;
        const imageURL = typeof row?.imageURL === "string" ? row.imageURL : null;
        const status = typeof row?.status === "string" ? row.status : undefined;
        if ((videoURL || imageURL) && (status === "success" || !status)) {
          return NextResponse.json({ status: "success", taskUUID: task, videoURL, imageURL, cost: costOf(row) }, noStore);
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

    if (action === "profile") {
      if (!file) return NextResponse.json({ error: "unknown sprite" }, { status: 400 });
      const taskUUID = randomUUID();
      const png = readFileSync(file);
      const { http, json } = await runware(apiKey, [{
        taskType: "imageInference",
        taskUUID,
        model: IMAGE_MODEL,
        positivePrompt: profilePrompt(url.searchParams.get("attempt") === "2"),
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
      return NextResponse.json({ status: "success", action, sprite, taskUUID, imageURL, cost: costOf(row), model: IMAGE_MODEL }, noStore);
    }

    if (action === "walk") {
      const model = url.searchParams.get("model") ?? "";
      const spec = MODELS[model];
      if (!spec) return NextResponse.json({ error: "model not allowed" }, { status: 400 });
      const image = allowedImage(url.searchParams.get("image") ?? "");
      if (!image) return NextResponse.json({ error: "image must be a runware https url" }, { status: 400 });
      const fetched = await fetch(image, { signal: AbortSignal.timeout(30_000) });
      if (!fetched.ok) return NextResponse.json({ error: `profile download ${fetched.status}` }, { status: 502 });
      const downloaded = Buffer.from(await fetched.arrayBuffer());
      const png = (url.searchParams.get("flip") === "1"
        ? await sharp(downloaded).flop().png().toBuffer()
        : downloaded) as Buffer;
      const wide = model === "vidu:3@2";
      const still = await greenStill(png, wide ? 720 : 640, wide ? 1280 : 640);
      const uploaded = await uploadStill(apiKey, still);
      if ("error" in uploaded) {
        return NextResponse.json({ status: "error", action, sprite, model, error: uploaded.error, cost: uploaded.cost, videoURL: null }, { status: 502, ...noStore });
      }
      const taskUUID = randomUUID();
      const { http, json } = await runware(apiKey, [{
        taskType: "videoInference",
        taskUUID,
        ...spec,
        positivePrompt: WALK,
        inputs: { frameImages: [{ image: uploaded.image, frame: "first" }, { image: uploaded.image, frame: "last" }] },
        outputFormat: "MP4",
        deliveryMethod: "async",
        includeCost: true,
        numberResults: 1,
      }]);
      const { row, err } = pick(json, taskUUID);
      if (err) {
        return NextResponse.json({ status: "error", action, sprite, model, taskUUID, error: errorText([err]), cost: costOf(row, err), uploadCost: uploaded.cost, videoURL: null }, { status: 502, ...noStore });
      }
      const videoURL = typeof row?.videoURL === "string" ? row.videoURL : null;
      return NextResponse.json({
        status: videoURL ? "success" : "processing",
        action, sprite, model, taskUUID, videoURL,
        cost: costOf(row),
        uploadCost: uploaded.cost,
      }, noStore);
    }

    return NextResponse.json({ error: "action must be sprites, profile or walk" }, { status: 400 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "request failed";
    return NextResponse.json({ error: message.slice(0, 400) }, { status: 500, ...noStore });
  }
}
