import type { SupabaseClient } from "@supabase/supabase-js";
import { createServiceClient } from "@/lib/supabase/service";
import { publishPost } from "@/lib/comms/instagram";
import { sendMail } from "@/lib/mail/resend";
import { APP_REPLY_HEADER, replyCopyAddress } from "@/lib/comms/mail";
import { postPhotoUrl, stockholmParts, type PostRow } from "@/lib/comms/posts";

/**
 * Send one stored post to Instagram. It is marked "publishing" first, so two taps (or a tap and the clock)
 * cannot post it twice. Returns null when it went out, otherwise why not (the post is then "failed").
 */
export async function publishStored(supabase: SupabaseClient, id: string, memberId: string | null, from: PostRow["status"][]): Promise<string | null> {
  const { data: rows, error } = await supabase.from("ig_posts").update({ status: "publishing", error: null }).eq("id", id).in("status", from).select("*");
  if (error) return error.message;
  const post = (rows ?? [])[0] as PostRow | undefined;
  if (!post) return "This post is already published or being published.";
  try {
    const { id: mediaId, permalink } = await publishPost(post.photos.map(postPhotoUrl), post.caption);
    await supabase.from("ig_posts").update({ status: "published", ig_media_id: mediaId, permalink, published_by: memberId ?? post.scheduled_by ?? null, published_at: new Date().toISOString() }).eq("id", id);
    return null;
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Instagram did not take the post.";
    console.error(`[instagram] publish: ${msg}`);
    await supabase.from("ig_posts").update({ status: "failed", error: msg.slice(0, 500) }).eq("id", id);
    return msg;
  }
}

/** The clock's part (v28): publish the scheduled posts whose time has come; mail when Instagram refuses one. */
export async function publishDuePosts(now = new Date()): Promise<{ due: number; published: number; failed: number; note: string | null }> {
  const supabase = createServiceClient();
  const { data, error } = await supabase.from("ig_posts").select("id, caption, scheduled_at, scheduled_by").eq("status", "scheduled").lte("scheduled_at", now.toISOString()).order("scheduled_at").limit(3);
  if (error) return { due: 0, published: 0, failed: 0, note: /scheduled_at/.test(error.message) ? null : error.message };   // before v28: nothing to do
  const due = (data ?? []) as Pick<PostRow, "id" | "caption" | "scheduled_at" | "scheduled_by">[];
  let published = 0, failed = 0;
  for (const p of due) {
    const why = await publishStored(supabase, p.id, null, ["scheduled"]);
    if (!why) { published++; continue; }
    if (why.startsWith("This post is already")) continue;
    failed++;
    try {
      const { data: who } = p.scheduled_by ? await supabase.from("members").select("email").eq("id", p.scheduled_by).maybeSingle() : { data: null };
      const to = [...new Set([replyCopyAddress(), (who as { email?: string | null } | null)?.email].filter((x): x is string => !!x && x.includes("@")).map((x) => x.toLowerCase()))];
      const app = (process.env.APP_URL || "https://app.minhwa.org").replace(/\/$/, "");
      const text = [
        `The post scheduled for ${p.scheduled_at ? stockholmParts(p.scheduled_at).text : "now"} was not published.`,
        "", `Instagram said: ${why}`, "",
        p.caption ? `"${p.caption.replace(/\s+/g, " ").slice(0, 200)}"\n` : "",
        `Open it to try again: ${app}/inbox/posts/${p.id}`,
      ].join("\n");
      for (const t of to) await sendMail({ to: t, subject: "A scheduled Instagram post was not published", text, headers: { [APP_REPLY_HEADER]: "post-failed" } });
    } catch (e) { console.error("scheduled post mail", e instanceof Error ? e.message : e); }
  }
  return { due: due.length, published, failed, note: null };
}
