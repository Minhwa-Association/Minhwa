import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient, currentMember } from "@/lib/supabase/server";
import { canSeeMemberIds, canUseOffice, canUsePayments, hasRole, roleLabels } from "@/lib/roles";
import { Notice, TopNav } from "@/app/components";
import { SubmitButton } from "@/app/SubmitButton";
import { ID_LABEL, PERIOD_CLASS, PERIOD_LABEL, idNeedsCheck, type OfficeMember } from "@/lib/office";
import { OfficeNav } from "../../OfficeNav";
import { confirmPeriod, removePeriod, saveMember, setMemberId } from "../../actions";
import { IdReveal } from "./IdReveal";

type Q = { error?: string; ok?: string };
type Period = { id: string; member_type: string; starts_on: string; ends_on: string; fee_sek: number | null; source: string; note: string | null; payment_id: string | null };
type View = { viewed_at: string; viewer: { name: string } | null };

function okText(q: Q): string | undefined {
  switch (q.ok) {
    case "saved": return "Saved.";
    case "id_saved": return "Identity number saved.";
    case "period": return "Period added.";
    case "period_removed": return "Period removed.";
    default: return undefined;
  }
}

/** Office → Members → one member. (v20) */
export default async function MemberPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Q> }) {
  const me = await currentMember();
  if (!me) redirect("/login");
  if (!canUseOffice(me)) redirect("/");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const q = await searchParams;
  const admin = hasRole(me, "admin");
  const seeIds = canSeeMemberIds(me);
  const money = admin || canUsePayments(me);
  const supabase = await createClient();
  const [{ data: rows }, { data: periods }, { data: views }] = await Promise.all([
    supabase.rpc("office_members").eq("id", id),
    supabase.from("memberships").select("id, member_type, starts_on, ends_on, fee_sek, source, note, payment_id").eq("member_id", id).order("ends_on", { ascending: false }),
    seeIds
      ? supabase.from("member_id_views").select("viewed_at, viewer:members!member_id_views_viewed_by_fkey(name)").eq("member_id", id).order("viewed_at", { ascending: false }).limit(5)
      : Promise.resolve({ data: [] as unknown[] }),
  ]);
  const m = ((rows ?? []) as OfficeMember[])[0];
  if (!m) notFound();
  const P = (periods ?? []) as Period[];
  const V = (views ?? []) as unknown as View[];
  const back = `/office/members/${m.id}`;
  const today = new Date().toISOString().slice(0, 10);

  return (
    <main className="page wide">
      <div className="topbar">
        <div><h1>{m.full_name ?? m.name}</h1><div className="muted small"><Link href="/office/members">← Members</Link> · {roleLabels(m.roles)}{m.logged_in ? "" : " · not logged in yet"}</div></div>
        <TopNav current="office" me={me} />
      </div>
      <div className="stack" style={{ gap: 16 }}>
        <OfficeNav current="members" admin={admin} periods={money} />
        <Notice error={q.error} ok={q.ok} text={okText(q)} />
        <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
          {!m.in_register && <span className="tag o">Not in register</span>}
          {m.register_status === "pending" && <span className="tag o warn">Pending — applied, not a member yet</span>}
          <span className="tag o">{m.member_type === "supporting" ? "Supporting" : "Full"}{m.register_status === "pending" ? " (applied for)" : " member"}</span>
          <span className={`tag o ${PERIOD_CLASS[m.period_state]}`}>{PERIOD_LABEL[m.period_state]}{m.period_end ? ` · until ${m.period_end}` : ""}</span>
          {idNeedsCheck(m.id_state) && <span className="tag o warn">{ID_LABEL[m.id_state]}</span>}
          {m.web_status && <span className="tag o">Website: {m.web_status}</span>}
        </div>

        <div className="card stack" style={{ padding: 18 }}>
          <h2>Details</h2>
          {!admin && <div className="muted small">Name, phone and e-mail can be changed by an Admin only.</div>}
          <form action={saveMember} className="cform">
            <input type="hidden" name="member_id" value={m.id} />
            <label>Name in the app (on the roster)<input name="name" defaultValue={m.name} maxLength={120} required readOnly={!admin} /></label>
            <label>Phone (the login)<input name="phone" defaultValue={m.phone ?? ""} placeholder="070…" inputMode="tel" readOnly={!admin} /></label>
            <label>E-mail<input name="email" type="email" defaultValue={m.email ?? ""} readOnly={!admin} /></label>
            <label>Type<select name="member_type" defaultValue={m.member_type}><option value="full">Full member</option><option value="supporting">Supporting member</option></select></label>
            <label>Status<select name="status" defaultValue={m.register_status}><option value="member">Member</option><option value="pending">Pending — applied, not a member yet</option></select></label>
            <label>Language<select name="language" defaultValue={m.language ?? ""}><option value="">—</option><option value="sv">Svenska</option><option value="en">English</option><option value="ko">한국어</option></select></label>
            <label>Joined<input type="date" name="joined_on" defaultValue={m.joined_on ?? ""} /></label>
            <label>Left<input type="date" name="left_on" defaultValue={m.left_on ?? ""} /></label>
            <label className="check" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}><input type="checkbox" name="board" value="1" defaultChecked={m.board} /> Board member</label>
            <label className="wide">Note<textarea name="note" defaultValue={m.note ?? ""} maxLength={1000} rows={2} /></label>
            <div className="wide muted small">
              {m.applied_on ? `Applied on the website ${m.applied_on}. ` : ""}{m.web_email && m.web_email !== m.email ? `Website account: ${m.web_email}.` : ""}
            </div>
            <SubmitButton className="btn sm" pendingText="Saving…">Save</SubmitButton>
          </form>
        </div>

        <div className="card stack" style={{ padding: 18 }}>
          <h2>Membership periods</h2>
          {P.length === 0 && <div className="muted">No period yet.</div>}
          {P.map((p) => (
            <div key={p.id} className="row between" style={{ gap: 8, flexWrap: "wrap" }}>
              <div>
                <b>{p.starts_on} → {p.ends_on}</b>{p.ends_on < today ? <span className="muted small"> · over</span> : null}
                <div className="muted small">{p.member_type}{p.fee_sek != null ? ` · ${p.fee_sek} kr` : ""} · {p.source === "bank" ? "from the bank statement" : p.source === "app" ? "paid in the app" : "entered by hand"}{p.note ? ` · ${p.note}` : ""}</div>
              </div>
              {money && !p.payment_id && (
                <form action={removePeriod}><input type="hidden" name="membership_id" value={p.id} /><input type="hidden" name="back" value={back} /><button className="btn quiet sm">Remove</button></form>
              )}
            </div>
          ))}
          {money && (
            <form action={confirmPeriod} className="cform">
              <input type="hidden" name="member_id" value={m.id} /><input type="hidden" name="back" value={back} /><input type="hidden" name="member_type" value={m.member_type} />
              <label>Fee paid on<input type="date" name="starts_on" required max={today} /></label>
              <label>Amount (kr)<input name="fee_sek" inputMode="numeric" placeholder={m.member_type === "supporting" ? "120" : "300"} /></label>
              <label className="wide">Note<input name="note" maxLength={200} placeholder="e.g. paid in cash at the studio" /></label>
              <SubmitButton className="btn line sm" pendingText="Adding…">Add a period by hand</SubmitButton>
            </form>
          )}
          {money && <div className="muted small">Periods found on the bank statement are confirmed under <Link href="/office/periods" style={{ textDecoration: "underline" }}>Periods</Link>.</div>}
        </div>

        {seeIds && (
          <div className="card stack" style={{ padding: 18 }}>
            <h2>Identity number</h2>
            <div className="muted small">Admin and Treasurer only. Every look is written down.</div>
            {m.id_state === "none" || m.id_state === "missing" ? <div className="muted">Nothing on file.</div> : <IdReveal memberId={m.id} />}
            {idNeedsCheck(m.id_state) && <div className="notice">{m.id_state === "century" ? "Only 10 digits on file — the century is missing. Enter all 12 (YYYYMMDDNNNN)." : m.id_state === "checksum" ? "The digits on file do not add up — ask the member and enter the number again." : m.id_state === "duplicate" ? "Another member has the same number — one of the two is wrong." : "No number on file — enter it when the member has given it."}</div>}
            <form action={setMemberId} className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              <input type="hidden" name="member_id" value={m.id} />
              <input name="personnummer" placeholder="YYYYMMDD-NNNN" autoComplete="off" inputMode="numeric" maxLength={13} style={{ maxWidth: 220 }} aria-label="Identity number" />
              <SubmitButton className="btn line sm" pendingText="Saving…">{m.id_state === "none" || m.id_state === "missing" ? "Save number" : "Replace number"}</SubmitButton>
            </form>
            {V.length > 0 && <div className="muted small">Last looked at: {V.map((v) => `${v.viewer?.name ?? "someone"} ${v.viewed_at.slice(0, 10)}`).join(" · ")}</div>}
          </div>
        )}
      </div>
    </main>
  );
}
