import { planObjectDeletion } from "@/lib/account/storage-keys";

const USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class AccountDeletionError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
    readonly subscriptionCanceled: boolean,
  ) {
    super(message);
    this.name = "AccountDeletionError";
  }
}

export type AccountProfile = {
  email: string;
  stripeSubscriptionId: string | null;
};

export type AccountDeletionIO = {
  configured(): { ok: true } | { ok: false; error: string };
  loadProfile(userId: string): Promise<AccountProfile | null>;
  listStoredKeys(userId: string): Promise<Array<string | null>>;
  cancelSubscription(subscriptionId: string): Promise<void>;
  deleteR2Prefixes(prefixes: string[]): Promise<void>;
  deleteR2Keys(keys: string[]): Promise<void>;
  deleteSupabaseObjects(userId: string): Promise<void>;
  purge(userId: string, emailA: string, emailB: string): Promise<void>;
  deleteAuthUser(userId: string): Promise<void>;
};

export function confirmationMatches(confirmation: string, emails: Array<string | null | undefined>): boolean {
  const typed = confirmation.trim();
  if (!typed || typed.length > 320) return false;
  if (typed === "DELETE") return true;
  const lower = typed.toLowerCase();
  return emails.some((email) => {
    if (!email || !email.includes("@")) return false;
    return email.trim().toLowerCase() === lower;
  });
}

/** Two bound emails for the purge. The same address is repeated when there is only one. */
export function purgeEmailPair(emails: Array<string | null | undefined>): [string, string] {
  const unique = [...new Set(
    emails
      .filter((email): email is string => typeof email === "string")
      .map((email) => email.trim().toLowerCase())
      .filter((email) => email.includes("@") && email.length <= 320),
  )];
  if (unique.length === 0) {
    throw new AccountDeletionError(
      "missing_email",
      400,
      "This account has no email address, so we stopped. Email support@sprite-lab.com.",
      false,
    );
  }
  return [unique[0], unique[1] ?? unique[0]];
}

export function subscriptionAlreadyGone(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as { code?: unknown; statusCode?: unknown; message?: unknown };
  if (record.code === "resource_missing" || record.statusCode === 404) return true;
  const message = typeof record.message === "string" ? record.message.toLowerCase() : "";
  return message.includes("no such subscription")
    || message.includes("already been canceled")
    || message.includes("already canceled");
}

export function authUserAlreadyGone(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as { code?: unknown; status?: unknown; message?: unknown };
  if (record.code === "user_not_found" || record.status === 404) return true;
  const message = typeof record.message === "string" ? record.message.toLowerCase() : "";
  return message.includes("user not found");
}

const FILES_LEFT = "We couldn't delete your files, so your account is unchanged. Try again in a moment.";
const FILES_LEFT_AFTER_CANCEL = "Your subscription was cancelled, but your account is still here because we couldn't delete your files. Try again. This did not refund any payment.";

/**
 * Delete the signed-in account. `userId` must be the session user. The body
 * of the request is not a source of identity.
 */
export async function deleteOwnAccount(
  input: { userId: string; email: string | null; confirmation: string },
  io: AccountDeletionIO,
): Promise<void> {
  if (!USER_ID.test(input.userId)) {
    throw new AccountDeletionError("invalid_user", 400, "This account can't be deleted from here.", false);
  }

  const profile = await io.loadProfile(input.userId);
  if (!confirmationMatches(input.confirmation, [input.email, profile?.email])) {
    throw new AccountDeletionError("confirmation_required", 400, "Type DELETE to confirm. This can't be undone.", false);
  }

  const ready = io.configured();
  if (!ready.ok) {
    throw new AccountDeletionError("not_configured", 503, ready.error, false);
  }

  let plan;
  try {
    plan = planObjectDeletion(input.userId, await io.listStoredKeys(input.userId));
  } catch {
    throw new AccountDeletionError("storage_delete_failed", 502, FILES_LEFT, false);
  }
  if (plan.unrecognized > 0) {
    throw new AccountDeletionError(
      "unrecognized_files",
      409,
      "We found files stored in a place this delete can't safely clear, so your account is unchanged. Email support@sprite-lab.com and we will remove it.",
      false,
    );
  }

  let subscriptionCanceled = false;
  if (profile?.stripeSubscriptionId) {
    try {
      await io.cancelSubscription(profile.stripeSubscriptionId);
      subscriptionCanceled = true;
    } catch (error) {
      if (!subscriptionAlreadyGone(error)) {
        throw new AccountDeletionError(
          "subscription_cancel_failed",
          502,
          "We couldn't cancel your subscription, so your account is unchanged. Try again, or email support@sprite-lab.com.",
          false,
        );
      }
      subscriptionCanceled = true;
    }
  }

  try {
    await io.deleteR2Prefixes(plan.prefixes);
    await io.deleteR2Keys(plan.keys);
    await io.deleteSupabaseObjects(input.userId);
  } catch {
    throw new AccountDeletionError(
      "storage_delete_failed",
      502,
      subscriptionCanceled ? FILES_LEFT_AFTER_CANCEL : FILES_LEFT,
      subscriptionCanceled,
    );
  }

  let emails: [string, string];
  try {
    emails = purgeEmailPair([profile?.email, input.email]);
  } catch (error) {
    if (error instanceof AccountDeletionError) {
      throw new AccountDeletionError(error.code, error.status, error.message, subscriptionCanceled);
    }
    throw error;
  }

  try {
    await io.purge(input.userId, emails[0], emails[1]);
  } catch {
    throw new AccountDeletionError(
      "purge_failed",
      500,
      subscriptionCanceled
        ? "Your subscription was cancelled, but the account is still here because the database update failed. Try again. This did not refund any payment."
        : "We couldn't delete your account data. Nothing was removed. Try again.",
      subscriptionCanceled,
    );
  }

  try {
    await io.deleteAuthUser(input.userId);
  } catch (error) {
    if (!authUserAlreadyGone(error)) {
      throw new AccountDeletionError(
        "auth_delete_failed",
        500,
        "Your sprites and profile were removed, but sign-in is still open. Open Settings and delete the account once more.",
        subscriptionCanceled,
      );
    }
  }
}
