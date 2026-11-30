import { beforeEach, describe, expect, it, vi } from "vitest";
import { isAccountScopedR2Prefix, isDeletableR2Key } from "@/lib/r2";
import {
  AccountDeletionError,
  authUserAlreadyGone,
  confirmationMatches,
  deleteOwnAccount,
  subscriptionAlreadyGone,
  type AccountDeletionIO,
} from "@/lib/account/delete-account";
import { accountPurgeStatements, ERASED_ACTOR_ID, runAccountPurge } from "@/lib/account/purge";
import { accountR2Prefixes, planObjectDeletion } from "@/lib/account/storage-keys";

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

function io(over: Partial<AccountDeletionIO> = {}): AccountDeletionIO & {
  calls: string[];
} {
  const calls: string[] = [];
  const base: AccountDeletionIO = {
    configured: () => ({ ok: true }),
    loadProfile: async () => ({ email: "ada@example.com", stripeSubscriptionId: null }),
    listStoredKeys: async () => [],
    cancelSubscription: async () => { calls.push("cancel"); },
    deleteR2Prefixes: async () => { calls.push("prefixes"); },
    deleteR2Keys: async () => { calls.push("keys"); },
    deleteSupabaseObjects: async () => { calls.push("supabase"); },
    purge: async () => { calls.push("purge"); },
    deleteAuthUser: async () => { calls.push("auth"); },
  };
  return { calls, ...base, ...over };
}

describe("confirmation", () => {
  it("accepts DELETE or the account email, and nothing else", () => {
    expect(confirmationMatches("DELETE", ["ada@example.com"])).toBe(true);
    expect(confirmationMatches("  delete  ", ["ada@example.com"])).toBe(false);
    expect(confirmationMatches("Ada@Example.com", ["ada@example.com"])).toBe(true);
    expect(confirmationMatches("ada@example.com", ["other@example.com"])).toBe(false);
    expect(confirmationMatches("", ["ada@example.com"])).toBe(false);
  });
});

describe("storage plan", () => {
  it("only builds the three per-account prefixes", () => {
    expect(accountR2Prefixes(USER)).toEqual([
      `generations/${USER}/`,
      `users/${USER}/`,
      `gen/${USER}/`,
    ]);
    expect(accountR2Prefixes(USER).every(isAccountScopedR2Prefix)).toBe(true);
    expect(isAccountScopedR2Prefix("generations/")).toBe(false);
    expect(isAccountScopedR2Prefix("generations/")).toBe(false);
    expect(isAccountScopedR2Prefix(`users/${USER}`)).toBe(false);
    expect(() => accountR2Prefixes("")).toThrow();
    expect(() => accountR2Prefixes("../")).toThrow();
  });

  it("keeps ST Pack keys and refuses keys that belong to someone else", () => {
    const plan = planObjectDeletion(USER, [
      `https://pub-6411769b95ba423f9b01e8987f6d6e34.r2.dev/generations/${USER}/1.png`,
      `https://pub-6411769b95ba423f9b01e8987f6d6e34.r2.dev/users/${USER}/generations/old.png`,
      `https://replicate.delivery/temp.png`,
      "st-packs/jobcuid123/pack.zip",
      "st-packs/bases/basecuid1.png",
      `generations/${OTHER}/secret.png`,
      "st-packs/../secret.png",
    ]);
    expect(plan.prefixes).toEqual(accountR2Prefixes(USER));
    expect(plan.keys.sort()).toEqual(["st-packs/bases/basecuid1.png", "st-packs/jobcuid123/pack.zip"]);
    expect(plan.unrecognized).toBe(2);
    expect(isDeletableR2Key("st-packs/")).toBe(false);
    expect(isDeletableR2Key(`generations/${USER}/1.png`)).toBe(true);
    expect(isDeletableR2Key(`generations/${USER}/../other.png`)).toBe(false);
  });
});

describe("purge statements", () => {
  const steps = accountPurgeStatements();
  const byName = Object.fromEntries(steps.map((step) => [step.name, step.sql]));

  it("anonymises payment and cost rows and deletes the tables that do not cascade", () => {
    expect(steps.at(-1)?.name).toBe("users");
    expect(byName.credit_transactions).toContain("SET user_id = NULL");
    expect(byName.credit_transactions).not.toContain("DELETE FROM public.credit_transactions");
    expect(byName.operations).toContain(`'${ERASED_ACTOR_ID}'`);
    expect(byName.operations).toContain("ip_hash = NULL");
    expect(byName.operations).not.toContain("DELETE FROM public.operations");
    expect(byName.provider_calls).toContain("SET user_id = NULL");
    expect(byName.provider_calls).not.toContain("DELETE FROM public.provider_calls");

    for (const name of [
      "analysis_jobs",
      "dungeon_skill_scores",
      "generation_events",
      "generation_feedback",
      "comments",
      "likes",
      "chat_messages",
      "feedback",
      "funnel_events",
      "pending_generations",
      "subscription_cancellations",
      "st_pack_jobs",
      "dungeon_prizes",
      "dungeon_runs",
      "dungeon_parties",
      "email_logs",
      "waitlist_entries",
      "auth_flow_state",
      "users",
    ]) {
      expect(byName[name], name).toMatch(/DELETE FROM/);
    }
    expect(byName.email_logs).toContain("lower(email)");
    expect(byName.referred_by).toContain("SET referred_by = NULL");
    expect(byName.reports_moderator).toContain("moderator_id = NULL");
  });

  it("binds the user id and both emails, and never interpolates them", async () => {
    const seen: Array<{ sql: string; params: unknown[] }> = [];
    await runAccountPurge(
      async (sql, userId, emailA, emailB) => {
        seen.push({ sql, params: [userId, emailA, emailB] });
        return 1;
      },
      USER,
      "ada@example.com",
      "ada@example.com",
    );
    expect(seen).toHaveLength(steps.length);
    for (const row of seen) {
      expect(row.sql).toContain("$1");
      expect(row.sql).toContain("$2");
      expect(row.sql).toContain("$3");
      expect(row.sql).not.toContain(USER);
      expect(row.sql).not.toContain("ada@example.com");
      expect(row.params).toEqual([USER, "ada@example.com", "ada@example.com"]);
    }
  });
});

