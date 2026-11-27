import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient, currentMember } from "@/lib/supabase/server";
import { canUsePayments } from "@/lib/roles";
import { LoadError, Notice, TopNav } from "@/app/components";
import { SubmitButton } from "@/app/SubmitButton";
import { bankDate, bankWho, kr } from "@/lib/payments";
import { confirmFee, notFee, sortLine, unsortLine } from "./actions";

type Q = { error?: string; ok?: string; n?: string; open?: string };
type Suggestion = {
  tx_id: string; booked_on: string; amount_sek: number; counterparty: string | null; title: string; own_notes: string | null;
  member_id: string | null; member_name: string | null; reason: "name" | "payer" | "nobody" | "several"; fits: number;
};
type Line = { id: string; booked_on: string; amount_sek: number; title: string; counterparty: string | null; message: string | null; own_notes: string | null; not_fee: boolean; category_code: string | null };
type Part = { id: string; amount_sek: number; kind: string; category_code: string; note: string | null; member: { name: string } | null; category: { name: string } | null };
type Sorted = Line & { decided_at: string | null; parts: Part[] };
type Option = { id: string; label: string };
type Category = { code: string; name: string };

function okText(q: Q): string | undefined {
  switch (q.ok) {
    case "fee": return "Membership fee confirmed — the member's period runs from the day the money came.";
    case "not_fee": return "Not a fee — the line waits among the unsorted lines.";
    case "sorted": return `Line sorted into ${q.n ?? "its"} part${q.n === "1" ? "" : "s"}.`;
    case "unsorted": return "Taken apart again — the line is unsorted, and periods that came from it are removed.";
    default: return undefined;
  }
}

const REASON: Record<Suggestion["reason"], string> = {
  name: "same name", payer: "this name paid this member's fee before", nobody: "no member with this name", several: "this name could be paying for more than one member",
};

/**
 * Payments → Bank lines (Treasurer · Admin): what each incoming line was for, decided once.
 * A membership fee becomes a membership period; a line that covered several things is split into parts
 * (fee + material + …) so every krona lands in the right category for the books. (v22)
 */
