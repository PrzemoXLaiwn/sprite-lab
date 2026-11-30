import { NextResponse } from "next/server";
import { AccountDeletionError, deleteOwnAccount } from "@/lib/account/delete-account";
import { createAccountDeletionIO } from "@/lib/account/delete-account-io";
import { rateLimitAccountDeletion } from "@/lib/rate-limit";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "You need to be signed in." }, { status: 401 });

  const { blocked } = await rateLimitAccountDeletion(user.id);
  if (blocked) return blocked;

  let confirmation = "";
  try {
    const body = await request.json();
    if (body && typeof body === "object" && typeof body.confirmation === "string") {
      confirmation = body.confirmation;
    }
  } catch {
    confirmation = "";
  }

  try {
    await deleteOwnAccount(
      { userId: user.id, email: user.email ?? null, confirmation },
      createAccountDeletionIO(),
    );
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof AccountDeletionError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    }
    console.error("[delete-account] unexpected failure");
    return NextResponse.json(
      { error: "We couldn't delete your account. Nothing was removed. Try again, or email support@sprite-lab.com." },
      { status: 500 },
    );
  }
}
