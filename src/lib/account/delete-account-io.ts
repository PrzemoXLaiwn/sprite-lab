import type { SupabaseClient } from "@supabase/supabase-js";
import type { AccountDeletionIO } from "@/lib/account/delete-account";
import { runAccountPurge } from "@/lib/account/purge";
import { prisma } from "@/lib/prisma";
import { deleteR2Keys, deleteR2Prefix, isR2Configured } from "@/lib/r2";
import { cancelSubscription } from "@/lib/stripe";
import { createAdminClient } from "@/lib/supabase/admin";

const FILE_CAP = 20_000;

function storageReady(): { ok: true } | { ok: false; error: string } {
  if (!isR2Configured()) {
    return { ok: false, error: "File storage isn't available right now, so we left your account as it is. Try again shortly." };
  }
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return { ok: false, error: "Account deletion isn't available right now. Email support@sprite-lab.com and we will delete it." };
  }
  return { ok: true };
}

async function listFolder(
  bucket: ReturnType<SupabaseClient["storage"]["from"]>,
  folder: string,
  userId: string,
  ownFolder: boolean,
  into: Set<string>,
): Promise<void> {
  let offset = 0;
  for (;;) {
    const { data, error } = await bucket.list(folder, {
      limit: 1000,
      offset,
      search: ownFolder ? undefined : userId,
      sortBy: { column: "name", order: "asc" },
    });
    if (error) {
      if (/not found|does not exist|bucket/i.test(error.message)) return;
      throw new Error("Could not list stored files");
    }
    if (!data?.length) return;
    for (const entry of data) {
      if (!entry?.name || entry.name.includes("..") || entry.name.includes("/")) continue;
      // A folder has no object id. The user folder is walked on its own.
      if (entry.id == null) continue;
      const full = folder ? `${folder}/${entry.name}` : entry.name;
      const owned = ownFolder || full.startsWith(`${userId}-`) || full.startsWith(`${userId}/`);
      if (!owned) continue;
      if (!full.startsWith(`${userId}-`) && !full.startsWith(`${userId}/`)) continue;
      into.add(full);
    }
    if (data.length < 1000) return;
    offset += data.length;
    if (offset > FILE_CAP) throw new Error("Too many stored files");
  }
}

async function deleteBucket(admin: SupabaseClient, bucketName: "avatars" | "generations", userId: string): Promise<void> {
  const bucket = admin.storage.from(bucketName);
  const paths = new Set<string>();
  await listFolder(bucket, "", userId, false, paths);
  await listFolder(bucket, userId, userId, true, paths);
  const names = [...paths];
  for (let i = 0; i < names.length; i += 1000) {
    const { error } = await bucket.remove(names.slice(i, i + 1000));
    if (error) throw new Error("Could not delete stored files");
  }
}

async function assertR2(result: { error?: string }): Promise<void> {
  if (result.error) throw new Error(result.error);
}

export function createAccountDeletionIO(): AccountDeletionIO {
  return {
    configured: storageReady,
    async loadProfile(userId) {
      const row = await prisma.user.findUnique({
        where: { id: userId },
        select: { email: true, stripeSubscriptionId: true },
      });
      if (!row) return null;
      return { email: row.email, stripeSubscriptionId: row.stripeSubscriptionId };
    },
    async listStoredKeys(userId) {
      const [generations, assets, projects, posts, jobs, expressions] = await Promise.all([
        prisma.generation.findMany({ where: { userId }, select: { imageUrl: true } }),
        prisma.asset.findMany({
          where: { userId },
          select: { imageKey: true, displayKey: true, normalMapKey: true, legacyImageUrl: true },
        }),
        prisma.project.findMany({ where: { userId }, select: { styleLockedRefImageKey: true } }),
        prisma.communityPost.findMany({ where: { userId }, select: { imageUrl: true } }),
        prisma.stPackJob.findMany({ where: { userId }, select: { baseKey: true, zipKey: true, gridKey: true } }),
        prisma.stPackExpression.findMany({
          where: { job: { userId } },
          select: { editKey: true, videoKey: true, webpKey: true, gifKey: true, pngKey: true },
        }),
      ]);
      const values: Array<string | null> = [];
      for (const row of generations) values.push(row.imageUrl);
      for (const row of assets) values.push(row.imageKey, row.displayKey, row.normalMapKey, row.legacyImageUrl);
      for (const row of projects) values.push(row.styleLockedRefImageKey);
      for (const row of posts) values.push(row.imageUrl);
      for (const row of jobs) values.push(row.baseKey, row.zipKey, row.gridKey);
      for (const row of expressions) values.push(row.editKey, row.videoKey, row.webpKey, row.gifKey, row.pngKey);
      return values;
    },
    async cancelSubscription(subscriptionId) {
      await cancelSubscription(subscriptionId);
    },
    async deleteR2Prefixes(prefixes) {
      for (const prefix of prefixes) await assertR2(await deleteR2Prefix(prefix));
    },
    async deleteR2Keys(keys) {
      await assertR2(await deleteR2Keys(keys));
    },
    async deleteSupabaseObjects(userId) {
      const admin = createAdminClient();
      await deleteBucket(admin, "avatars", userId);
      await deleteBucket(admin, "generations", userId);
    },
    async purge(userId, emailA, emailB) {
      await prisma.$transaction(async (tx) => {
        await runAccountPurge(
          (sql, id, first, second) => tx.$executeRawUnsafe(sql, id, first, second),
          userId,
          emailA,
          emailB,
        );
      }, { timeout: 30_000, maxWait: 10_000 });
    },
    async deleteAuthUser(userId) {
      const admin = createAdminClient();
      const { error } = await admin.auth.admin.deleteUser(userId);
      if (error) throw error;
    },
  };
}
