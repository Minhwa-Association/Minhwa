"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient, currentMember } from "@/lib/supabase/server";
import { canUseInbox } from "@/lib/roles";
import { publishPost } from "@/lib/comms/instagram";
import { polishCaption } from "@/lib/comms/caption";
import { readTone } from "@/lib/comms/tone";
import { CAPTION_MAX, MAX_POST_PHOTOS, POSTS_BUCKET, postPhotoUrl, SHAPES, type PostRow, type PostShape } from "@/lib/comms/posts";

/** Inbox → Posts (v25). Every action: logged in + inbox access. Nothing goes to Instagram until a person presses Publish. */

async function inboxUser() {
  const me = await currentMember();
  if (!me) redirect("/login");
  if (!canUseInbox(me)) redirect("/");
  return me;
}
const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
function back(path: string, q: Record<string, string>): never {
  redirect(`${path}?${Object.entries(q).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&")}`);
}

/** The "Make English" button: returns the polished caption (nothing is saved or posted). */
export async function polishCaptionAction(typed: string, lang: string): Promise<{ text?: string; error?: string }> {
  await inboxUser();
  const t = String(typed ?? "").slice(0, 4000);
  if (!t.trim()) return { error: "Write something first, in Korean or English." };
  const tone = await readTone(await createClient(), "posts");
  const { text, note } = await polishCaption(t, lang === "ko" || lang === "sv" ? lang : "en", tone);
  return text ? { text } : { error: `Could not write it (${note ?? "no answer"}).` };
}

/** Send one stored post to Instagram. Marks it "publishing" first so two taps cannot post twice. */
async function publishRow(id: string, memberId: string): Promise<string | null> {
  const supabase = await createClient();
  const { data: rows, error } = await supabase.from("ig_posts").update({ status: "publishing", error: null }).eq("id", id).in("status", ["draft", "failed"]).select("*");
  if (error) return error.message;
  const post = (rows ?? [])[0] as PostRow | undefined;
  if (!post) return "This post is already published or being published.";
  try {
    const { id: mediaId, permalink } = await publishPost(post.photos.map(postPhotoUrl), post.caption);
    await supabase.from("ig_posts").update({ status: "published", ig_media_id: mediaId, permalink, published_by: memberId, published_at: new Date().toISOString() }).eq("id", id);
    return null;
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Instagram did not take the post.";
    console.error(`[instagram] publish: ${msg}`);
    await supabase.from("ig_posts").update({ status: "failed", error: msg.slice(0, 500) }).eq("id", id);
    return msg;
  }
}

/** New post from the composer: the photos are already in the bucket (cropped in the browser). */
export async function createPost(input: { id: string; caption: string; photos: string[]; shape: string; publish: boolean }): Promise<{ ok?: "draft" | "published"; id?: string; error?: string }> {
  const me = await inboxUser();
  const id = String(input.id ?? "");
  if (!isUuid(id)) return { error: "Something went wrong with this post. Reload the page and try again." };
  const photos = (Array.isArray(input.photos) ? input.photos : []).map(String).filter((p) => p.startsWith(`${id}/`) && p.endsWith(".jpg")).slice(0, MAX_POST_PHOTOS);
  if (!photos.length) return { error: "Add at least one photo." };
  const shape = (input.shape in SHAPES ? input.shape : "portrait") as PostShape;
  const caption = String(input.caption ?? "").trim().slice(0, CAPTION_MAX);
  const supabase = await createClient();
  const { error } = await supabase.from("ig_posts").insert({ id, caption, photos, shape, created_by: me.id });
  if (error) return { error: /ig_posts/.test(error.message) && /exist|schema/.test(error.message) ? "The database is not ready for posts yet (migration v25 has not been run)." : error.message };
  revalidatePath("/inbox/posts");
  if (!input.publish) return { ok: "draft", id };
  const err = await publishRow(id, me.id);
  revalidatePath("/inbox/posts");
  return err ? { id, error: `Saved as a draft, but not published. ${err}` } : { ok: "published", id };
}

/** Draft page: save the caption. */
export async function saveCaption(fd: FormData) {
  await inboxUser();
  const id = String(fd.get("post_id") ?? "");
  if (!isUuid(id)) back("/inbox/posts", { error: "Unknown post." });
  const supabase = await createClient();
  const { error } = await supabase.from("ig_posts").update({ caption: String(fd.get("caption") ?? "").trim().slice(0, CAPTION_MAX) }).eq("id", id).in("status", ["draft", "failed"]);
  revalidatePath("/inbox/posts");
  back(`/inbox/posts/${id}`, error ? { error: error.message } : { ok: "saved" });
}

/** Draft page: save the caption and publish. */
export async function publishDraft(fd: FormData) {
  const me = await inboxUser();
  const id = String(fd.get("post_id") ?? "");
  if (!isUuid(id)) back("/inbox/posts", { error: "Unknown post." });
  const supabase = await createClient();
  await supabase.from("ig_posts").update({ caption: String(fd.get("caption") ?? "").trim().slice(0, CAPTION_MAX) }).eq("id", id).in("status", ["draft", "failed"]);
  const err = await publishRow(id, me.id);
  revalidatePath("/inbox/posts");
  if (err) back(`/inbox/posts/${id}`, { error: err });
  back("/inbox/posts", { ok: "published" });
}

/** Draft page: throw a draft away (its photos too). A published post is only removed from this list. */
export async function deletePost(fd: FormData) {
  await inboxUser();
  const id = String(fd.get("post_id") ?? "");
  if (!isUuid(id)) back("/inbox/posts", { error: "Unknown post." });
  const supabase = await createClient();
  const { data } = await supabase.from("ig_posts").select("photos, status").eq("id", id).maybeSingle();
  if (data?.status === "publishing") back(`/inbox/posts/${id}`, { error: "This post is being published right now." });
  const { error } = await supabase.from("ig_posts").delete().eq("id", id);
  if (error) back(`/inbox/posts/${id}`, { error: error.message });
  const photos = (data?.photos ?? []) as string[];
  if (photos.length) await supabase.storage.from(POSTS_BUCKET).remove(photos);
  revalidatePath("/inbox/posts");
  back("/inbox/posts", { ok: "removed" });
}
