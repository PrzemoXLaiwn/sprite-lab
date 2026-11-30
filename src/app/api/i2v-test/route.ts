// Scratch route for the five-sprite I2V walk test. Delete after the preview calls.
// Refuses production, expires, and does not touch billing or the database.
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const TOKEN = "lD-NZBDBc8EvtqS3wr1J0WhtxI6lELRDNpwYbcCD_iE";
const EXPIRES_AT = Date.parse("2026-12-01T03:00:00.000Z");
const RUNWARE_API = "https://api.runware.ai/v1";
const MODEL = "prunaai:p-video@2-pro";

const QUAD =
  "locked static camera, side view, the animal walks in place, a smooth natural quadruped walk cycle, diagonal pairs of legs, paws lift and plant, looping, the same pixel-art style, flat solid green background including the gaps between the legs and under the tail";
const BIPED =
  "locked static camera, side view, the character walks in place, a smooth natural biped walk cycle, arms swing opposite the legs, feet lift and plant, looping, the same art style, flat solid green background including the gaps between the legs and under the arms";

const SPRITES: Record<string, { prompt: string; file: string }> = {
  dog: { prompt: QUAD, file: "dog.png" },
  knight: { prompt: BIPED, file: "knight.png" },
  witch: { prompt: BIPED, file: "witch.png" },
  fox: { prompt: BIPED, file: "fox.png" },
};

const POLL_BUDGET_MS = 12_000;
const POLL_EVERY_MS = 3_000;

interface RunwareError {
  code?: string;
  message?: string;
  taskUUID?: string;
  parameter?: string;
  cost?: number;
}
interface RunwareBody {
  data?: Array<Record<string, unknown>>;
  errors?: RunwareError[];
}

function tokenOk(given: string | null): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(TOKEN);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function stillPath(file: string): string {
  return join(process.cwd(), "src/app/api/i2v-test/stills", file);
}

function errorText(errors: RunwareError[] | undefined): string {
  if (!errors?.length) return "Runware returned no task";
  return errors.map((e) => [e.code, e.parameter, e.message].filter(Boolean).join(" ")).join("; ").slice(0, 800);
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
  return {
    row: json.data?.find((d) => d.taskUUID === taskUUID) ?? json.data?.[0],
    err: json.errors?.find((e) => e.taskUUID === taskUUID) ?? json.errors?.[0],
  };
}

function videoOf(row: Record<string, unknown> | undefined): string | null {
  const url = row?.videoURL;
  return typeof url === "string" && url.startsWith("https://") ? url : null;
}

function costOf(row: Record<string, unknown> | undefined, err?: RunwareError): number | null {
  if (typeof row?.cost === "number") return row.cost;
  return typeof err?.cost === "number" ? err.cost : null;
}

async function uploadStill(apiKey: string, png: Buffer): Promise<{ image: string } | { error: string; cost: number | null }> {
  const taskUUID = randomUUID();
  const { http, json } = await runware(apiKey, [{
    taskType: "imageUpload",
    taskUUID,
    image: `data:image/png;base64,${png.toString("base64")}`,
  }]);
  const { row, err } = pick(json, taskUUID);
  const imageUUID = typeof row?.imageUUID === "string" ? row.imageUUID : null;
  if (!err && imageUUID) return { image: imageUUID };
  const imageURL = typeof row?.imageURL === "string" ? row.imageURL : null;
  if (!err && imageURL) return { image: imageURL };
  return { error: err ? errorText([err]) : `image upload HTTP ${http}`, cost: costOf(row, err) };
}

function buildTask(taskUUID: string, prompt: string, image: string, outputFormat: boolean): Record<string, unknown> {
  return {
    taskType: "videoInference",
    taskUUID,
    model: MODEL,
    positivePrompt: prompt,
    resolution: "480p",
    duration: 5,
    settings: { mode: "cost", promptUpsampling: "off" },
    inputs: {
      frameImages: [
        { image, frame: "first" },
        { image, frame: "last" },
      ],
    },
    ...(outputFormat ? { outputFormat: "MP4" } : {}),
    deliveryMethod: "async",
    includeCost: true,
  };
}

