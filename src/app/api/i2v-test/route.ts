// Scratch route for one image-to-video experiment. Delete after the preview
// call. Refuses production, expires, and never imports billing or the database.
import { createHash, timingSafeEqual, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const TOKEN = "niGujhwTE_Umjko1kPP6V02Y0sgVNTwdlSSzTp_TaOs";
const EXPIRES_AT = Date.parse("2026-11-30T21:00:00.000Z");
const RUNWARE_API = "https://api.runware.ai/v1";
const PRIMARY_MODEL = "prunaai:p-video@2-pro";
const FALLBACK_MODEL = "xai:grok-imagine@video-1.5-lite";
const PROMPT =
  "locked static camera, side view, the cat walks in place, a smooth natural walk cycle, looping, the same pixel-art style, solid green background";
const PROMPT_RETRY =
  "orthographic side view, camera locked, the same pixel-art cat walks in place through one looping four-beat walk cycle, paws lift and plant, tail stays attached, no zoom, no pan, no morphing, flat solid green background";

const POLL_BUDGET_MS = 12_000;
const POLL_EVERY_MS = 3_000;

interface RunwareError {
  code?: string;
  message?: string;
  taskUUID?: string;
  parameter?: string;
  cost?: number;
}

function loadStill(): Buffer {
  return readFileSync(join(process.cwd(), "src/app/api/i2v-test/cat-green.png"));
}

interface RunwareBody {
  data?: Array<Record<string, unknown>>;
  errors?: RunwareError[];
}

interface Job {
  model: string;
  prompt: string;
  /** 2 = first and last frame (a loop). 1 = first frame only. */
  frameCount: 1 | 2;
  promptUpsampling: boolean;
}

function tokenOk(given: string | null): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(TOKEN);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function errorText(errors: RunwareError[] | undefined): string {
  if (!errors?.length) return "Runware returned no task";
  return errors
    .map((e) => [e.code, e.parameter, e.message].filter(Boolean).join(" "))
    .join("; ")
    .slice(0, 800);
}

function isUnknownModel(message: string): boolean {
  return /model.*(not found|unknown|invalid|unavailable|does not exist)|unknownModel|invalidModel|unsupported model/i.test(message);
}

function jobForAttempt(attempt: "1" | "2" | "3"): Job {
  if (attempt === "3") {
    return { model: FALLBACK_MODEL, prompt: PROMPT, frameCount: 1, promptUpsampling: false };
  }
  return {
    model: PRIMARY_MODEL,
    prompt: attempt === "2" ? PROMPT_RETRY : PROMPT,
    frameCount: 2,
    promptUpsampling: true,
  };
}

function buildTask(taskUUID: string, job: Job, outputFormat: boolean, image: string): Record<string, unknown> {
  const frameImages =
    job.frameCount === 2
      ? [
          { image, frame: "first" },
          { image, frame: "last" },
        ]
      : [{ image, frame: "first" }];
  const settings: Record<string, string> = {};
  if (job.model === PRIMARY_MODEL) {
    settings.mode = "cost";
    if (job.promptUpsampling) settings.promptUpsampling = "off";
  }
  return {
    taskType: "videoInference",
    taskUUID,
    model: job.model,
    positivePrompt: job.prompt,
    resolution: "480p",
    duration: 5,
    ...(Object.keys(settings).length ? { settings } : {}),
    inputs: { frameImages },
    ...(outputFormat ? { outputFormat: "MP4" } : {}),
    deliveryMethod: "async",
    includeCost: true,
  };
}

async function runware(apiKey: string, tasks: unknown[]): Promise<{ http: number; json: RunwareBody }> {
  const res = await fetch(RUNWARE_API, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify(tasks),
    signal: AbortSignal.timeout(25_000),
  });
  const json = (await res.json().catch(() => ({}))) as RunwareBody;
  return { http: res.status, json };
}

