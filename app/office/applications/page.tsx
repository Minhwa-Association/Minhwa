import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient, currentMember } from "@/lib/supabase/server";
import { canUseOffice, canUsePayments, hasRole } from "@/lib/roles";
import { LoadError, TopNav } from "@/app/components";
import { type OfficeMember } from "@/lib/office";
import { OfficeNav } from "../OfficeNav";
import { approveApplication, declineApplication, linkApplication } from "../actions";

type App = {
  member_id: string; kind: "new" | "existing"; status: "waiting" | "approved" | "declined";
  name: string; email: string | null; phone: string | null; member_type: "full" | "supporting"; memo: string | null;
  created_at: string; decided_at: string | null; has_id: boolean; id_state: string; paid: boolean;
  match_id: string | null; match_name: string | null; match_reason: "email" | "name" | null; match_logged_in: boolean | null; match_period_end: string | null;
};
type Q = { error?: string; ok?: string; decline?: string };

const OK: Record<string, string> = {
  approved: "Approved — they can use the app now. No mail was sent (no address, or the mail could not go out), so tell them yourself.",
  approved_mailed: "Approved — they can use the app now, and a welcome mail is on its way.",
  declined: "Declined. Their identity number has been removed.",
  linked: "Linked — that member now logs in with this phone number. No mail was sent, so tell them yourself.",
  linked_mailed: "Linked — that member now logs in with this phone number, and a mail is on its way.",
};
const day = (iso: string) => iso.slice(0, 10);

