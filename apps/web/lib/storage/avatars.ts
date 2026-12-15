import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

const EXT_BY_MIME: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

/**
 * 512x512 WebP via sharp where sharp can load (Node). On Cloudflare Workers
 * there is no native sharp, so the original image is kept; the route has
 * already capped it at 5 MB and JPEG/PNG/WebP, and the UI crops it with CSS.
 */
async function prepareAvatar(
  buffer: Buffer,
  mime: string,
): Promise<{ data: Buffer; contentType: string; ext: string }> {
  try {
    const { default: sharp } = await import("sharp");
    const data = await sharp(buffer)
      .resize(512, 512, { fit: "cover", position: "center" })
      .webp({ quality: 85 })
      .toBuffer();
    return { data, contentType: "image/webp", ext: "webp" };
  } catch {
    return { data: buffer, contentType: mime, ext: EXT_BY_MIME[mime] ?? "img" };
  }
}

export async function resizeAndUploadAvatar(
  buffer: Buffer,
  coachId: string,
  supabaseAdmin: SupabaseClient,
  mime = "image/webp",
): Promise<string> {
  const avatar = await prepareAvatar(buffer, mime);

  const path = `${coachId}/${Date.now()}.${avatar.ext}`;

  const { error } = await supabaseAdmin.storage
    .from("coach-avatars")
    .upload(path, avatar.data, { contentType: avatar.contentType, upsert: false });

  if (error) throw new Error(`Avatar upload failed: ${error.message}`);

  return supabaseAdmin.storage.from("coach-avatars").getPublicUrl(path).data.publicUrl;
}

export async function deleteAvatar(path: string, supabaseAdmin: SupabaseClient): Promise<void> {
  await supabaseAdmin.storage.from("coach-avatars").remove([path]);
}