function pick(json: RunwareBody, taskUUID: string): { row?: Record<string, unknown>; err?: RunwareError } {
  const row = json.data?.find((d) => d.taskUUID === taskUUID) ?? json.data?.[0];
  const err = json.errors?.find((e) => e.taskUUID === taskUUID) ?? json.errors?.[0];
  return { row, err };
}

function videoOf(row: Record<string, unknown> | undefined): string | null {
  const url = row?.videoURL;
  return typeof url === "string" && url.startsWith("https://") ? url : null;
}

function costOf(row: Record<string, unknown> | undefined): number | null {
  return typeof row?.cost === "number" ? row.cost : null;
}

async function poll(apiKey: string, taskUUID: string, model: string) {
  const deadline = Date.now() + POLL_BUDGET_MS;
  let last: Record<string, unknown> | undefined;
  while (Date.now() < deadline) {
    const { json } = await runware(apiKey, [{ taskType: "getResponse", taskUUID }]);
    const { row, err } = pick(json, taskUUID);
    if (err) {
      const cost = costOf(row) ?? (typeof err.cost === "number" ? err.cost : null);
      return { status: "error" as const, taskUUID, model, error: errorText([err]), cost, videoURL: null, detail: compact(row) };
    }
    last = row;
    const videoURL = videoOf(row);
    const status = typeof row?.status === "string" ? row.status : undefined;
    if (videoURL && (status === "success" || !status)) {
      return { status: "success" as const, taskUUID, model, videoURL, cost: costOf(row), error: null };
    }
    if (status === "error" || status === "failed") {
      const message = typeof row?.message === "string" ? row.message : status;
      return { status: "error" as const, taskUUID, model, error: message, cost: costOf(row), videoURL: null };
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_EVERY_MS));
  }
  return {
    status: "processing" as const,
    taskUUID,
    model,
    progress: typeof last?.progress === "number" ? last.progress : null,
    cost: null,
    videoURL: null,
    error: null,
  };
}

function compact(row: Record<string, unknown> | undefined): Record<string, unknown> | null {
  if (!row) return null;
  const out: Record<string, unknown> = {};
  for (const key of ["taskUUID", "status", "cost", "videoURL", "message", "seed", "progress"]) {
    if (key in row) out[key] = row[key];
  }
  out.keys = Object.keys(row);
  return out;
}

async function uploadStill(apiKey: string, still: Buffer): Promise<{ image: string } | { error: string; cost: number | null }> {
  const taskUUID = randomUUID();
  const { http, json } = await runware(apiKey, [{
    taskType: "imageUpload",
    taskUUID,
    image: `data:image/png;base64,${still.toString("base64")}`,
  }]);
  const { row, err } = pick(json, taskUUID);
  const imageUUID = typeof row?.imageUUID === "string" ? row.imageUUID : null;
  if (!err && imageUUID) return { image: imageUUID };
  const imageURL = typeof row?.imageURL === "string" ? row.imageURL : null;
  if (!err && imageURL) return { image: imageURL };
  return { error: err ? errorText([err]) : `image upload HTTP ${http}`, cost: costOf(row) ?? (typeof err?.cost === "number" ? err.cost : null) };
}

