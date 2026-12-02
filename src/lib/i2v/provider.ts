// Runware calls for one side-profile still and one MiniMax walk clip.
// Each billed call is written to provider_calls before we return, including
// when a later step (download, or ffmpeg in the caller) fails. Classification
// matches logRunware: an explicit Runware error is $0; a timeout keeps the
// list price, because the task may have been billed anyway.
import { canSpend, recordProviderCall } from "@/lib/billing/ledger";
import { passTimeoutMs } from "@/lib/services/animation-budget";

const API = "https://api.runware.ai/v1";
export const PROFILE_USD = 0.0692;
export const VIDEO_USD = 0.05;

const PROFILE_PROMPT = [
  "Using the reference image, draw this exact character once, the same outfit and the same props only.",
  "Strict side profile facing the right edge. The nose points right.",
  "Do NOT add shields, tails, wings, weapons, collars, backpacks or any object that is not already in the reference.",
  "If the reference has no weapon, draw no weapon. If it has no tail, draw no tail. If it has no wings, draw no wings.",
  "Both legs, or every paw, are visible and apart. Same art style and the same palette.",
  "Plain flat solid white background. No text, no ground, no shadow, no second figure.",
].join(" ");

const WALK_PROMPT = [
  "locked static camera, side view, this same character walks in place facing right.",
  "Full natural steps: each foot or paw reaches forward, plants from heel to toe, then pushes back.",
  "The legs alternate. Arms or a free foreleg swing opposite the stepping leg.",
  "Anything held stays in the same hand and never passes through the torso.",
  "Do not add new objects. Same art style. Flat solid green background. Looping.",
].join(" ");

interface Row { imageURL?: string; videoURL?: string; imageUUID?: string; cost?: number; status?: string; taskUUID?: string }
interface Body { data?: Row[]; errors?: Array<{ code?: string; message?: string; cost?: number }> }

async function call(apiKey: string, tasks: unknown[], ms: number): Promise<Body> {
  const res = await fetch(API, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify(tasks),
    signal: AbortSignal.timeout(ms),
  });
  return (await res.json().catch(() => ({}))) as Body;
}

function fail(body: Body, fallback: string): never {
  const e = body.errors?.[0];
  throw new Error(`Runware ${e?.code ?? "error"}: ${e?.message ?? fallback}`);
}

function logI2v(o: { task: string; model: string; size: string; started: number; taskUUID: string; listPrice: number; reported?: number | null; err?: unknown }): void {
  const msg = o.err instanceof Error ? o.err.message : o.err ? String(o.err) : undefined;
  const timeout = !!msg && /abort|timeout|timed out|ECONNRESET|fetch failed|socket/i.test(msg);
  const moderated = !!msg && /invalidProviderContent|moderation|flagged/i.test(msg);
  const providerError = !!msg && /^Runware /.test(msg) && !/download failed/.test(msg);
  recordProviderCall({
    provider: "runware",
    model: o.model,
    task: o.task,
    size: o.size,
    outcome: !msg ? "ok" : timeout ? "timeout" : moderated ? "moderated" : "error",
    costUsd: o.reported ?? null,
    estCostUsd: msg && providerError && !timeout ? 0 : o.listPrice,
    latencyMs: Date.now() - o.started,
    providerTaskId: o.taskUUID,
    error: msg,
  });
}

