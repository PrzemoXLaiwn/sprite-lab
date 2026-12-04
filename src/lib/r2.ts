import { GetObjectCommand, S3Client, PutObjectCommand, DeleteObjectCommand, ListObjectsV2Command, DeleteObjectsCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

/**
 * Cloudflare R2 Storage Client
 * Primary storage for SpriteLab images - zero egress costs!
 */

// ===========================================
// R2 CLIENT CONFIGURATION
// ===========================================

function getR2Client(): S3Client | null {
  const accountId = process.env.R2_ACCOUNT_ID;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;

  if (!accountId || !accessKeyId || !secretAccessKey) {
    return null;
  }

  return new S3Client({
    region: "auto",
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId,
      secretAccessKey,
    },
  });
}

// ===========================================
// HELPER FUNCTIONS
// ===========================================

/**
 * Check if R2 is properly configured
 */
export function isR2Configured(): boolean {
  return !!(
    process.env.R2_ACCOUNT_ID &&
    process.env.R2_ACCESS_KEY_ID &&
    process.env.R2_SECRET_ACCESS_KEY &&
    process.env.R2_BUCKET_NAME &&
    process.env.R2_PUBLIC_URL
  );
}

/**
 * Generate a unique file path for R2
 */
function generateFilePath(userId: string, extension: string = "png"): string {
  const timestamp = Date.now();
  const randomId = Math.random().toString(36).substring(2, 10);
  return `generations/${userId}/${timestamp}-${randomId}.${extension}`;
}

/**
 * Get the public URL for a file path
 */
function getPublicUrl(filePath: string): string {
  const publicUrl = process.env.R2_PUBLIC_URL || "";
  // Ensure no double slashes
  const cleanUrl = publicUrl.endsWith("/") ? publicUrl.slice(0, -1) : publicUrl;
  return `${cleanUrl}/${filePath}`;
}

/**
 * Extract file path from R2 public URL
 */
function extractFilePath(imageUrl: string): string | null {
  const publicUrl = process.env.R2_PUBLIC_URL || "";
  if (!imageUrl.startsWith(publicUrl)) {
    return null;
  }
  // Remove the public URL prefix to get the file path
  let filePath = imageUrl.replace(publicUrl, "");
  // Remove leading slash if present
  if (filePath.startsWith("/")) {
    filePath = filePath.substring(1);
  }
  return filePath;
}

// ===========================================
// MAIN FUNCTIONS
// ===========================================

/**
 * Upload an image from URL to R2
 * Downloads the image and re-uploads to R2 for permanent storage
 */
export async function uploadToR2(
  imageUrl: string,
  userId: string
): Promise<{ success: boolean; url?: string; error?: string }> {
  try {
    const client = getR2Client();
    const bucketName = process.env.R2_BUCKET_NAME;

    if (!client || !bucketName) {
      return { success: false, error: "R2 not configured" };
    }

    // Download the image
    console.log("[R2] 📥 Downloading image from source...");
    // Source is a server-produced provider URL; bound it so a stalled CDN
    // can't consume the calling route's whole maxDuration.
    const response = await fetch(imageUrl, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) {
      throw new Error(`Failed to fetch image: ${response.statusText}`);
    }

    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    // Determine content type
    const contentType = response.headers.get("content-type") || "image/png";
    const extension = contentType.includes("webp") ? "webp" :
                      contentType.includes("jpeg") || contentType.includes("jpg") ? "jpg" : "png";

    // Generate file path
    const filePath = generateFilePath(userId, extension);

    // Upload to R2
    console.log(`[R2] 📤 Uploading to R2: ${filePath}`);
    const command = new PutObjectCommand({
      Bucket: bucketName,
      Key: filePath,
      Body: buffer,
      ContentType: contentType,
      CacheControl: "public, max-age=31536000", // 1 year cache
    });

    await client.send(command);

    const publicUrl = getPublicUrl(filePath);
    console.log(`[R2] ✅ Upload successful: ${publicUrl}`);

    return { success: true, url: publicUrl };

  } catch (error) {
    console.error("[R2] ❌ Upload error:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "R2 upload failed",
    };
  }
}

/**
 * Upload a base64 image to R2
 */
