/** Same-origin download URL. A cross-origin fetch of an R2 GIF fails CORS, and the popup fallback is blocked once the click handler has awaited. */

const UNSAFE = /[^a-z0-9._-]+/gi;

export function safeDownloadName(filename: string, fallback = "spritelab.png"): string {
  const base = filename.split(/[/\\]/).pop() ?? fallback;
  const cleaned = base.replace(UNSAFE, "-").replace(/^-+|-+$/g, "");
  return cleaned.slice(0, 80) || fallback;
}

export function downloadHref(url: string, filename: string, origin?: string): string {
  if (!/^https?:/i.test(url)) return url;
  if (origin && url.startsWith(origin)) return url;
  const name = safeDownloadName(filename);
  return `/api/download?url=${encodeURIComponent(url)}&filename=${encodeURIComponent(name)}`;
}