export async function sideProfile(reference: Buffer, deadline?: number): Promise<{ png: Buffer; cost: number }> {
  if (!canSpend(PROFILE_USD)) throw new Error("walk profile would cross the operation cost cap");
  const apiKey = process.env.RUNWARE_API_KEY;
  if (!apiKey) throw new Error("RUNWARE_API_KEY is not set");
  const ms = deadline !== undefined ? Math.max(15_000, passTimeoutMs(deadline)) : 55_000;
  const taskUUID = crypto.randomUUID();
  const started = Date.now();
  let reported: number | null = null;
  try {
    const body = await call(apiKey, [{
      taskType: "imageInference",
      taskUUID,
      model: "google:4@3",
      positivePrompt: PROFILE_PROMPT,
      referenceImages: [`data:image/png;base64,${reference.toString("base64")}`],
      width: 1024,
      height: 1024,
      numberResults: 1,
      outputType: "URL",
      outputFormat: "PNG",
      includeCost: true,
    }], ms);
    const row = body.data?.[0];
    if (!row?.imageURL) fail(body, "no profile");
    reported = typeof row.cost === "number" ? row.cost : null;
    const img = await fetch(row.imageURL, { signal: AbortSignal.timeout(ms) });
    if (!img.ok) throw new Error(`profile download ${img.status}`);
    const png = Buffer.from(await img.arrayBuffer());
    logI2v({ task: "i2v_profile", model: "google:4@3", size: "1024x1024", started, taskUUID, listPrice: PROFILE_USD, reported });
    return { png, cost: reported ?? PROFILE_USD };
  } catch (err) {
    logI2v({ task: "i2v_profile", model: "google:4@3", size: "1024x1024", started, taskUUID, listPrice: PROFILE_USD, reported, err });
    throw err;
  }
}

export async function walkClip(stillPng: Buffer, deadline?: number): Promise<{ mp4: Buffer; cost: number }> {
  if (!canSpend(VIDEO_USD)) throw new Error("walk video would cross the operation cost cap");
  const apiKey = process.env.RUNWARE_API_KEY;
  if (!apiKey) throw new Error("RUNWARE_API_KEY is not set");
  const ms = deadline !== undefined ? Math.max(20_000, passTimeoutMs(deadline)) : 90_000;
  const uploadId = crypto.randomUUID();
  const uploaded = await call(apiKey, [{
    taskType: "imageUpload",
    taskUUID: uploadId,
    image: `data:image/png;base64,${stillPng.toString("base64")}`,
  }], Math.min(ms, 30_000));
  const ref = uploaded.data?.[0]?.imageUUID ?? uploaded.data?.[0]?.imageURL;
  if (!ref) fail(uploaded, "image upload failed");
  const taskUUID = crypto.randomUUID();
  const startedAt = Date.now();
  let reported: number | null = null;
  try {
    const started = await call(apiKey, [{
      taskType: "videoInference",
      taskUUID,
      model: "minimax:h3@lite",
      resolution: "480p",
      duration: 4,
      positivePrompt: WALK_PROMPT,
      inputs: { frameImages: [{ image: ref, frame: "first" }, { image: ref, frame: "last" }] },
      outputFormat: "MP4",
      deliveryMethod: "async",
      includeCost: true,
      numberResults: 1,
    }], Math.min(ms, 40_000));
    if (typeof started.data?.[0]?.cost === "number") reported = started.data[0].cost;
    if (started.errors?.length && !started.data?.[0]?.videoURL) fail(started, "video rejected");
    let videoURL = started.data?.[0]?.videoURL;
    const until = Date.now() + ms;
    while (!videoURL && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 4000));
      const polled = await call(apiKey, [{ taskType: "getResponse", taskUUID }], 20_000);
      if (typeof polled.data?.[0]?.cost === "number") reported = polled.data[0].cost;
      if (polled.errors?.length) fail(polled, "video failed");
      videoURL = polled.data?.[0]?.videoURL;
      if (polled.data?.[0]?.status === "error") throw new Error("Runware video failed");
    }
    if (!videoURL) throw new Error("walk video timed out");
    const file = await fetch(videoURL, { signal: AbortSignal.timeout(30_000) });
    if (!file.ok) throw new Error(`video download ${file.status}`);
    const mp4 = Buffer.from(await file.arrayBuffer());
    logI2v({ task: "i2v_video", model: "minimax:h3@lite", size: "480p x 4s", started: startedAt, taskUUID, listPrice: VIDEO_USD, reported });
    return { mp4, cost: reported ?? VIDEO_USD };
  } catch (err) {
    logI2v({ task: "i2v_video", model: "minimax:h3@lite", size: "480p x 4s", started: startedAt, taskUUID, listPrice: VIDEO_USD, reported, err });
    throw err;
  }
}

export const WALK_PROMPT_TEXT = WALK_PROMPT;