export async function uploadBase64ToR2(
  base64Data: string,
  userId: string,
  contentType: string = "image/png"
): Promise<{ success: boolean; url?: string; error?: string }> {
  try {
    const client = getR2Client();
    const bucketName = process.env.R2_BUCKET_NAME;

    if (!client || !bucketName) {
      return { success: false, error: "R2 not configured" };
    }

    // Remove data URL prefix if present
    let cleanBase64 = base64Data;
    if (base64Data.includes(",")) {
      cleanBase64 = base64Data.split(",")[1];
    }

    // Convert base64 to buffer
    const buffer = Buffer.from(cleanBase64, "base64");

    // Determine extension from content type
    const extension = contentType.includes("webp") ? "webp" :
                      contentType.includes("jpeg") || contentType.includes("jpg") ? "jpg" : "png";

    // Generate file path
    const filePath = generateFilePath(userId, extension);

    // Upload to R2
    console.log(`[R2] 📤 Uploading base64 to R2: ${filePath}`);
    const command = new PutObjectCommand({
      Bucket: bucketName,
      Key: filePath,
      Body: buffer,
      ContentType: contentType,
      CacheControl: "public, max-age=31536000", // 1 year cache
    });

    await client.send(command);

    const publicUrl = getPublicUrl(filePath);
    console.log(`[R2] ✅ Base64 upload successful: ${publicUrl}`);

    return { success: true, url: publicUrl };

  } catch (error) {
    console.error("[R2] ❌ Base64 upload error:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "R2 upload failed",
    };
  }
}

/**
 * Delete an image from R2
 */
export async function deleteFromR2(
  imageUrl: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const client = getR2Client();
    const bucketName = process.env.R2_BUCKET_NAME;

    if (!client || !bucketName) {
      return { success: false, error: "R2 not configured" };
    }

    // Extract file path from URL
    const filePath = extractFilePath(imageUrl);
    if (!filePath) {
      // Not an R2 URL, nothing to delete
      return { success: true };
    }

    console.log(`[R2] 🗑️ Deleting from R2: ${filePath}`);
    const command = new DeleteObjectCommand({
      Bucket: bucketName,
      Key: filePath,
    });

    await client.send(command);
    console.log("[R2] ✅ Delete successful");

    return { success: true };

  } catch (error) {
    console.error("[R2] ❌ Delete error:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "R2 delete failed",
    };
  }
}

/**
 * Upload a Buffer to R2 at a CALLER-SPECIFIED key.
 *
 * Unlike uploadToR2 / uploadBase64ToR2 above (which auto-generate paths
 * via the private generateFilePath helper), this function puts the
 * object at exactly the key the caller supplies. Intended for the
 * module-2 pipeline, which builds keys via src/lib/r2/keys.ts per the
 * `gen/{userId}/{projectId}/{assetId}[_display|_n].png` convention.
 *
 * Returns {success, error?} rather than throwing — the orchestrator
 * wraps failures into StorageError itself so the pipeline's typed-error
 * discipline stays clean.
 */
/**
 * Upload an in-memory PNG buffer as a generation asset for `userId`.
 * Auto-generates a unique key under `generations/{userId}/...` and returns
 * the public URL. Used by the pixelate post-processing step where the
 * source bytes are already in memory and we don't want to re-upload via
 * a fetch round-trip.
 */
export async function uploadGenerationBufferToR2(
  buffer: Buffer,
  userId: string,
  extension: string = "png"
): Promise<{ success: boolean; url?: string; error?: string }> {
  const filePath = generateFilePath(userId, extension);
  const contentType = extension === "png" ? "image/png" : `image/${extension}`;
  const result = await uploadBufferToR2(buffer, filePath, contentType);
  if (!result.success) return result;
  return { success: true, url: getPublicUrl(filePath) };
}

/** Uploads are a few MB at most and normally take well under a second. */
export const R2_UPLOAD_TIMEOUT_MS = 20_000;

export async function uploadBufferToR2(
  buffer: Buffer,
  key: string,
  contentType: string = "image/png"
): Promise<{ success: boolean; error?: string }> {
  try {
    const client = getR2Client();
    const bucketName = process.env.R2_BUCKET_NAME;

    if (!client || !bucketName) {
      return { success: false, error: "R2 not configured" };
    }

    const command = new PutObjectCommand({
      Bucket: bucketName,
      Key: key,
      Body: buffer,
      ContentType: contentType,
      CacheControl: "public, max-age=31536000",
    });

    // A hung PUT must not hold a paid request until the platform kills it
    // (the operation would then never be refunded in time)
    await client.send(command, { abortSignal: AbortSignal.timeout(R2_UPLOAD_TIMEOUT_MS) });

    return { success: true };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "R2 upload failed",
    };
  }
}

/** Public URL for an object key (no I/O). */
export function getR2PublicUrl(key: string): string {
  return getPublicUrl(key);
}

/**
 * A presigned GET the browser can follow. Path-style on this account's R2
 * endpoint only. Virtual-hosted names (`bucket.account.r2…`) do not resolve,
 * which is what Chrome reports as "site wasn't available".
 */
export function signedDownloadUrlOk(url: string, accountId: string): boolean {
  try {
    return new URL(url).hostname === `${accountId}.r2.cloudflarestorage.com`;
  } catch {
    return false;
  }
}