async function submit(apiKey: string, job: Job, image: string) {
  let outputFormat = true;
  let fallback = false;
  let current = job;
  for (let tries = 0; tries < 3; tries++) {
    const taskUUID = randomUUID();
    const { http, json } = await runware(apiKey, [buildTask(taskUUID, current, outputFormat, image)]);
    const { row, err } = pick(json, taskUUID);
    // An empty 2xx body still counts as queued. Poll that id; do not submit again.
    if (!err && http >= 200 && http < 300) {
      console.info("[i2v-test] submitted", taskUUID, current.model);
      return { taskUUID, model: current.model, fallback, row, error: null as string | null };
    }
    const message = err ? errorText([err]) : `Runware HTTP ${http}`;
    if (!fallback && current.model === PRIMARY_MODEL && isUnknownModel(message)) {
      fallback = true;
      current = { model: FALLBACK_MODEL, prompt: current.prompt, frameCount: 1, promptUpsampling: false };
      continue;
    }
    if (outputFormat && /outputFormat/i.test(message)) {
      outputFormat = false;
      continue;
    }
    if (current.promptUpsampling && /promptUpsampling/i.test(message)) {
      current = { ...current, promptUpsampling: false };
      continue;
    }
    console.info("[i2v-test] submit failed", taskUUID, message.slice(0, 200));
    return { taskUUID, model: current.model, fallback, row, error: message };
  }
  return { taskUUID: null, model: current.model, fallback, row: undefined, error: "Runware rejected the task parameters" };
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  if (!tokenOk(url.searchParams.get("token"))) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }
  if (Date.now() > EXPIRES_AT) {
    return NextResponse.json({ error: "expired" }, { status: 410, headers: { "Cache-Control": "no-store" } });
  }
  if (process.env.VERCEL_ENV === "production") {
    return NextResponse.json({ error: "disabled" }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }
  if (url.searchParams.get("check") === "1") {
    try {
      const still = loadStill();
      return NextResponse.json({
        bytes: still.length,
        sha256: createHash("sha256").update(still).digest("hex"),
        header: still.subarray(0, 8).toString("hex"),
      }, { headers: { "Cache-Control": "no-store" } });
    } catch (err) {
      const message = err instanceof Error ? err.message : "image missing";
      return NextResponse.json({ status: "error", error: message.slice(0, 300) }, { status: 500 });
    }
  }
  const apiKey = process.env.RUNWARE_API_KEY;
  if (!apiKey) {
    return NextResponse.json({ error: "RUNWARE_API_KEY is not set on this deployment" }, { status: 500 });
  }

  const attemptParam = url.searchParams.get("attempt") ?? "1";
  if (attemptParam !== "1" && attemptParam !== "2" && attemptParam !== "3") {
    return NextResponse.json({ error: "attempt must be 1, 2 or 3" }, { status: 400 });
  }
  const existing = url.searchParams.get("task");
  if (existing && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(existing)) {
    return NextResponse.json({ error: "bad task id" }, { status: 400 });
  }

  try {
    if (existing) {
      const model = url.searchParams.get("model") === FALLBACK_MODEL ? FALLBACK_MODEL : PRIMARY_MODEL;
      const result = await poll(apiKey, existing, model);
      return NextResponse.json({ ...result, attempt: attemptParam }, { headers: { "Cache-Control": "no-store" } });
    }
    const uploaded = await uploadStill(apiKey, loadStill());
    if ("error" in uploaded) {
      return NextResponse.json(
        { status: "error", stage: "upload", error: uploaded.error, cost: uploaded.cost, videoURL: null },
        { status: 502, headers: { "Cache-Control": "no-store" } },
      );
    }
    const submitted = await submit(apiKey, jobForAttempt(attemptParam), uploaded.image);
    if (submitted.error || !submitted.taskUUID) {
      return NextResponse.json(
        { status: "error", error: submitted.error, model: submitted.model, taskUUID: submitted.taskUUID, fallback: submitted.fallback, attempt: attemptParam, cost: null, videoURL: null },
        { status: 502, headers: { "Cache-Control": "no-store" } },
      );
    }
    const immediate = videoOf(submitted.row);
    if (immediate) {
      return NextResponse.json(
        { status: "success", videoURL: immediate, cost: costOf(submitted.row), model: submitted.model, taskUUID: submitted.taskUUID, fallback: submitted.fallback, attempt: attemptParam },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    const result = await poll(apiKey, submitted.taskUUID, submitted.model);
    return NextResponse.json({ ...result, fallback: submitted.fallback, attempt: attemptParam }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    const message = err instanceof Error ? err.message : "request failed";
    return NextResponse.json({ status: "error", error: message.slice(0, 300), cost: null, videoURL: null }, { status: 502 });
  }
}
