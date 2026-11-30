"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient, currentMember } from "@/lib/supabase/server";
import { canSeeMemberIds, canUseOffice, canUsePayments, hasRole } from "@/lib/roles";
import { parseMembersPaste, parsePeriodPaste, type PeriodPreviewRow } from "@/lib/office";

/** Office (v20) — what a person can do on the Office pages. The database checks every right again. */

async function officeUser() {
  const me = await currentMember();
  if (!me) redirect("/login");
  if (!canUseOffice(me)) redirect("/");
  return me;
}
async function adminUser() {
  const me = await officeUser();
  if (!hasRole(me, "admin")) redirect("/office");
  return me;
}

function go(path: string, q: Record<string, string | number | null | undefined>): never {
  const qs = Object.entries(q).filter(([, v]) => v !== null && v !== undefined && v !== "").map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join("&");
  redirect(qs ? `${path}?${qs}` : path);
}
function refresh() {
  for (const p of ["/office", "/office/members", "/office/import", "/office/periods", "/office/applications"]) revalidatePath(p);
}
const s = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();
const isUuid = (v: string) => /^[0-9a-f-]{36}$/i.test(v);
const dateOrNull = (v: string) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);

/* ───────── import from minhwa.org ───────── */

/** Step 1 — read what was pasted and put it in the waiting table with a suggestion per row. Nothing reaches the register yet. */
export async function pasteImport(fd: FormData) {
  await adminUser();
  const type = s(fd, "member_type") === "supporting" ? "supporting" : "full";
  const rows = parseMembersPaste(String(fd.get("text") ?? ""));
  if (rows.length === 0) go("/office/import", { error: "Couldn't find any member rows in that. Copy the whole table on the website's Members List — from the first name to the last row — and paste it here." });
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("office_import_paste", { p_rows: rows, p_type: type });
  if (error) go("/office/import", { error: error.message });
  refresh();
  go("/office/import", { ok: "pasted", n: (data as { rows?: number } | null)?.rows ?? rows.length });
}

/** Step 2 — one row's choice: link to a member, create a new one, skip, or leave it open. */
export async function decideImportRow(fd: FormData) {
  await adminUser();
  const decision = s(fd, "decision");
  const member = s(fd, "member_id");
  const supabase = await createClient();
  const { error } = await supabase.rpc("office_import_decide", {
    p_row: s(fd, "row_id"), p_decision: decision, p_member: decision === "link" && isUuid(member) ? member : null, p_name: s(fd, "name") || null,
  });
  if (error) go("/office/import", { error: error.message });
  refresh();
  go("/office/import", { ok: "decided" });
}

/** Step 3 — apply, only from the confirmation screen (the form carries confirm=yes). */
export async function applyImport(fd: FormData) {
  await adminUser();
  if (s(fd, "confirm") !== "yes") go("/office/import", { confirm: 1 });
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("office_import_apply");
  if (error) go("/office/import", { error: error.message });
  const r = (data ?? {}) as { linked?: number; created?: number; failed?: number; waiting?: number };
  refresh();
  go("/office/import", { ok: "applied", linked: r.linked ?? 0, created: r.created ?? 0, failed: r.failed ?? 0 });
}

export async function clearImport() {
  await adminUser();
  const supabase = await createClient();
  const { error } = await supabase.rpc("office_import_clear");
  if (error) go("/office/import", { error: error.message });
  refresh();
  go("/office/import", { ok: "cleared" });
}

/* ───────── a member ───────── */

export async function saveMember(fd: FormData) {
  await officeUser();
  const id = s(fd, "member_id");
  const supabase = await createClient();
  const { error } = await supabase.rpc("office_member_save", {
    p_member: id, p_name: s(fd, "name"), p_phone: s(fd, "phone"), p_email: s(fd, "email"),
    p_type: s(fd, "member_type") === "supporting" ? "supporting" : "full", p_language: s(fd, "language"),
    p_board: fd.get("board") === "1", p_joined_on: dateOrNull(s(fd, "joined_on")), p_left_on: dateOrNull(s(fd, "left_on")), p_note: s(fd, "note").slice(0, 1000),
    p_status: s(fd, "status") === "pending" ? "pending" : "member",
  });
  if (error) go(`/office/members/${id}`, { error: error.message });
  refresh(); revalidatePath(`/office/members/${id}`);
  go(`/office/members/${id}`, { ok: "saved" });
}

