import { timingSafeEqual } from "node:crypto";
import { createServiceClient } from "@/lib/supabase/service";
import { remindClosingDms } from "@/lib/comms/remind";

/**
 * The Inbox clock. The database (pg_cron, migration v27) posts here every 15 minutes with the token kept
 * in app_cron; anything else is refused. Each run does only what is due, so a repeated call does nothing twice.
 */
export const runtime = "nodejs";
export const maxDuration = 30;

export async function POST(req: Request) {
  const given = req.headers.get("x-cron-token") ?? "";
  const supabase = createServiceClient();
  const { data } = await supabase.from("app_cron").select("token").eq("id", 1).maybeSingle();
  const expected = String(data?.token ?? "");
  const a = Buffer.from(given), b = Buffer.from(expected);
  if (!expected || a.length !== b.length || !timingSafeEqual(a, b)) return Response.json({ error: "not allowed" }, { status: 403 });
  const reminder = await remindClosingDms();
  if (reminder.due > 0 || reminder.note) console.log("inbox tick", JSON.stringify({ reminder }));
  return Response.json({ ok: true, reminder });
}
