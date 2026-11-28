"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient, currentMember } from "@/lib/supabase/server";
import { canUsePayments } from "@/lib/roles";

/** Office → Expenses (v22.5) — give an outgoing bank line its category. The database checks every right again. */

async function treasurer() {
  const me = await currentMember();
  if (!me) redirect("/login");
  if (!canUsePayments(me)) redirect("/office/expenses");
  return me;
}
const s = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();
const isUuid = (v: string) => /^[0-9a-f-]{36}$/i.test(v);
function go(year: string, q: Record<string, string | number | null | undefined>): never {
  const all = { y: /^\d{4}$/.test(year) ? year : undefined, ...q };
  const qs = Object.entries(all).filter(([, v]) => v !== null && v !== undefined && v !== "").map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join("&");
  redirect(qs ? `/office/expenses?${qs}` : "/office/expenses");
}

/** Saves every line of the list that has a category chosen; the others stay as they are. */
export async function saveExpenseSort(fd: FormData) {
  await treasurer();
  const year = s(fd, "y");
  const rows: { tx_id: string; code: string }[] = [];
  for (const [k, v] of fd.entries()) {
    if (!k.startsWith("cat_")) continue;
    const tx = k.slice(4); const code = String(v).trim();
    if (isUuid(tx) && code) rows.push({ tx_id: tx, code });
  }
  if (rows.length === 0) go(year, { error: "Choose a category for at least one line." });
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("bank_out_set", { p_rows: rows });
  if (error) go(year, { error: error.message });
  revalidatePath("/office/expenses");
  go(year, { ok: "sorted", n: Number(data ?? rows.length) });
}

/** Takes the category off one line again — it goes back to the list of lines to sort. */
export async function clearExpense(fd: FormData) {
  await treasurer();
  const year = s(fd, "y");
  const tx = s(fd, "tx_id");
  if (!isUuid(tx)) go(year, { error: "Line not found." });
  const supabase = await createClient();
  const { error } = await supabase.rpc("bank_out_clear", { p_tx: tx });
  if (error) go(year, { error: error.message });
  revalidatePath("/office/expenses");
  go(year, { ok: "cleared", m: s(fd, "m") });
}
