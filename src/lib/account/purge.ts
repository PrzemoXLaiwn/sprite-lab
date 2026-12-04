/**
 * Rows removed or anonymised for one account.
 *
 * Verified against the live schema (project gbrwxjuuoybihdbyvqyz, 30 Nov 2026).
 * These tables have no ON DELETE CASCADE from public.users, so they are named
 * here. Cascades that do fire when public.users is deleted, and are therefore
 * not repeated: asset_signals, assets, community_posts, generations (and from
 * those: image_analyses, verification_records, project_folders), notifications,
 * post_comments, post_likes, projects, reports.reporter_id.
 * reports.reported_user_id is ON DELETE SET NULL.
 *
 * Payment rows and the cost ledger are anonymised, not deleted. See the
 * account-deletion PR note. `erased` is a shared non-identifying token, not a user.
 *
 * Avatar and generation files in Supabase Storage are removed through the
 * Storage API. A trigger on storage.objects rejects a direct DELETE.
 */

export const ERASED_ACTOR_ID = "erased";

export type PurgeStep = { name: string; sql: string };

const bound = "AND $2 <> '' AND $3 <> ''";

export function accountPurgeStatements(): PurgeStep[] {
  return [
    {
      name: "credit_transactions",
      sql: `UPDATE public.credit_transactions
            SET user_id = NULL, description = NULL, admin_id = NULL
            WHERE user_id = $1 ${bound}`,
    },
    {
      name: "credit_transactions_admin",
      sql: `UPDATE public.credit_transactions
            SET admin_id = NULL, description = 'Credit grant'
            WHERE admin_id = $1 ${bound}`,
    },
    {
      name: "operations",
      sql: `UPDATE public.operations
            SET user_id = '${ERASED_ACTOR_ID}', ip_hash = NULL, input_hash = NULL
            WHERE user_id = $1 ${bound}`,
    },
    {
      name: "provider_calls",
      sql: `UPDATE public.provider_calls
            SET user_id = NULL, error = NULL
            WHERE user_id = $1 ${bound}`,
    },
    {
      name: "analysis_jobs",
      sql: `DELETE FROM public.analysis_jobs
            WHERE generation_id IN (SELECT id FROM public.generations WHERE user_id = $1)
            ${bound}`,
    },
    {
      name: "dungeon_skill_scores",
      sql: `DELETE FROM public.dungeon_skill_scores
            WHERE generation_id IN (SELECT id FROM public.generations WHERE user_id = $1)
            ${bound}`,
    },
    {
      name: "generation_events",
      sql: `DELETE FROM public.generation_events
            WHERE (user_id = $1 OR generation_id IN (SELECT id FROM public.generations WHERE user_id = $1))
            ${bound}`,
    },
    {
      name: "generation_feedback",
      sql: `DELETE FROM public.generation_feedback
            WHERE (user_id = $1 OR generation_id IN (SELECT id FROM public.generations WHERE user_id = $1))
            ${bound}`,
    },
    {
      name: "comments",
      sql: `DELETE FROM public.comments
            WHERE (user_id = $1 OR generation_id IN (SELECT id FROM public.generations WHERE user_id = $1))
            ${bound}`,
    },
    {
      name: "likes",
      sql: `DELETE FROM public.likes
            WHERE (user_id = $1 OR generation_id IN (SELECT id FROM public.generations WHERE user_id = $1))
            ${bound}`,
    },
    {
      name: "chat_messages",
      sql: `DELETE FROM public.chat_messages WHERE user_id = $1 ${bound}`,
    },
    {
      name: "feedback",
      sql: `DELETE FROM public.feedback
            WHERE user_id = $1 OR lower(email) = lower($2) OR lower(email) = lower($3)`,
    },
    {
      name: "funnel_events",
      sql: `DELETE FROM public.funnel_events WHERE user_id = $1 ${bound}`,
    },
    {
      name: "pending_generations",
      sql: `DELETE FROM public.pending_generations WHERE user_id = $1 ${bound}`,
    },
    {
      name: "subscription_cancellations",
      sql: `DELETE FROM public.subscription_cancellations WHERE user_id = $1 ${bound}`,
    },
    {
      name: "st_pack_jobs",
      sql: `DELETE FROM public.st_pack_jobs WHERE user_id = $1 ${bound}`,
    },
    {
      name: "dungeon_prizes",
      sql: `DELETE FROM public.dungeon_prizes WHERE user_id = $1 ${bound}`,
    },
    {
      name: "dungeon_runs",
      sql: `DELETE FROM public.dungeon_runs WHERE user_id = $1 ${bound}`,
    },
    {
      name: "dungeon_parties",
      sql: `DELETE FROM public.dungeon_parties WHERE user_id = $1 ${bound}`,
    },
    {
      name: "email_logs",
      sql: `DELETE FROM public.email_logs
            WHERE user_id = $1 OR lower(email) = lower($2) OR lower(email) = lower($3)`,
    },
    {
      name: "waitlist_entries",
      sql: `DELETE FROM public.waitlist_entries
            WHERE (lower(email) = lower($2) OR lower(email) = lower($3))
            AND $1 <> ''`,
    },
    {
      name: "auth_flow_state",
      sql: `DELETE FROM auth.flow_state WHERE user_id = CAST($1 AS uuid) ${bound}`,
    },
    {
      name: "storage_multipart_parts",
      sql: `DELETE FROM storage.s3_multipart_uploads_parts WHERE owner_id = $1 ${bound}`,
    },
    {
      name: "storage_multipart_uploads",
      sql: `DELETE FROM storage.s3_multipart_uploads WHERE owner_id = $1 ${bound}`,
    },
    {
      name: "referred_by",
      sql: `UPDATE public.users SET referred_by = NULL
            WHERE referred_by = $1 AND id <> $1 ${bound}`,
    },
    {
      name: "reports_moderator",
      sql: `UPDATE public.reports SET moderator_id = NULL, moderator_note = NULL
            WHERE moderator_id = $1 ${bound}`,
    },
    {
      name: "users",
      sql: `DELETE FROM public.users WHERE id = $1 ${bound}`,
    },
  ];
}

export type PurgeExec = (sql: string, userId: string, emailA: string, emailB: string) => Promise<number>;

export async function runAccountPurge(exec: PurgeExec, userId: string, emailA: string, emailB: string): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const step of accountPurgeStatements()) {
    counts[step.name] = await exec(step.sql, userId, emailA, emailB);
  }
  return counts;
}
