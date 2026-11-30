import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { safeFetchImage, SafeFetchError } from "@/lib/safe-fetch";
import { safeDownloadName } from "@/lib/file-download";

/** Same-origin file download. Content-Disposition forces a save, including GIFs the browser would otherwise only display. */
export async function GET(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Please log in." }, { status: 401 });

  const url = new URL(request.url);
  const target = url.searchParams.get("url") ?? "";
  const filename = safeDownloadName(url.searchParams.get("filename") ?? "spritelab.png");
  try {
    const { buffer, contentType } = await safeFetchImage(target, { maxBytes: 25 * 1024 * 1024, timeoutMs: 20_000 });
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": contentType.startsWith("image/") ? contentType : "application/octet-stream",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "private, max-age=60",
      },
    });
  } catch (err) {
    if (err instanceof SafeFetchError && (err.code === "INVALID_URL" || err.code === "HOST_NOT_ALLOWED")) {
      return NextResponse.json({ error: "That file can't be downloaded." }, { status: 400 });
    }
    return NextResponse.json({ error: "Couldn't download that file." }, { status: 502 });
  }
}
