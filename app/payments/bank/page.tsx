import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient, currentMember } from "@/lib/supabase/server";
import { canUsePayments } from "@/lib/roles";
import { LoadError, Notice, TopNav } from "@/app/components";
import { SubmitButton } from "@/app/SubmitButton";
import { bankDate, bankWho, kr } from "@/lib/payments";
import { attachManualFees, confirmFee, notFee, sortBulk, sortLine, unsortBatch, unsortLine } from "./actions";

type Q = { error?: string; ok?: string; n?: string; open?: string };
type Suggestion = {
  tx_id: string; booked_on: string; amount_sek: number; counterparty: string | null; title: string; own_notes: string | null;
  member_id: string | null; member_name: string | null; reason: "name" | "payer" | "nobody" | "several"; fits: number;
  has_manual: boolean; hint_member_id: string | null; hint_name: string | null;
};
type Group = { amount_sek: number; n: number; first_on: string; last_on: string; sample: string | null; suggestion: string | null; why: string; split_amount: number | null; split_why: string | null };
type Batch = { batch_id: string; n: number; what: string; total_sek: number; made_at: string };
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
    case "attached": return `${q.n ?? 0} fee line${q.n === "1" ? "" : "s"} attached to the periods entered by hand.`;
    case "bulk": return `${q.n ?? 0} line${q.n === "1" ? "" : "s"} sorted. They can be undone together under Batches.`;
    case "batch_undone": return `Batch undone — ${q.n ?? 0} line${q.n === "1" ? "" : "s"} are unsorted again.`;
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
  const [{ data: sugg, error }, { data: lines }, { data: sorted }, { data: opts }, { data: cats }, { data: groupRows }, { data: batchRows }, { data: balCats }] = await Promise.all([
    supabase.rpc("bank_fee_suggestions"),
    supabase.from("bank_transactions").select("id, booked_on, amount_sek, title, counterparty, message, own_notes, not_fee, category_code")
      .eq("status", "unmatched").gt("amount_sek", 0).order("booked_on", { ascending: false }).order("imported_at", { ascending: false }).limit(300),
    supabase.from("bank_transactions")
      .select("id, booked_on, amount_sek, title, counterparty, message, own_notes, not_fee, category_code, decided_at, parts:bank_parts(id, amount_sek, kind, category_code, note, member:members!bank_parts_member_id_fkey(name), category:ledger_categories(name))")
      .eq("status", "sorted").order("decided_at", { ascending: false, nullsFirst: false }).limit(40),
    supabase.rpc("bank_member_options"),
    supabase.from("ledger_categories").select("code, name").eq("kind", "income").eq("active", true).neq("code", "membership").order("sort"),
    supabase.rpc("bank_amount_groups"),
    supabase.rpc("bank_batches"),
    supabase.from("ledger_categories").select("code, name").eq("kind", "balance").eq("active", true).order("sort"),
  ]);
  const S = (sugg ?? []) as Suggestion[];
  const suggested = new Set(S.map((x) => x.tx_id));
  const L = ((lines ?? []) as Line[]).filter((t) => !suggested.has(t.id));
  const D = (sorted ?? []) as unknown as Sorted[];
  const M = (opts ?? []) as Option[];
  const C = (cats ?? []) as Category[];
  const NI = (balCats ?? []) as Category[];   // came in, but is not income: a loan, a transfer, money back
  const G = (groupRows ?? []) as Group[];
  const B = (batchRows ?? []) as Batch[];
  const attachable = S.filter((x) => x.member_id && x.has_manual).length;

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
              {NI.length > 0 && (
                <optgroup label="Not income — left out of the Tax check">
                  {NI.map((c) => <option key={c.code} value={`cat:${c.code}`}>{c.name}</option>)}
                </optgroup>
              )}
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
            <div className="row between" style={{ flexWrap: "wrap", gap: 8 }}>
              <h2>Membership fees <span className={`count ${S.length === 0 ? "zero" : ""}`}>{S.length}</span></h2>
              {attachable > 0 && <form action={attachManualFees}><SubmitButton className="btn ink sm" pendingText="Attaching…">Attach {attachable} to periods entered by hand</SubmitButton></form>}
            </div>
            <div className="muted small">Incoming lines for exactly the fee, or with &ldquo;Membership&rdquo; in the bank note. Check whose it is and confirm — the period then runs 12 months from that day, and a pending applicant becomes a member.</div>
            {S.length === 0 && <div className="card dashed" style={{ padding: 16, textAlign: "center" }}>Nothing waiting here.</div>}
            {S.map((x) => {
              const w = bankWho({ title: x.title, counterparty: x.counterparty, message: null, own_notes: x.own_notes });
              return (
                <div key={x.tx_id} className="txrow">
                  <div className="muted small">{bankDate(x.booked_on)}</div>
                  <div style={{ minWidth: 0 }}>
                    <div><b>{w.who}</b></div>
                    <div className="muted small">{w.detail ? `${w.detail} · ` : ""}{REASON[x.reason]}{x.member_id && x.has_manual ? " · a period entered by hand starts this day" : ""}{!x.member_id && x.hint_name ? ` · ${x.hint_name} has a period entered by hand from this day` : ""}</div>
                  </div>
                  <div className="amt">{kr(x.amount_sek)}</div>
                  <div className="actions">
                    <form action={confirmFee} className="row" style={{ gap: 6 }}>
                      <input type="hidden" name="tx_id" value={x.tx_id} /><input type="hidden" name="amount" value={String(Number(x.amount_sek))} />
                      <select name="member_id" className="inline" defaultValue={x.member_id ?? x.hint_member_id ?? ""} aria-label="Whose fee">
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

        {G.length > 0 && (
          <section className="card stack paysect" style={{ padding: 18 }}>
            <h2>By amount <span className="count">{G.length}</span></h2>
            <div className="muted small">Unsorted lines grouped by amount — handy for the time before the app, when seats and material were paid straight by Swish. The suggestion is a guess (the seat fee, or a price in the Store): change it where you know better. One press sorts the whole group; it can be undone as one batch.</div>
            {G.map((g) => (
              <form key={String(g.amount_sek)} action={sortBulk} className="txrow">
                <input type="hidden" name="amount" value={String(Number(g.amount_sek))} />
                <div className="muted small">{g.n}×</div>
                <div style={{ minWidth: 0 }}>
                  <div><b>{kr(g.amount_sek)}</b> <span className="muted small">· {g.why}{g.split_why ? ` · or: ${g.split_why}` : ""}</span></div>
                  <div className="muted small">{g.first_on === g.last_on ? g.first_on : `${g.first_on} – ${g.last_on}`}{g.sample ? ` · ${g.sample}${g.n > 3 ? " …" : ""}` : ""}</div>
                </div>
                <div className="amt">{kr(Number(g.amount_sek) * g.n)}</div>
                <div className="actions">
                  <input type="date" name="from" defaultValue={g.first_on} aria-label="From" style={{ width: "auto", minHeight: 40, padding: "4px 8px", fontSize: 14 }} />
                  <input type="date" name="to" defaultValue={g.last_on} aria-label="To" style={{ width: "auto", minHeight: 40, padding: "4px 8px", fontSize: 14 }} />
                  <select name="category" className="inline" defaultValue={g.suggestion ?? ""} aria-label="What these lines were for">
                    <option value="">— what were they for? —</option>
                    {C.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
                  </select>
                  <SubmitButton className="btn ink sm" pendingText="Sorting…">Sort {g.n === 1 ? "this line" : `these ${g.n} lines`}</SubmitButton>
                </div>
                <div className="row small" style={{ gridColumn: "1 / -1", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                  <label className="row" style={{ gap: 6, margin: 0 }}><input type="checkbox" name="split" value="1" /> Each line is two things: of which</label>
                  <input name="split_amount" inputMode="decimal" defaultValue={g.split_amount != null ? String(Number(g.split_amount)) : ""} placeholder="kr" aria-label="Split amount" style={{ width: 80, minHeight: 36, padding: "4px 8px", fontSize: 14 }} />
                  <span>kr was</span>
                  <select name="split_category" className="inline" defaultValue={g.split_amount != null ? "seat" : ""} aria-label="What the split part was for" style={{ minHeight: 36 }}>
                    <option value="">— what? —</option>
                    {C.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
                  </select>
                  <span className="muted">— the rest goes to the category chosen above.</span>
                </div>
              </form>
            ))}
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

        {B.length > 0 && (
          <section className="card stack paysect" style={{ padding: 18 }}>
            <h2>Batches <span className="muted small">(sorted in one go)</span></h2>
            {B.map((b) => (
              <div key={b.batch_id} className="row between" style={{ gap: 8, flexWrap: "wrap" }}>
                <div className="small"><b>{b.n} line{b.n === 1 ? "" : "s"}</b> · {b.what} · {kr(b.total_sek)} <span className="muted">· {b.made_at.slice(0, 10)}</span></div>
                <form action={unsortBatch}><input type="hidden" name="batch_id" value={b.batch_id} /><button className="btn quiet sm">Undo the batch</button></form>
              </div>
            ))}
          </section>
        )}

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