/** Redirect when the signed URL is on our R2 host; otherwise stream the bytes. */
export function zipDelivery(signed: string | null, accountId: string | undefined): "redirect" | "stream" {
  if (!signed || !accountId || !signedDownloadUrlOk(signed, accountId)) return "stream";
  return "redirect";
}

function getR2PresignClient(): S3Client | null {
  const accountId = process.env.R2_ACCOUNT_ID;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  if (!accountId || !accessKeyId || !secretAccessKey) return null;
  return new S3Client({
    region: "auto",
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId, secretAccessKey },
    forcePathStyle: true,
    // SDK defaults add a checksum the browser never sends, and R2 then rejects the GET.
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
}

/**
 * Short-lived URL so the browser downloads straight from storage.
 * Null when R2 is not configured, the signer hangs, or the host is not ours.
 */
export async function getR2SignedGetUrl(
  key: string,
  opts: { contentType: string; filename: string; expiresSeconds?: number },
): Promise<string | null> {
  const accountId = process.env.R2_ACCOUNT_ID;
  const client = getR2PresignClient();
  const bucketName = process.env.R2_BUCKET_NAME;
  if (!client || !bucketName || !accountId) return null;
  const filename = opts.filename.replace(/["\r\n]/g, "");
  const command = new GetObjectCommand({
    Bucket: bucketName,
    Key: key,
    ResponseContentType: opts.contentType,
    ResponseContentDisposition: `attachment; filename="${filename}"`,
  });
  const signed = await Promise.race([
    getSignedUrl(client, command, { expiresIn: opts.expiresSeconds ?? 180 }),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 2_000)),
  ]);
  if (!signed || !signedDownloadUrlOk(signed, accountId)) return null;
  return signed;
}

/** Stream an object without buffering it. Content-Length is the stored size. */
export async function getR2ObjectStream(key: string): Promise<{ body: ReadableStream<Uint8Array>; contentLength: number } | null> {
  const client = getR2Client();
  const bucketName = process.env.R2_BUCKET_NAME;
  if (!client || !bucketName) return null;
  const out = await client.send(new GetObjectCommand({ Bucket: bucketName, Key: key }), { abortSignal: AbortSignal.timeout(30_000) });
  if (!out.Body) return null;
  const contentLength = Number(out.ContentLength || 0);
  if (!contentLength) return null;
  return { body: out.Body.transformToWebStream(), contentLength };
}

function httpStatusOf(error: unknown): number | undefined {
  return (error as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata?.httpStatusCode;
}

/**
 * Read an object by key. Returns null when it doesn't exist (or R2 is not
 * configured); throws on other storage errors so callers can tell
 * "gone" from "storage down".
 */
export async function getR2ObjectBuffer(key: string): Promise<Buffer | null> {
  const client = getR2Client();
  const bucketName = process.env.R2_BUCKET_NAME;
  if (!client || !bucketName) return null;
  try {
    const out = await client.send(new GetObjectCommand({ Bucket: bucketName, Key: key }));
    if (!out.Body) return null;
    return Buffer.from(await out.Body.transformToByteArray());
  } catch (error) {
    const name = (error as { name?: string } | null)?.name;
    if (name === "NoSuchKey" || name === "NotFound" || httpStatusOf(error) === 404) return null;
    throw error;
  }
}

/**
 * Create an object only if nothing exists at `key` (If-None-Match: *).
 * Returns "created", or "exists" when another request got there first —
 * R2 evaluates the condition atomically, so this works as a one-shot lock.
 */
export async function putR2ObjectIfAbsent(
  key: string,
  body: Buffer | string,
  contentType: string = "application/octet-stream"
): Promise<"created" | "exists"> {
  const client = getR2Client();
  const bucketName = process.env.R2_BUCKET_NAME;
  if (!client || !bucketName) throw new Error("R2 not configured");
  try {
    await client.send(new PutObjectCommand({
      Bucket: bucketName,
      Key: key,
      Body: body,
      ContentType: contentType,
      IfNoneMatch: "*",
    }));
    return "created";
  } catch (error) {
    const name = (error as { name?: string } | null)?.name;
    if (httpStatusOf(error) === 412 || name === "PreconditionFailed") return "exists";
    throw error;
  }
}

/**
 * A prefix we are willing to empty. It must be one account's folder.
 * `generations/`, `users/` and `gen/` on their own are refused.
 */
export function isAccountScopedR2Prefix(prefix: string): boolean {
  return /^(generations|users|gen)\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/$/i.test(prefix);
}

/**
 * A single object we are willing to delete. User folders, or an ST Pack
 * file that is not the `st-packs/` root. Callers still have to prove an
 * ST Pack key belongs to the account before they pass it in.
 */
export function isDeletableR2Key(key: string): boolean {
  if (!key || key.includes("..") || key.startsWith("/") || key.endsWith("/")) return false;
  if (/^(generations|users|gen)\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/.+/i.test(key)) return true;
  if (/^st-packs\/bases\/[A-Za-z0-9._-]{8,}$/.test(key)) return true;
  if (/^st-packs\/[A-Za-z0-9_-]{8,}\/.+/.test(key)) return true;
  return false;
}

function getR2BulkClient(): S3Client | null {
  const accountId = process.env.R2_ACCOUNT_ID;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  if (!accountId || !accessKeyId || !secretAccessKey) return null;
  return new S3Client({
    region: "auto",
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId, secretAccessKey },
    // Default checksums on bulk delete are rejected by R2.
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
}

const R2_DELETE_PAGE = 1000;
const R2_DELETE_CAP = 20_000;

async function deleteKeyBatch(client: S3Client, bucket: string, keys: string[]): Promise<void> {
  for (let i = 0; i < keys.length; i += R2_DELETE_PAGE) {
    const chunk = keys.slice(i, i + R2_DELETE_PAGE);
    const out = await client.send(new DeleteObjectsCommand({
      Bucket: bucket,
      Delete: { Objects: chunk.map((Key) => ({ Key })), Quiet: true },
    }), { abortSignal: AbortSignal.timeout(30_000) });
    if (out.Errors?.length) {
      throw new Error("R2 refused to delete one or more objects");
    }
  }
}

/**
 * Delete every object under one account folder. Refuses a prefix that is
 * not scoped to a single user id. Missing objects are not an error.
 */
export async function deleteR2Prefix(prefix: string): Promise<{ deleted: number; error?: string }> {
  if (!isAccountScopedR2Prefix(prefix)) return { deleted: 0, error: "Refusing an unsafe R2 prefix" };
  const client = getR2BulkClient();
  const bucketName = process.env.R2_BUCKET_NAME;
  if (!client || !bucketName) return { deleted: 0, error: "R2 not configured" };

  let deleted = 0;
  let token: string | undefined;
  try {
    do {
      const page = await client.send(new ListObjectsV2Command({
        Bucket: bucketName,
        Prefix: prefix,
        ContinuationToken: token,
        MaxKeys: R2_DELETE_PAGE,
      }), { abortSignal: AbortSignal.timeout(30_000) });
      const listed = (page.Contents ?? []).map((object) => object.Key).filter((key): key is string => !!key);
      const keys = listed.filter((key) => key.startsWith(prefix) && isDeletableR2Key(key));
      if (keys.length !== listed.length) return { deleted, error: "Refusing an object outside the account folder" };
      if (keys.length) {
        await deleteKeyBatch(client, bucketName, keys);
        deleted += keys.length;
      }
      if (deleted > R2_DELETE_CAP) return { deleted, error: "Too many files to delete in one request" };
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
    return { deleted };
  } catch (error) {
    return { deleted, error: error instanceof Error ? error.message : "R2 delete failed" };
  }
}

/** Delete specific keys. Every key must pass isDeletableR2Key or nothing is deleted. */
export async function deleteR2Keys(keys: string[]): Promise<{ deleted: number; error?: string }> {
  const unique = [...new Set(keys.filter(Boolean))];
  if (unique.length === 0) return { deleted: 0 };
  if (unique.some((key) => !isDeletableR2Key(key))) {
    return { deleted: 0, error: "Refusing an R2 key that is not scoped to one account" };
  }
  const client = getR2BulkClient();
  const bucketName = process.env.R2_BUCKET_NAME;
  if (!client || !bucketName) return { deleted: 0, error: "R2 not configured" };
  try {
    await deleteKeyBatch(client, bucketName, unique);
    return { deleted: unique.length };
  } catch (error) {
    return { deleted: 0, error: error instanceof Error ? error.message : "R2 delete failed" };
  }
}

/** Delete an object by key. Deleting a missing key is not an error. */
export async function deleteR2Key(key: string): Promise<{ success: boolean; error?: string }> {
  try {
    const client = getR2Client();
    const bucketName = process.env.R2_BUCKET_NAME;
    if (!client || !bucketName) return { success: false, error: "R2 not configured" };
    await client.send(new DeleteObjectCommand({ Bucket: bucketName, Key: key }));
    return { success: true };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : "R2 delete failed" };
  }
}

/**
 * Check if a URL is an R2 URL
 */
export function isR2Url(url: string): boolean {
  const publicUrl = process.env.R2_PUBLIC_URL || "";
  return url.startsWith(publicUrl);
}

/**
 * Check if a URL is a Supabase Storage URL
 */
export function isSupabaseUrl(url: string): boolean {
  return url.includes("supabase.co") || url.includes("supabase.in");
}
