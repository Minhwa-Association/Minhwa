import { timingSafeEqual } from "node:crypto";
import { createServiceClient } from "@/lib/supabase/service";
import { remindClosingDms } from "@/lib/comms/remind";
import { publishDuePosts } from "@/lib/comms/posts-publish";

/**
 * The Inbox clock. The database (pg_cron, migration v27) posts here every 15 minutes with the token kept
 * in app_cron; anything else is refused. Each run does only what is due, so a repeated call does nothing twice.
 */
export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: Request) {
  const given = req.headers.get("x-cron-token") ?? "";
  const supabase = createServiceClient();
  const { data } = await supabase.from("app_cron").select("token").eq("id", 1).maybeSingle();
  const expected = String(data?.token ?? "");
  const a = Buffer.from(given), b = Buffer.from(expected);
  if (!expected || a.length !== b.length || !timingSafeEqual(a, b)) return Response.json({ error: "not allowed" }, { status: 403 });
  const reminder = await remindClosingDms().catch((e) => ({ due: 0, sent: false, note: e instanceof Error ? e.message : "reminder failed" }));
  const posts = await publishDuePosts().catch((e) => ({ due: 0, published: 0, failed: 0, note: e instanceof Error ? e.message : "posts failed" }));
  if (reminder.due > 0 || reminder.note || posts.due > 0 || posts.note) console.log("inbox tick", JSON.stringify({ reminder, posts }));
  return Response.json({ ok: true, reminder, posts });
}