/** Office → Applications: people who joined in the app and wait for a yes; and members who say "I am already a member". (v23) */
export default async function ApplicationsPage({ searchParams }: { searchParams: Promise<Q> }) {
  const me = await currentMember();
  if (!me) redirect("/login");
  if (!canUseOffice(me)) redirect("/");
  const admin = hasRole(me, "admin");
  const q = await searchParams;
  const supabase = await createClient();
  const [{ data, error }, { data: reg }] = await Promise.all([supabase.rpc("office_applications"), supabase.rpc("office_members")]);
  const apps = (data ?? []) as App[];
  const waiting = apps.filter((a) => a.status === "waiting");
  const decided = apps.filter((a) => a.status !== "waiting");
  // only a member who has never logged in can take over an applicant's phone number
  const linkable = ((reg ?? []) as OfficeMember[]).filter((m) => !m.logged_in && m.active).map((m) => ({ id: m.id, label: `${m.full_name ?? m.name}${m.email ?? m.web_email ? ` · ${m.email ?? m.web_email}` : ""}` }));

  return (
    <main className="page wide">
      <div className="topbar">
        <div><h1>Office · Applications</h1><div className="muted small">People who joined in the app. Until you say yes they cannot book a seat or see the roster.</div></div>
        <TopNav current="office" me={me} />
      </div>
      <div className="stack" style={{ gap: 16 }}>
        <OfficeNav current="applications" admin={admin} periods={admin || canUsePayments(me)} />
        {q.error && <div className="notice err" role="alert">{q.error}</div>}
        {q.ok && OK[q.ok] && <div className="notice ok">{OK[q.ok]}</div>}
        {error ? <LoadError what="the applications" retry="/office/applications" /> : (
          <>
            <div className="stack">
              <h2>Waiting ({waiting.length})</h2>
              {waiting.length === 0 && <div className="card muted">Nobody is waiting.</div>}
              {waiting.map((a) => (
                <div key={a.member_id} className="card stack" style={{ padding: 16, gap: 10 }}>
                  <div className="row between" style={{ flexWrap: "wrap" }}>
                    <div className="bold" style={{ fontSize: 16 }}>{a.name}</div>
                    <div className="muted small">{a.kind === "new" ? (a.member_type === "supporting" ? "Supporting" : "Full") + " · " : ""}{day(a.created_at)}</div>
                  </div>
                  <div className="muted small">{a.phone ?? "no phone"}{a.email ? ` · ${a.email}` : ""}</div>
                  <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
                    {a.kind === "existing" && <span className="tag o" style={{ background: "var(--ink)", color: "var(--white)", borderColor: "var(--ink)" }}>Says: already a member</span>}
                    {a.kind === "new" && <span className={`tag o ${a.paid ? "good" : "warn"}`}>{a.paid ? "Fee found" : "Fee not confirmed yet"}</span>}
                    {a.kind === "new" && <span className={`tag o ${a.id_state === "ok" ? "" : "warn"}`}>{a.id_state === "ok" ? "ID number given" : a.id_state === "duplicate" ? "ID number: same as another member" : a.id_state === "none" ? "No ID number" : "ID number needs a check"}</span>}
                  </div>
                  {a.memo && <div style={{ background: "var(--bg)", borderRadius: 10, padding: "8px 12px", fontSize: 13 }}><span className="muted small bold" style={{ display: "block" }}>Message from {a.name}</span>{a.memo}</div>}
                  {a.match_id && (
                    <div className="notice">
                      Possible match: <Link href={`/office/members/${a.match_id}`} style={{ textDecoration: "underline" }}>{a.match_name}</Link> in the register has the same {a.match_reason === "email" ? "e-mail address" : "name"}
                      {a.match_period_end ? `, membership until ${a.match_period_end}` : ""}{a.match_logged_in ? " — and already logs in with another number." : " and has never logged in."}
                    </div>
                  )}
                  {a.kind === "existing" || (a.match_id && !a.match_logged_in) ? (
                    <form action={linkApplication} className="row" style={{ flexWrap: "wrap", gap: 8 }}>
                      <input type="hidden" name="member_id" value={a.member_id} />
                      <select name="target_id" defaultValue={a.match_id && !a.match_logged_in ? a.match_id : ""} aria-label="Member in the register" style={{ flex: "1 1 220px" }} required>
                        <option value="">Choose the member in the register…</option>
                        {linkable.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                      </select>
                      <button className="btn ink sm">Link to this member</button>
                    </form>
                  ) : null}
                  {q.decline === a.member_id ? (
                    <form action={declineApplication} className="row" style={{ flexWrap: "wrap", gap: 8 }}>
                      <input type="hidden" name="member_id" value={a.member_id} />
                      <input type="hidden" name="confirm" value="yes" />
                      <span className="small">Decline {a.name}? They stay locked out and their identity number is removed.</span>
                      <button className="btn red sm">Yes, decline</button>
                      <Link href="/office/applications" className="btn line sm">No</Link>
                    </form>
                  ) : (
                    <div className="row" style={{ gap: 8 }}>
                      <form action={approveApplication} style={{ flex: 2 }}>
                        <input type="hidden" name="member_id" value={a.member_id} />
                        <button className="btn ink sm" style={{ width: "100%" }}>{a.kind === "existing" ? "Approve as a new member" : "Approve"}</button>
                      </form>
                      <form action={declineApplication} style={{ flex: 1 }}>
                        <input type="hidden" name="member_id" value={a.member_id} />
                        <button className="btn line sm" style={{ width: "100%" }}>Decline</button>
                      </form>
                    </div>
                  )}
                </div>
              ))}
            </div>
            {decided.length > 0 && (
              <div className="card stack" style={{ padding: 18 }}>
                <h2>Decided</h2>
                <div>
                  {decided.map((a) => (
                    <div key={a.member_id} className="orow">
                      <div><div style={{ fontWeight: 600 }}>{a.status === "approved" ? <Link href={`/office/members/${a.member_id}`}>{a.name}</Link> : a.name}</div><div className="muted small">{a.phone ?? ""}{a.email ? ` · ${a.email}` : ""}</div></div>
                      <div className="muted small mid">{a.decided_at ? day(a.decided_at) : ""}</div>
                      <div className="tags">
                        <span className={`tag o ${a.status === "approved" ? "good" : "bad"}`}>{a.status === "approved" ? "Approved" : "Declined"}</span>
                        {a.status === "approved" && <span className={`tag o ${a.paid ? "good" : "warn"}`}>{a.paid ? "Fee found" : "Fee not confirmed yet"}</span>}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </main>
  );
}