export default async function BankLinesPage({ searchParams }: { searchParams: Promise<Q> }) {
  const me = await currentMember();
  if (!me) redirect("/login");
  if (!canUsePayments(me)) redirect("/");
  const q = await searchParams;
  const supabase = await createClient();
  const [{ data: sugg, error }, { data: lines }, { data: sorted }, { data: opts }, { data: cats }] = await Promise.all([
    supabase.rpc("bank_fee_suggestions"),
    supabase.from("bank_transactions").select("id, booked_on, amount_sek, title, counterparty, message, own_notes, not_fee, category_code")
      .eq("status", "unmatched").gt("amount_sek", 0).order("booked_on", { ascending: false }).order("imported_at", { ascending: false }).limit(300),
    supabase.from("bank_transactions")
      .select("id, booked_on, amount_sek, title, counterparty, message, own_notes, not_fee, category_code, decided_at, parts:bank_parts(id, amount_sek, kind, category_code, note, member:members!bank_parts_member_id_fkey(name), category:ledger_categories(name))")
      .eq("status", "sorted").order("decided_at", { ascending: false, nullsFirst: false }).limit(40),
    supabase.rpc("bank_member_options"),
    supabase.from("ledger_categories").select("code, name").eq("kind", "income").eq("active", true).neq("code", "membership").order("sort"),
  ]);
  const S = (sugg ?? []) as Suggestion[];
  const suggested = new Set(S.map((x) => x.tx_id));
  const L = ((lines ?? []) as Line[]).filter((t) => !suggested.has(t.id));
  const D = (sorted ?? []) as unknown as Sorted[];
  const M = (opts ?? []) as Option[];
  const C = (cats ?? []) as Category[];

  const SplitForm = ({ t }: { t: Line | Suggestion & { id: string } }) => (
    <details open={q.open === t.id} style={{ gridColumn: "1 / -1" }}>
      <summary className="muted small" style={{ cursor: "pointer" }}>Sort or split this line…</summary>
      <form action={sortLine} className="stack" style={{ gap: 6, marginTop: 8 }}>
        <input type="hidden" name="tx_id" value={t.id} />
        <div className="muted small">Up to six parts. They must add up to {kr(t.amount_sek)}. A membership fee starts that member&apos;s period on {t.booked_on}.</div>
        {[1, 2, 3, 4, 5, 6].map((i) => (
          <div key={i} className="row" style={{ gap: 6, flexWrap: "wrap" }}>
            <select name={`what_${i}`} className="inline" defaultValue="" aria-label={`Part ${i}: what`}>
              <option value="">{i === 1 ? "— what was it for? —" : "— (no more parts) —"}</option>
              <option value="membership">Membership fee</option>
              {C.map((c) => <option key={c.code} value={`cat:${c.code}`}>{c.name}</option>)}
            </select>
            <select name={`member_${i}`} className="inline" defaultValue="" aria-label={`Part ${i}: member`}>
              <option value="">— member (needed for a fee) —</option>
              {M.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
            <input name={`amount_${i}`} inputMode="decimal" placeholder="kr" aria-label={`Part ${i}: amount`} style={{ width: 90, minHeight: 40, padding: "6px 8px" }} defaultValue={i === 1 ? String(Number(t.amount_sek)) : ""} />
            <input name={`note_${i}`} placeholder="note (optional)" maxLength={200} aria-label={`Part ${i}: note`} style={{ width: 180, minHeight: 40, padding: "6px 8px", fontSize: 14 }} />
          </div>
        ))}
        <div><SubmitButton className="btn ink sm" pendingText="Sorting…">Sort the line</SubmitButton></div>
      </form>
    </details>
  );

  return (
    <main className="page wide">
      <div className="topbar">
        <div><h1>Payments · Bank lines</h1><div className="muted small"><Link href="/payments">← Payments</Link> · What each incoming line was for, decided once — the books and the member register both read it from here.</div></div>
        <TopNav current="payments" me={me} />
      </div>
      <div className="stack" style={{ gap: 18 }}>
        <Notice error={q.error} ok={q.ok} text={okText(q)} />
        <div className="notice">Seat, pass and Store payments are matched on the <Link href="/payments" style={{ textDecoration: "underline" }}>Payments</Link> page first. What is left over comes here.</div>

        {error ? <LoadError what="the bank lines" retry="/payments/bank" /> : (
          <section className="card stack paysect" style={{ padding: 18 }}>
            <h2>Membership fees <span className={`count ${S.length === 0 ? "zero" : ""}`}>{S.length}</span></h2>
            <div className="muted small">Incoming lines for exactly the fee, or with &ldquo;Membership&rdquo; in the bank note. Check whose it is and confirm — the period then runs 12 months from that day, and a pending applicant becomes a member.</div>
            {S.length === 0 && <div className="card dashed" style={{ padding: 16, textAlign: "center" }}>Nothing waiting here.</div>}
            {S.map((x) => {
              const w = bankWho({ title: x.title, counterparty: x.counterparty, message: null, own_notes: x.own_notes });
              return (
                <div key={x.tx_id} className="txrow">
                  <div className="muted small">{bankDate(x.booked_on)}</div>
                  <div style={{ minWidth: 0 }}>
                    <div><b>{w.who}</b></div>
                    <div className="muted small">{w.detail ? `${w.detail} · ` : ""}{REASON[x.reason]}</div>
                  </div>
                  <div className="amt">{kr(x.amount_sek)}</div>
                  <div className="actions">
                    <form action={confirmFee} className="row" style={{ gap: 6 }}>
                      <input type="hidden" name="tx_id" value={x.tx_id} /><input type="hidden" name="amount" value={String(Number(x.amount_sek))} />
                      <select name="member_id" className="inline" defaultValue={x.member_id ?? ""} aria-label="Whose fee">
                        <option value="">— whose fee? —</option>
                        {M.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                      </select>
                      <SubmitButton className="btn ink sm" pendingText="…">Confirm fee</SubmitButton>
                    </form>
                    <form action={notFee}><input type="hidden" name="tx_id" value={x.tx_id} /><button className="btn quiet sm">Not a fee</button></form>
                  </div>
                  <SplitForm t={{ ...x, id: x.tx_id }} />
                </div>
              );
            })}
          </section>
        )}

        <section className="card stack paysect" style={{ padding: 18 }}>
          <h2>Unsorted <span className={`count ${L.length === 0 ? "zero" : ""}`}>{L.length}</span></h2>
          <div className="muted small">Money that came in and is neither an app payment nor a plain fee. Say what it was for. One payment for several things — a fee and material, two people&apos;s fees — is split into parts.</div>
          {L.length === 0 && <div className="card dashed" style={{ padding: 16, textAlign: "center" }}>Every incoming line is accounted for.</div>}
          {L.map((t) => {
            const w = bankWho(t);
            return (
              <div key={t.id} className="txrow">
                <div className="muted small">{bankDate(t.booked_on)}</div>
                <div style={{ minWidth: 0 }}>
                  <div><b>{w.who}</b></div>
                  {(w.detail || t.category_code) && <div className="muted small">{w.detail}{t.category_code ? `${w.detail ? " · " : ""}Tax check: ${t.category_code}` : ""}</div>}
                </div>
                <div className="amt">{kr(t.amount_sek)}</div>
                <SplitForm t={t} />
              </div>
            );
          })}
        </section>

        <section className="card stack paysect" style={{ padding: 18 }}>
          <h2>Sorted recently <span className="muted small">(last {D.length})</span></h2>
          {D.length === 0 && <div className="muted">Nothing yet.</div>}
          {D.map((t) => {
            const w = bankWho(t);
            return (
              <div key={t.id} className="txrow">
                <div className="muted small">{bankDate(t.booked_on)}</div>
                <div style={{ minWidth: 0 }}>
                  <div><b>{w.who}</b></div>
                  <div className="muted small">{t.parts.map((p) => `${p.kind === "membership" ? "Membership fee" : (p.category?.name ?? p.category_code)}${p.member ? ` · ${p.member.name}` : ""} ${kr(p.amount_sek)}${p.note ? ` (${p.note})` : ""}`).join("  +  ")}</div>
                </div>
                <div className="amt">{kr(t.amount_sek)}</div>
                <div className="actions"><form action={unsortLine}><input type="hidden" name="tx_id" value={t.id} /><button className="btn quiet sm">Undo</button></form></div>
              </div>
            );
          })}
        </section>
      </div>
    </main>
  );
}
