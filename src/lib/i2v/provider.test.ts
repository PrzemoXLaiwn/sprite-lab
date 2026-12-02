// I2V Runware calls land in provider_calls before the function returns, so a
// later ffmpeg failure still leaves the spend in the ledger. No live calls.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LedgerRow, OperationContext } from "@/lib/billing/ledger";

const { setLedgerSink, runInOperation } = await import("@/lib/billing/ledger");
const { FEATURES } = await import("@/lib/billing/features");
const { sideProfile, walkClip, PROFILE_USD, VIDEO_USD } = await import("./provider");

const API = "https://api.runware.ai/v1";
let rows: LedgerRow[];
const op = (capUsd: number): OperationContext => ({ operationId: "op1", userId: "u1", capUsd, spentUsd: 0, calls: 0, incomplete: false, pending: [] });

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
function bytes(status = 200) {
  return new Response(Uint8Array.from([1, 2, 3, 4]), { status });
}

function installFetch(handler: (url: string, body: unknown) => Response) {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as unknown : null;
    return handler(url, body);
  });
}

async function settle(ctx: OperationContext) {
  await Promise.all(ctx.pending);
}

beforeEach(() => {
  rows = [];
  setLedgerSink(async (row) => { rows.push(row); });
  vi.stubEnv("RUNWARE_API_KEY", "rw-test-not-real");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("I2V provider ledger", () => {
  it("logs a side profile at the price Runware reported", async () => {
    installFetch((url) => url === API
      ? json({ data: [{ imageURL: "https://im.runware.ai/p.png", cost: 0.06923 }] })
      : bytes());
    const ctx = op(1);
    const made = await runInOperation(ctx, () => sideProfile(Buffer.from("sprite")));
    await settle(ctx);
    expect(made.cost).toBe(0.06923);
    expect(made.png.byteLength).toBe(4);
    expect(rows).toEqual([expect.objectContaining({
      provider: "runware", model: "google:4@3", task: "i2v_profile", size: "1024x1024",
      outcome: "ok", costUsd: 0.06923, estCostUsd: PROFILE_USD, operationId: "op1",
    })]);
  });

  it("logs an explicit Runware rejection at $0 and does not call it a timeout", async () => {
    installFetch(() => json({ errors: [{ code: "invalidProviderContent", message: "flagged" }] }));
    const ctx = op(1);
    await expect(runInOperation(ctx, () => sideProfile(Buffer.from("sprite")))).rejects.toThrow(/invalidProviderContent/);
    await settle(ctx);
    expect(rows[0]).toMatchObject({ task: "i2v_profile", outcome: "moderated", estCostUsd: 0, costUsd: null });
    expect(ctx.spentUsd).toBe(0);
  });

  it("logs a dropped connection at list price", async () => {
    vi.stubGlobal("fetch", async () => { throw new Error("The operation was aborted due to timeout"); });
    const ctx = op(1);
    await expect(runInOperation(ctx, () => sideProfile(Buffer.from("sprite")))).rejects.toThrow(/timeout/);
    await settle(ctx);
    expect(rows[0]).toMatchObject({ task: "i2v_profile", outcome: "timeout", estCostUsd: PROFILE_USD, costUsd: null });
  });

  it("still logs the reported price when the image download fails after inference", async () => {
    installFetch((url) => url === API
      ? json({ data: [{ imageURL: "https://im.runware.ai/p.png", cost: 0.06923 }] })
      : bytes(500));
    const ctx = op(1);
    await expect(runInOperation(ctx, () => sideProfile(Buffer.from("sprite")))).rejects.toThrow(/profile download 500/);
    await settle(ctx);
    expect(rows[0]).toMatchObject({ task: "i2v_profile", outcome: "error", costUsd: 0.06923, estCostUsd: PROFILE_USD });
  });

  it("refuses a profile that would cross the cap before any request, and logs nothing", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const ctx = op(0.01);
    await expect(runInOperation(ctx, () => sideProfile(Buffer.from("sprite")))).rejects.toThrow(/cost cap/);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(rows).toHaveLength(0);
  });

  it("logs the walk clip once the video URL is back", async () => {
    installFetch((url, body) => {
      if (url !== API) return bytes();
      const task = (body as Array<{ taskType: string }>)[0];
      if (task.taskType === "imageUpload") return json({ data: [{ imageUUID: "img-1" }] });
      if (task.taskType === "videoInference") return json({ data: [{ videoURL: "https://vm.runware.ai/c.mp4", cost: 0.049 }] });
      throw new Error(`unexpected ${task.taskType}`);
    });
    const ctx = op(1);
    const clip = await runInOperation(ctx, () => walkClip(Buffer.from("still")));
    await settle(ctx);
    expect(clip.cost).toBe(0.049);
    expect(rows).toEqual([expect.objectContaining({
      provider: "runware", model: "minimax:h3@lite", task: "i2v_video", size: "480p x 4s",
      outcome: "ok", costUsd: 0.049, estCostUsd: VIDEO_USD, operationId: "op1",
    })]);
  });

  it("does not log a video when the still never uploaded", async () => {
    installFetch(() => json({ errors: [{ code: "invalidImage", message: "bad" }] }));
    const ctx = op(1);
    await expect(runInOperation(ctx, () => walkClip(Buffer.from("still")))).rejects.toThrow(/invalidImage/);
    await settle(ctx);
    expect(rows).toHaveLength(0);
  });

  it("two profiles and a clip still fit the smallest walk cap", async () => {
    installFetch((url, body) => {
      if (url !== API) return bytes();
      const task = (body as Array<{ taskType: string }>)[0];
      if (task.taskType === "imageInference") return json({ data: [{ imageURL: "https://im.runware.ai/p.png", cost: 0.06923 }] });
      if (task.taskType === "imageUpload") return json({ data: [{ imageUUID: "img-1" }] });
      if (task.taskType === "videoInference") return json({ data: [{ videoURL: "https://vm.runware.ai/c.mp4", cost: VIDEO_USD }] });
      throw new Error(task.taskType);
    });
    const ctx = op(FEATURES.anim_4.capUsd);
    await runInOperation(ctx, async () => {
      await sideProfile(Buffer.from("sprite"));
      await sideProfile(Buffer.from("sprite"));
      await walkClip(Buffer.from("still"));
    });
    await settle(ctx);
    expect(rows.map((row) => row.task)).toEqual(["i2v_profile", "i2v_profile", "i2v_video"]);
  });

  it("logs a rejected video at $0", async () => {
    installFetch((_url, body) => {
      const task = (body as Array<{ taskType: string }>)[0];
      if (task.taskType === "imageUpload") return json({ data: [{ imageUUID: "img-1" }] });
      return json({ errors: [{ code: "insufficientCredits", message: "balance" }] });
    });
    const ctx = op(1);
    await expect(runInOperation(ctx, () => walkClip(Buffer.from("still")))).rejects.toThrow(/insufficientCredits/);
    await settle(ctx);
    expect(rows[0]).toMatchObject({ task: "i2v_video", outcome: "error", estCostUsd: 0, costUsd: null });
  });
});
