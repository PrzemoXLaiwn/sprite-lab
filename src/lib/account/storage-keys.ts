import { isAccountScopedR2Prefix, isDeletableR2Key } from "@/lib/r2";

const USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Folders that belong to one account. Older sprites used `users/{id}/`. */
export function accountR2Prefixes(userId: string): string[] {
  if (!USER_ID.test(userId)) throw new Error("Refusing to build an R2 prefix without a user id");
  const prefixes = [`generations/${userId}/`, `users/${userId}/`, `gen/${userId}/`];
  if (!prefixes.every(isAccountScopedR2Prefix)) throw new Error("Refusing an unsafe R2 prefix");
  return prefixes;
}

function keyFromStoredValue(value: string): string | null {
  try {
    const marker = ".r2.dev/";
    const at = value.indexOf(marker);
    if (at !== -1) {
      const key = decodeURIComponent(value.slice(at + marker.length).split("?")[0]);
      return key || null;
    }
    if (value.includes("r2.cloudflarestorage.com/")) {
      const path = value.split("r2.cloudflarestorage.com/")[1]?.split("?")[0] ?? "";
      for (const prefix of ["generations/", "users/", "gen/", "st-packs/"]) {
        const index = path.indexOf(prefix);
        if (index !== -1) return decodeURIComponent(path.slice(index));
      }
      return null;
    }
  } catch {
    return null;
  }
  if (value.startsWith("http://") || value.startsWith("https://")) return null;
  return value.replace(/^\//, "");
}

export type DeletionPlan = {
  prefixes: string[];
  keys: string[];
  unrecognized: number;
};

/**
 * Prefixes cover `generations/{id}/`, `users/{id}/` and `gen/{id}/`.
 * ST Pack objects are not under the user id, so they are deleted by the
 * exact key stored on that account's jobs. Anything else we store ourselves
 * is `unrecognized` and the delete must stop.
 */
export function planObjectDeletion(userId: string, raw: Array<string | null | undefined>): DeletionPlan {
  const prefixes = accountR2Prefixes(userId);
  const keys = new Set<string>();
  let unrecognized = 0;

  for (const value of raw) {
    if (!value || !value.trim()) continue;
    const stored = value.trim();

    if (stored.includes("supabase.co") || stored.includes("supabase.in")) {
      if (!stored.includes(userId)) unrecognized += 1;
      continue;
    }
    if (/googleusercontent\.com|replicate\.delivery|im\.runware\.ai/i.test(stored)) continue;

    const key = keyFromStoredValue(stored);
    if (!key) {
      if (stored.startsWith("http://") || stored.startsWith("https://")) continue;
      unrecognized += 1;
      continue;
    }
    if (prefixes.some((prefix) => key.startsWith(prefix))) continue;
    if (key.startsWith("st-packs/") && isDeletableR2Key(key)) {
      keys.add(key);
      continue;
    }
    unrecognized += 1;
  }

  return { prefixes, keys: [...keys], unrecognized };
}