async function poll(apiKey: string, taskUUID: string) {
  const deadline = Date.now() + POLL_BUDGET_MS;
  let last: Record<string, unknown> | undefined;
  while (Date.now() < deadline) {
    const { json } = await runware(apiKey, [{ taskType: "getResponse", taskUUID }]);
    const { row, err } = pick(json, taskUUID);
    if (err) return { status: "error" as const, taskUUID, model: MODEL, error: errorText([err]), cost: costOf(row, err), videoURL: null };
    last = row;
    const videoURL = videoOf(row);
    const status = typeof row?.status === "string" ? row.status : undefined;
    if (videoURL && (status === "success" || !status)) {
      return { status: "success" as const, taskUUID, model: MODEL, videoURL, cost: costOf(row), error: null };
    }
    if (status === "error" || status === "failed") {
      const message = typeof row?.message === "string" ? row.message : status;
      return { status: "error" as const, taskUUID, model: MODEL, error: message, cost: costOf(row), videoURL: null };
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_EVERY_MS));
  }
  return {
    status: "processing" as const,
    taskUUID,
    model: MODEL,
    progress: typeof last?.progress === "number" ? last.progress : null,
    cost: null,
    videoURL: null,
    error: null,
  };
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
    const files = Object.entries(SPRITES).map(([name, spec]) => {
      const buf = readFileSync(stillPath(spec.file));
      return { name, bytes: buf.length, sha256: createHash("sha256").update(buf).digest("hex") };
    });
    return NextResponse.json({ files }, { headers: { "Cache-Control": "no-store" } });
  }
  const apiKey = process.env.RUNWARE_API_KEY;
  if (!apiKey) return NextResponse.json({ error: "RUNWARE_API_KEY is not set on this deployment" }, { status: 500 });

  const existing = url.searchParams.get("task");
  if (existing && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(existing)) {
    return NextResponse.json({ error: "bad task id" }, { status: 400 });
  }
  const sprite = url.searchParams.get("sprite") ?? "";
  if (!existing && !SPRITES[sprite]) {
    return NextResponse.json({ error: "sprite must be dog, knight, witch or fox" }, { status: 400 });
  }

  try {
    if (existing) {
      const result = await poll(apiKey, existing);
      return NextResponse.json({ ...result, sprite }, { headers: { "Cache-Control": "no-store" } });
    }
    const spec = SPRITES[sprite];
    const uploaded = await uploadStill(apiKey, readFileSync(stillPath(spec.file)));
    if ("error" in uploaded) {
      return NextResponse.json({ status: "error", stage: "upload", sprite, error: uploaded.error, cost: uploaded.cost, videoURL: null }, { status: 502, headers: { "Cache-Control": "no-store" } });
    }
    let outputFormat = true;
    let submitted: { taskUUID: string; row?: Record<string, unknown>; error: string | null } | null = null;
    for (let tries = 0; tries < 2; tries++) {
      const taskUUID = randomUUID();
      const { http, json } = await runware(apiKey, [buildTask(taskUUID, spec.prompt, uploaded.image, outputFormat)]);
      const { row, err } = pick(json, taskUUID);
      if (!err && http >= 200 && http < 300) {
        console.info("[i2v-test] submitted", sprite, taskUUID);
        submitted = { taskUUID, row, error: null };
        break;
      }
      const message = err ? errorText([err]) : `Runware HTTP ${http}`;
      if (outputFormat && /outputFormat|promptUpsampling/i.test(message)) {
        outputFormat = false;
        continue;
      }
      return NextResponse.json({ status: "error", sprite, taskUUID, error: message, cost: costOf(row, err), videoURL: null }, { status: 502, headers: { "Cache-Control": "no-store" } });
    }
    if (!submitted) {
      return NextResponse.json({ status: "error", sprite, error: "submit failed", cost: null, videoURL: null }, { status: 502 });
    }
    const immediate = videoOf(submitted.row);
    if (immediate) {
      return NextResponse.json({ status: "success", sprite, taskUUID: submitted.taskUUID, videoURL: immediate, cost: costOf(submitted.row), model: MODEL }, { headers: { "Cache-Control": "no-store" } });
    }
    const result = await poll(apiKey, submitted.taskUUID);
    return NextResponse.json({ ...result, sprite }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    const message = err instanceof Error ? err.message : "request failed";
    return NextResponse.json({ status: "error", error: message.slice(0, 300), cost: null, videoURL: null }, { status: 502 });
  }
}