describe("deleteOwnAccount", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("refuses a bad confirmation before it touches Stripe or storage", async () => {
    const deps = io();
    await expect(deleteOwnAccount({ userId: USER, email: "ada@example.com", confirmation: "no" }, deps))
      .rejects.toMatchObject({ code: "confirmation_required", status: 400 });
    expect(deps.calls).toEqual([]);
  });

  it("ignores any identity other than the id it was given", async () => {
    const purged: unknown[] = [];
    const deps = io({
      purge: async (...args) => { purged.push(args); },
    });
    await deleteOwnAccount({ userId: USER, email: "ada@example.com", confirmation: "DELETE" }, deps);
    expect(purged).toEqual([[USER, "ada@example.com", "ada@example.com"]]);
    expect(deps.calls).toEqual(["prefixes", "keys", "supabase", "auth"]);
  });

  it("cancels an active subscription and stops if Stripe fails", async () => {
    const deps = io({
      loadProfile: async () => ({ email: "ada@example.com", stripeSubscriptionId: "sub_123" }),
      cancelSubscription: async () => { throw new Error("stripe down"); },
    });
    await expect(deleteOwnAccount({ userId: USER, email: "ada@example.com", confirmation: "DELETE" }, deps))
      .rejects.toMatchObject({ code: "subscription_cancel_failed", subscriptionCanceled: false });
    expect(deps.calls).toEqual([]);
  });

  it("treats an already-canceled subscription as done and still deletes the account", async () => {
    const deps = io({
      loadProfile: async () => ({ email: "ada@example.com", stripeSubscriptionId: "sub_123" }),
      cancelSubscription: async () => { throw Object.assign(new Error("No such subscription"), { code: "resource_missing" }); },
    });
    await deleteOwnAccount({ userId: USER, email: "ada@example.com", confirmation: "DELETE" }, deps);
    expect(deps.calls).toEqual(["prefixes", "keys", "supabase", "purge", "auth"]);
  });

  it("does not delete the database when R2 deletion fails after the subscription was canceled", async () => {
    const deps = io({
      loadProfile: async () => ({ email: "ada@example.com", stripeSubscriptionId: "sub_123" }),
      deleteR2Prefixes: async () => { throw new Error("r2 down"); },
    });
    await expect(deleteOwnAccount({ userId: USER, email: "ada@example.com", confirmation: "DELETE" }, deps))
      .rejects.toMatchObject({ code: "storage_delete_failed", subscriptionCanceled: true });
    expect(deps.calls).toEqual(["cancel"]);
  });

  it("stops before Stripe when a stored file is not in an account folder", async () => {
    const deps = io({
      listStoredKeys: async () => [`generations/${OTHER}/nope.png`],
    });
    await expect(deleteOwnAccount({ userId: USER, email: "ada@example.com", confirmation: "DELETE" }, deps))
      .rejects.toMatchObject({ code: "unrecognized_files", subscriptionCanceled: false });
    expect(deps.calls).toEqual([]);
  });

  it("passes ST Pack keys through and still sweeps the account prefixes", async () => {
    const seen: { prefixes?: string[]; keys?: string[] } = {};
    const deps = io({
      listStoredKeys: async () => [
        `https://pub-example.r2.dev/generations/${USER}/a.png`,
        "st-packs/jobcuid123/preview.gif",
      ],
      deleteR2Prefixes: async (prefixes) => { seen.prefixes = prefixes; },
      deleteR2Keys: async (keys) => { seen.keys = keys; },
    });
    await deleteOwnAccount({ userId: USER, email: "ada@example.com", confirmation: "ada@example.com" }, deps);
    expect(seen.prefixes).toEqual(accountR2Prefixes(USER));
    expect(seen.keys).toEqual(["st-packs/jobcuid123/preview.gif"]);
  });

  it("finishes auth deletion when the profile row is already gone", async () => {
    const deps = io({ loadProfile: async () => null });
    await deleteOwnAccount({ userId: USER, email: "ada@example.com", confirmation: "DELETE" }, deps);
    expect(deps.calls).toContain("auth");
  });

  it("asks for one more try when the auth user is still there after the rows are gone", async () => {
    const deps = io({
      deleteAuthUser: async () => { throw new Error("still here"); },
    });
    await expect(deleteOwnAccount({ userId: USER, email: "ada@example.com", confirmation: "DELETE" }, deps))
      .rejects.toMatchObject({ code: "auth_delete_failed" });
  });

  it("treats a missing auth user as success", () => {
    expect(subscriptionAlreadyGone({ code: "resource_missing" })).toBe(true);
    expect(subscriptionAlreadyGone(new Error("stripe down"))).toBe(false);
    expect(authUserAlreadyGone({ code: "user_not_found" })).toBe(true);
    expect(authUserAlreadyGone(new Error("still here"))).toBe(false);
  });

  it("refuses a user id that is not a uuid", async () => {
    const deps = io();
    await expect(deleteOwnAccount({ userId: "not-a-user", email: "ada@example.com", confirmation: "DELETE" }, deps))
      .rejects.toBeInstanceOf(AccountDeletionError);
    expect(deps.calls).toEqual([]);
  });
});
