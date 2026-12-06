import { createServiceClient } from "@/lib/supabase/service";
import { sendMail } from "@/lib/mail/resend";
import { APP_REPLY_HEADER, replyCopyAddress } from "@/lib/comms/mail";
import { COMMENT_PREFIX } from "@/lib/comms/instagram";
import { displayName, IG_REPLY_WINDOW_MS, leftText, type ThreadRow } from "@/lib/comms/types";

/** How long before the 24 hours are over the reminder goes out (the same line the Inbox marks red). */
export const REMIND_BEFORE_MS = 3 * 60 * 60 * 1000;

type Row = Pick<ThreadRow, "id" | "channel" | "external_id" | "counterpart_name" | "counterpart_handle" | "last_in_at" | "assigned_to"> & { last_preview: string | null; gist: string | null; reminded_for: string | null };

/**
 * One mail for the Instagram direct messages that are still unanswered and close in under 3 hours.
 * It goes to the association mailbox and to whoever is set as "Answering" (when the register has their mail).
 * Each incoming message is reminded about once (comms_threads.reminded_for).
 */
export async function remindClosingDms(now = Date.now()): Promise<{ due: number; sent: boolean; note: string | null }> {
  const supabase = createServiceClient();
  const from = new Date(now - IG_REPLY_WINDOW_MS).toISOString();                      // older: already closed
  const to = new Date(now - IG_REPLY_WINDOW_MS + REMIND_BEFORE_MS).toISOString();     // newer: more than 3 h left
  const { data, error } = await supabase.from("comms_threads")
    .select("id, channel, external_id, counterpart_name, counterpart_handle, last_in_at, assigned_to, last_preview, gist, reminded_for")
    .eq("channel", "instagram").eq("status", "open").neq("topic", "notice")
    .not("external_id", "like", `${COMMENT_PREFIX}%`)
    .gt("last_in_at", from).lte("last_in_at", to).limit(50);
  if (error) return { due: 0, sent: false, note: error.message };
  const due = ((data ?? []) as Row[]).filter((t) => t.last_in_at && t.reminded_for !== t.last_in_at);
  if (due.length === 0) return { due: 0, sent: false, note: null };

  const mailbox = replyCopyAddress();
  const ids = [...new Set(due.map((t) => t.assigned_to).filter((x): x is string => !!x))];
  const { data: people } = ids.length ? await supabase.from("members").select("id, name, email").in("id", ids) : { data: [] as { id: string; name: string; email: string | null }[] };
  const P = (people ?? []) as { id: string; name: string; email: string | null }[];
  const recipients = [...new Set([mailbox, ...P.map((p) => p.email)].filter((x): x is string => !!x && x.includes("@")).map((x) => x.toLowerCase()))];
  if (recipients.length === 0) return { due: due.length, sent: false, note: "no address to send the reminder to" };

  const app = (process.env.APP_URL || "https://app.minhwa.org").replace(/\/$/, "");
  const lines = due.map((t) => {
    const left = new Date(t.last_in_at!).getTime() + IG_REPLY_WINDOW_MS - now;
    const who = P.find((p) => p.id === t.assigned_to)?.name ?? "nobody yet";
    const said = (t.gist ?? t.last_preview ?? "").replace(/\s+/g, " ").slice(0, 160);
    return `${displayName(t)} — ${leftText(left)} left · answering: ${who}\n${said ? `"${said}"\n` : ""}${app}/inbox/messages?t=${t.id}`;
  });
  const subject = due.length === 1 ? `Instagram message from ${displayName(due[0])} closes soon` : `${due.length} Instagram messages close soon`;
  const text = [
    "Instagram only lets us answer a direct message within 24 hours of their last message.",
    due.length === 1 ? "This one is still unanswered and closes in under 3 hours:" : "These are still unanswered and close in under 3 hours:",
    "", lines.join("\n\n"), "",
    "After that it can only be answered from the Instagram app.",
  ].join("\n");

  let sent = 0; let note: string | null = null;
  for (const to of recipients) {
    try { await sendMail({ to, subject, text, headers: { [APP_REPLY_HEADER]: "reminder" } }); sent++; }
    catch (e) { note = e instanceof Error ? e.message : "could not send"; console.error("inbox reminder", note); }
  }
  if (sent === 0) return { due: due.length, sent: false, note };
  for (const t of due) await supabase.from("comms_threads").update({ reminded_for: t.last_in_at }).eq("id", t.id);
  return { due: due.length, sent: true, note };
}
