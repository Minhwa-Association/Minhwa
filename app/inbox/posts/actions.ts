"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient, currentMember } from "@/lib/supabase/server";
import { canUseInbox } from "@/lib/roles";
import { publishStored } from "@/lib/comms/posts-publish";
import { polishCaption } from "@/lib/comms/caption";
import { readTone } from "@/lib/comms/tone";
import { CAPTION_MAX, MAX_POST_PHOTOS, POSTS_BUCKET, SCHEDULE_MIN_AHEAD_MS, SHAPES, stockholmToDate, type PostRow, type PostShape } from "@/lib/comms/posts";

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

/** "Publish" pressed by a person. */
async function publishRow(id: string, memberId: string, from: PostRow["status"][] = ["draft", "failed"]): Promise<string | null> {
  return publishStored(await createClient(), id, memberId, from);
}

/** The chosen day and time (Stockholm) as an instant, or why it cannot be used. */
function scheduleTime(date: string, time: string): { at: Date } | { error: string } {
  const at = stockholmToDate(date, time);
  if (!at) return { error: "Choose a day and a time." };
  if (at.getTime() < Date.now() + SCHEDULE_MIN_AHEAD_MS) return { error: "Choose a time at least 15 minutes from now." };
  if (at.getTime() > Date.now() + 366 * 24 * 60 * 60 * 1000) return { error: "Choose a time within a year." };
  return { at };
}
const NOT_READY = "The database is not ready for scheduled posts yet (migration v28 has not been run).";

/** New post from the composer: the photos are already in the bucket (cropped in the browser). */
export async function createPost(input: { id: string; caption: string; photos: string[]; shape: string; publish: boolean; schedule?: { date: string; time: string } | null }): Promise<{ ok?: "draft" | "published" | "scheduled"; id?: string; error?: string }> {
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
  if (input.schedule) {
    const when = scheduleTime(String(input.schedule.date), String(input.schedule.time));
    if ("error" in when) return { id, error: `Saved as a draft, but not scheduled. ${when.error}` };
    const { error: sErr } = await supabase.from("ig_posts").update({ status: "scheduled", scheduled_at: when.at.toISOString(), scheduled_by: me.id }).eq("id", id);
    if (sErr) return { id, error: `Saved as a draft, but not scheduled. ${/scheduled|check/.test(sErr.message) ? NOT_READY : sErr.message}` };
    revalidatePath("/inbox/posts");
    return { ok: "scheduled", id };
  }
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
  const { error } = await supabase.from("ig_posts").update({ caption: String(fd.get("caption") ?? "").trim().slice(0, CAPTION_MAX) }).eq("id", id).in("status", ["draft", "failed", "scheduled"]);
  revalidatePath("/inbox/posts");
  back(`/inbox/posts/${id}`, error ? { error: error.message } : { ok: "saved" });
}

/** Draft page: save the caption and publish. */
export async function publishDraft(fd: FormData) {
  const me = await inboxUser();
  const id = String(fd.get("post_id") ?? "");
  if (!isUuid(id)) back("/inbox/posts", { error: "Unknown post." });
  const supabase = await createClient();
  await supabase.from("ig_posts").update({ caption: String(fd.get("caption") ?? "").trim().slice(0, CAPTION_MAX) }).eq("id", id).in("status", ["draft", "failed", "scheduled"]);
  const err = await publishRow(id, me.id, ["draft", "failed", "scheduled"]);
  revalidatePath("/inbox/posts");
  if (err) back(`/inbox/posts/${id}`, { error: err });
  back("/inbox/posts", { ok: "published" });
}

/** Draft or scheduled page: save the caption and set (or change) the time it goes out. */
export async function schedulePost(fd: FormData) {
  const me = await inboxUser();
  const id = String(fd.get("post_id") ?? "");
  if (!isUuid(id)) back("/inbox/posts", { error: "Unknown post." });
  const when = scheduleTime(String(fd.get("date") ?? ""), String(fd.get("time") ?? ""));
  if ("error" in when) back(`/inbox/posts/${id}`, { error: when.error });
  const supabase = await createClient();
  const { data, error } = await supabase.from("ig_posts")
    .update({ caption: String(fd.get("caption") ?? "").trim().slice(0, CAPTION_MAX), status: "scheduled", scheduled_at: when.at.toISOString(), scheduled_by: me.id, error: null })
    .eq("id", id).in("status", ["draft", "failed", "scheduled"]).select("id");
  revalidatePath("/inbox/posts");
  if (error) back(`/inbox/posts/${id}`, { error: /scheduled|check/.test(error.message) ? NOT_READY : error.message });
  if (!(data ?? []).length) back(`/inbox/posts/${id}`, { error: "This post is already published or being published." });
  back("/inbox/posts", { ok: "scheduled" });
}

/** Scheduled page: take the post back to the drafts. */
export async function unschedulePost(fd: FormData) {
  await inboxUser();
  const id = String(fd.get("post_id") ?? "");
  if (!isUuid(id)) back("/inbox/posts", { error: "Unknown post." });
  const supabase = await createClient();
  const { error } = await supabase.from("ig_posts").update({ caption: String(fd.get("caption") ?? "").trim().slice(0, CAPTION_MAX), status: "draft", scheduled_at: null }).eq("id", id).eq("status", "scheduled");
  revalidatePath("/inbox/posts");
  back(`/inbox/posts/${id}`, error ? { error: error.message } : { ok: "draft" });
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
