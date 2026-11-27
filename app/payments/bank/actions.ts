"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient, currentMember } from "@/lib/supabase/server";
import { canUsePayments } from "@/lib/roles";

/** Payments → Bank lines (v22) — sort an incoming line into what it was for. The database checks every right again. */

async function treasurer() {
  const me = await currentMember();
  if (!me) redirect("/login");
  if (!canUsePayments(me)) redirect("/");
  return me;
}
function go(q: Record<string, string | number | null | undefined>): never {
  const qs = Object.entries(q).filter(([, v]) => v !== null && v !== undefined && v !== "").map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join("&");
  redirect(qs ? `/payments/bank?${qs}` : "/payments/bank");
}
function refresh() {
  for (const p of ["/payments/bank", "/payments", "/payments/tax", "/office", "/office/members", "/office/periods"]) revalidatePath(p);
}
const s = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();
const isUuid = (v: string) => /^[0-9a-f-]{36}$/i.test(v);
/** "300" · "300,50" · "1 400" → a number, or null. */
function amount(v: string): number | null {
  const t = v.replace(/[\s  ]/g, "").replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const n = Number(t);
  return n > 0 ? n : null;
}

/** The whole line is one member's membership fee. */
export async function confirmFee(fd: FormData) {
  await treasurer();
  const member = s(fd, "member_id");
  const amt = amount(s(fd, "amount"));
  if (!isUuid(member)) go({ error: "Pick the member the fee is for." });
  if (amt === null) go({ error: "The amount is missing." });
  const supabase = await createClient();
  const { error } = await supabase.rpc("bank_sort", { p_tx: s(fd, "tx_id"), p_parts: [{ kind: "membership", amount: amt, member_id: member }], p_remember: true });
  if (error) go({ error: error.message });
  refresh();
  go({ ok: "fee" });
}

/** It looked like a fee, and is not — it goes back among the unsorted lines. */
export async function notFee(fd: FormData) {
  await treasurer();
  const supabase = await createClient();
  const { error } = await supabase.rpc("bank_not_fee", { p_tx: s(fd, "tx_id"), p_not: true });
  if (error) go({ error: error.message });
  refresh();
  go({ ok: "not_fee" });
}

/** One line, up to six parts: each a membership fee for someone, or an income category. They must add up to the line. */
export async function sortLine(fd: FormData) {
  await treasurer();
  const parts: { kind: string; amount: number; member_id?: string; category_code?: string; note?: string }[] = [];
  for (let i = 1; i <= 6; i++) {
    const what = s(fd, `what_${i}`);
    const raw = s(fd, `amount_${i}`);
    if (!what && !raw) continue;
    const amt = amount(raw);
    if (!what) go({ error: `Part ${i}: say what it was for.`, open: s(fd, "tx_id") });
    if (amt === null) go({ error: `Part ${i}: the amount is missing or not a number.`, open: s(fd, "tx_id") });
    const member = s(fd, `member_${i}`);
    const note = s(fd, `note_${i}`).slice(0, 200) || undefined;
    if (what === "membership") {
      if (!isUuid(member)) go({ error: `Part ${i}: a membership fee needs the member it is for.`, open: s(fd, "tx_id") });
      parts.push({ kind: "membership", amount: amt as number, member_id: member, note });
    } else if (what.startsWith("cat:")) {
      parts.push({ kind: "category", amount: amt as number, category_code: what.slice(4), member_id: isUuid(member) ? member : undefined, note });
    } else {
      go({ error: `Part ${i}: unknown choice.`, open: s(fd, "tx_id") });
    }
  }
  if (parts.length === 0) go({ error: "Say what the money was for — at least one part.", open: s(fd, "tx_id") });
  const supabase = await createClient();
  const { error } = await supabase.rpc("bank_sort", { p_tx: s(fd, "tx_id"), p_parts: parts, p_remember: true });
  if (error) go({ error: error.message, open: s(fd, "tx_id") });
  refresh();
  go({ ok: "sorted", n: parts.length });
}

/** Take a sorted line apart again — its parts and the membership periods that came from it are removed. */
export async function unsortLine(fd: FormData) {
  await treasurer();
  const supabase = await createClient();
  const { error } = await supabase.rpc("bank_unsort", { p_tx: s(fd, "tx_id") });
  if (error) go({ error: error.message });
  refresh();
  go({ ok: "unsorted" });
}