/**
 * Show one identity number. Called from the Show button (a client component) and answered straight to it —
 * the number is never put in a link or a page address. The database writes down who looked, and when.
 */
export async function revealMemberId(memberId: string): Promise<{ value: string | null; error?: string }> {
  const me = await currentMember();
  if (!me || !canSeeMemberIds(me)) return { value: null, error: "Admin or Treasurer only." };
  if (!isUuid(memberId)) return { value: null, error: "No such member." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("member_id_reveal", { p_member: memberId });
  if (error) return { value: null, error: error.message };
  revalidatePath(`/office/members/${memberId}`);
  return { value: (data as string | null) ?? "" };
}

export async function setMemberId(fd: FormData) {
  const me = await officeUser();
  const id = s(fd, "member_id");
  if (!canSeeMemberIds(me)) go(`/office/members/${id}`, { error: "Admin or Treasurer only." });
  if (!s(fd, "personnummer")) go(`/office/members/${id}`, { error: "Type the number first." });
  const supabase = await createClient();
  const { error } = await supabase.rpc("member_id_set", { p_member: id, p_personnummer: s(fd, "personnummer") });
  if (error) go(`/office/members/${id}`, { error: error.message });
  refresh(); revalidatePath(`/office/members/${id}`);
  go(`/office/members/${id}`, { ok: "id_saved" });
}

/* ───────── membership periods ───────── */

async function periodUser() {
  const me = await currentMember();
  if (!me) redirect("/login");
  if (!(hasRole(me, "admin") || canUsePayments(me))) redirect("/office");
  return me;
}

/** Confirm a period — from a bank line (tx_id) or from a date typed by hand. */
export async function confirmPeriod(fd: FormData) {
  await periodUser();
  const back = s(fd, "back") || "/office/periods";
  const tx = s(fd, "tx_id");
  const fee = parseInt(s(fd, "fee_sek"), 10);
  const supabase = await createClient();
  const { error } = await supabase.rpc("membership_confirm", {
    p_member: s(fd, "member_id"), p_tx: isUuid(tx) ? tx : null, p_start: dateOrNull(s(fd, "starts_on")),
    p_type: s(fd, "member_type") || null, p_fee: Number.isFinite(fee) ? fee : null, p_note: s(fd, "note").slice(0, 200) || null,
  });
  if (error) go(back, { error: error.message });
  refresh(); revalidatePath(back);
  go(back, { ok: "period" });
}

export async function removePeriod(fd: FormData) {
  await periodUser();
  const back = s(fd, "back") || "/office/periods";
  const supabase = await createClient();
  const { error } = await supabase.rpc("membership_remove", { p_id: s(fd, "membership_id") });
  if (error) go(back, { error: error.message });
  refresh(); revalidatePath(back);
  go(back, { ok: "period_removed" });
}

export async function saveFees(fd: FormData) {
  await adminUser();
  const n = (k: string) => parseInt(s(fd, k), 10);
  const [full, supporting, months] = [n("fee_full_sek"), n("fee_supporting_sek"), n("membership_months")];
  if (![full, supporting, months].every(Number.isFinite)) go("/office/periods", { error: "Numbers only, please." });
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_membership_settings", { p_full: full, p_supporting: supporting, p_months: months });
  if (error) go("/office/periods", { error: error.message });
  refresh();
  go("/office/periods", { ok: "fees" });
}

/* ───────── paste a list of fee dates (v20.1) ───────── */

type MatchRow = { idx: number; member_id: string | null; member_name: string | null; matches: number; latest_start: string | null; latest_end: string | null };

/** Step 1 — read the pasted rows and say who each name is. Writes nothing. Answered straight to the form. */
export async function previewPeriodPaste(text: string): Promise<{ rows: PeriodPreviewRow[]; error?: string }> {
  const me = await currentMember();
  if (!me || !(hasRole(me, "admin") || canUsePayments(me))) return { rows: [], error: "Admin or Treasurer only." };
  const parsed = parsePeriodPaste(String(text ?? "").slice(0, 200_000));
  if (parsed.length === 0) return { rows: [], error: "Couldn't find any rows. Copy the rows from the sheet — name in the first column, the day the fee was paid in the second." };
  if (parsed.length > 500) return { rows: [], error: "Too many rows at once (500 at most)." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("membership_bulk_match", { p_names: parsed.map((r) => r.name) });
  if (error) return { rows: [], error: error.message };
  const byIdx = new Map(((data ?? []) as MatchRow[]).map((m) => [m.idx, m]));
  return {
    rows: parsed.map((r, i) => {
      const m = byIdx.get(i + 1);
      return { ...r, member_id: m?.member_id ?? null, member_name: m?.member_name ?? null, matches: m?.matches ?? 0, latest_start: m?.latest_start ?? null, latest_end: m?.latest_end ?? null };
    }),
  };
}

/** Step 2 — add the rows the person left ticked, after the "Yes, add" press. */
export async function applyPeriodPaste(rows: { member_id: string; starts_on: string; fee_sek: number | null; note: string | null }[]): Promise<{ added: number; skipped: number; error?: string }> {
  const me = await currentMember();
  if (!me || !(hasRole(me, "admin") || canUsePayments(me))) return { added: 0, skipped: 0, error: "Admin or Treasurer only." };
  const clean = (Array.isArray(rows) ? rows : [])
    .filter((r) => r && isUuid(String(r.member_id)) && dateOrNull(String(r.starts_on)))
    .map((r) => ({ member_id: r.member_id, starts_on: r.starts_on, fee_sek: Number.isFinite(r.fee_sek as number) ? String(r.fee_sek) : "", note: (r.note ?? "").slice(0, 200) }));
  if (clean.length === 0) return { added: 0, skipped: 0, error: "Nothing ticked to add." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("membership_bulk_apply", { p_rows: clean });
  if (error) return { added: 0, skipped: 0, error: error.message };
  refresh();
  const r = (data ?? {}) as { added?: number; skipped?: number };
  return { added: r.added ?? 0, skipped: r.skipped ?? 0 };
}

/* ───────── applications from the app (v23) ───────── */

/** Tell the applicant the door is open. A mail that fails never undoes the decision. */
async function mailWelcome(to: string | null | undefined, name: string | null | undefined) {
  if (!to) return false;
  try {
    const { sendMail } = await import("@/lib/mail/resend");
    await sendMail({
      to,
      subject: "Welcome to the Minhwa Association",
      text: `Hi ${name ?? ""},\n\nYour membership application has been approved. You can now log in at https://app.minhwa.org with your mobile number.\n\nMinhwa Association`,
    });
    return true;
  } catch {
    return false;
  }
}

export async function approveApplication(fd: FormData) {
  await officeUser();
  const member = s(fd, "member_id");
  if (!isUuid(member)) go("/office/applications", { error: "That application is not there." });
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("office_application_approve", { p_member: member });
  if (error) go("/office/applications", { error: error.message });
  const r = (data ?? {}) as { name?: string; email?: string };
  const mailed = await mailWelcome(r.email, r.name);
  refresh();
  go("/office/applications", { ok: mailed ? "approved_mailed" : "approved" });
}

export async function declineApplication(fd: FormData) {
  await officeUser();
  const member = s(fd, "member_id");
  if (!isUuid(member)) go("/office/applications", { error: "That application is not there." });
  if (s(fd, "confirm") !== "yes") go("/office/applications", { decline: member });
  const supabase = await createClient();
  const { error } = await supabase.rpc("office_application_decline", { p_member: member });
  if (error) go("/office/applications", { error: error.message });
  refresh();
  go("/office/applications", { ok: "declined" });
}

export async function linkApplication(fd: FormData) {
  await officeUser();
  const member = s(fd, "member_id");
  const target = s(fd, "target_id");
  if (!isUuid(member) || !isUuid(target)) go("/office/applications", { error: "Choose the member in the register to link to." });
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("office_application_link", { p_member: member, p_target: target });
  if (error) go("/office/applications", { error: error.message });
  const r = (data ?? {}) as { name?: string; email?: string };
  const mailed = await mailWelcome(r.email, r.name);
  refresh();
  go("/office/applications", { ok: mailed ? "linked_mailed" : "linked" });
}
