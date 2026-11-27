import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient, currentMember } from "@/lib/supabase/server";
import { canUseOffice, canUsePayments, hasRole } from "@/lib/roles";
import { LoadError, Notice, TopNav } from "@/app/components";
import { SubmitButton } from "@/app/SubmitButton";
import type { OfficeMember, PeriodSuggestion } from "@/lib/office";
import { OfficeNav } from "../OfficeNav";
import { confirmPeriod, saveFees } from "../actions";
import { PeriodPaste } from "./PeriodPaste";

type Q = { error?: string; ok?: string };
type Fees = { fee_full_sek: number; fee_supporting_sek: number; membership_months: number };

function okText(q: Q): string | undefined {
  switch (q.ok) {
    case "period": return "Period confirmed.";
    case "period_removed": return "Period removed.";
    case "fees": return "Saved.";
    default: return undefined;
  }
}

/**
 * Office → Periods (Admin · Treasurer): for members without a running period, the last membership fee found on
 * the bank statement is suggested. A person confirms each one — the period then runs from that day. (v20)
 */
export default async function PeriodsPage({ searchParams }: { searchParams: Promise<Q> }) {
  const me = await currentMember();
  if (!me) redirect("/login");
  const admin = hasRole(me, "admin");
  if (!(admin || canUsePayments(me))) redirect(canUseOffice(me) ? "/office" : "/");
  const q = await searchParams;
  const supabase = await createClient();
  const [{ data: sugg, error }, { data: members }, { data: settings }, { count: bankLines }] = await Promise.all([
    supabase.rpc("membership_suggest_from_bank"),
    supabase.rpc("office_members"),
    supabase.from("settings").select("fee_full_sek, fee_supporting_sek, membership_months").eq("id", 1).single(),
    supabase.from("bank_transactions").select("id", { count: "exact", head: true }).gt("amount_sek", 0),
  ]);
  const S = (sugg ?? []) as PeriodSuggestion[];
  const fees = (settings ?? { fee_full_sek: 300, fee_supporting_sek: 120, membership_months: 12 }) as Fees;
  const withSugg = new Set(S.map((x) => x.member_id));
  const noFee = ((members ?? []) as OfficeMember[]).filter((m) => m.in_register && m.register_status !== "pending" && m.active && !m.left_on && m.period_state !== "active" && m.period_state !== "ending" && !withSugg.has(m.id));
  const today = new Date().toISOString().slice(0, 10);

  return (
    <main className="page wide">
      <div className="topbar">
        <div><h1>Office · Periods</h1><div className="muted small">A membership runs {fees.membership_months} months from the day the fee was paid. For fees paid by Swish before the app took them, the day is read from the bank statement.</div></div>
        <TopNav current="office" me={me} />
      </div>
      <div className="stack" style={{ gap: 16 }}>
        <OfficeNav current="periods" admin={admin} periods />
        <Notice error={q.error} ok={q.ok} text={okText(q)} />
        {(bankLines ?? 0) === 0 && <div className="notice">No bank lines in the app yet. Paste the Nordea statement under <Link href="/payments" style={{ textDecoration: "underline" }}>Payments</Link> first (from November 2025 until today) — then the fees show up here.</div>}

        <div className="card stack" style={{ padding: 18 }}>
          <h2>Paste a list of fee dates</h2>
          <div className="muted small">When the dates were worked out in a sheet: copy its rows (member in the first column, the day the fee was paid in the second — a heading row is fine) and paste them here. You see who each name is before anything is added.</div>
          <PeriodPaste members={((members ?? []) as OfficeMember[]).map((m) => ({ id: m.id, name: m.full_name && m.full_name.toLowerCase() !== m.name.toLowerCase() ? `${m.full_name} (${m.name})` : m.name }))} months={fees.membership_months} />
        </div>

        {error ? <LoadError what="the suggestions" retry="/office/periods" /> : (
          <div className="card stack" style={{ padding: 18 }}>
            <h2>Found on the bank statement <span className="muted small">({S.length})</span></h2>
            <div className="muted small">The latest line that looks like this member&apos;s fee. &ldquo;Note&rdquo; = the bank note or category says membership. &ldquo;Amount only&rdquo; = just the amount and the name fit — look twice.</div>
            {S.length === 0 && <div className="muted">Nothing to confirm.</div>}
            {S.map((x) => (
              <form key={x.member_id} action={confirmPeriod} className={`taskrow ${x.strength === "amount" ? "sugg" : ""}`}>
                <input type="hidden" name="member_id" value={x.member_id} /><input type="hidden" name="tx_id" value={x.tx_id} /><input type="hidden" name="member_type" value={x.member_type} />
                <div className="grow">
                  <div><Link href={`/office/members/${x.member_id}`} style={{ fontWeight: 600 }}>{x.member_name}</Link> <span className="muted small">· {x.member_type}</span></div>
                  <div className="muted small">{x.booked_on} · {Number(x.amount_sek)} kr · {x.counterparty ?? ""}{x.own_notes ? ` · “${x.own_notes}”` : ""} · {x.strength === "note" ? "Note" : "Amount only"}</div>
                </div>
                <SubmitButton className="btn sm" pendingText="…">Confirm from {x.booked_on}</SubmitButton>
              </form>
            ))}
          </div>
        )}

        <div className="card stack" style={{ padding: 18 }}>
          <h2>No fee found <span className="muted small">({noFee.length})</span></h2>
          <div className="muted small">In the register, no running period, and nothing on the statement. Enter the day the fee was paid — or leave it until the statement is in.</div>
          {noFee.length === 0 && <div className="muted">Nobody.</div>}
          {noFee.map((m) => (
            <form key={m.id} action={confirmPeriod} className="taskrow">
              <input type="hidden" name="member_id" value={m.id} /><input type="hidden" name="member_type" value={m.member_type} />
              <div className="grow">
                <div><Link href={`/office/members/${m.id}`} style={{ fontWeight: 600 }}>{m.full_name ?? m.name}</Link> <span className="muted small">· {m.member_type}{m.period_end ? ` · last period ended ${m.period_end}` : ""}</span></div>
                <div className="muted small">{m.joined_on ? `Approved on the website ${m.joined_on}` : "No date from the website"}{m.web_status && m.web_status.toLowerCase() !== "active" ? ` · website status: ${m.web_status}` : ""}</div>
              </div>
              <input type="date" name="starts_on" className="sm" required max={today} aria-label="Fee paid on" style={{ width: "auto" }} />
              <input name="fee_sek" className="sm" inputMode="numeric" placeholder={String(m.member_type === "supporting" ? fees.fee_supporting_sek : fees.fee_full_sek)} aria-label="Amount" style={{ width: 80 }} />
              <button className="btn line sm">Add</button>
            </form>
          ))}
        </div>

        {admin && (
          <div className="card stack" style={{ padding: 18 }}>
            <h2>Fee and length</h2>
            <form action={saveFees} className="cform">
              <label>Full member (kr / year)<input name="fee_full_sek" defaultValue={fees.fee_full_sek} inputMode="numeric" required /></label>
              <label>Supporting member (kr / year)<input name="fee_supporting_sek" defaultValue={fees.fee_supporting_sek} inputMode="numeric" required /></label>
              <label>Months in a period<input name="membership_months" defaultValue={fees.membership_months} inputMode="numeric" required /></label>
              <SubmitButton className="btn line sm" pendingText="Saving…">Save</SubmitButton>
            </form>
          </div>
        )}
      </div>
    </main>
  );
}
