import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient, currentMember } from "@/lib/supabase/server";
import { canUseOffice, canUsePayments, hasRole, roleLabels } from "@/lib/roles";
import { LoadError, TopNav } from "@/app/components";
import { FILTERS, ID_LABEL, PERIOD_CLASS, PERIOD_LABEL, idNeedsCheck, matchesFilter, type FilterKey, type OfficeMember } from "@/lib/office";
import { OfficeNav } from "../OfficeNav";

type Q = { f?: string; q?: string };

/** Office → Members: the register. The identity number is never on this list — only how it stands. (v20) */
export default async function MembersPage({ searchParams }: { searchParams: Promise<Q> }) {
  const me = await currentMember();
  if (!me) redirect("/login");
  if (!canUseOffice(me)) redirect("/");
  const admin = hasRole(me, "admin");
  const q = await searchParams;
  const f = (FILTERS.some((x) => x.key === q.f) ? q.f : "all") as FilterKey;
  const needle = (q.q ?? "").trim().toLowerCase();
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("office_members");
  const all = (data ?? []) as OfficeMember[];
  const count = (k: FilterKey) => all.filter((m) => (k === "outside" || k === "all" ? true : m.in_register) && matchesFilter(m, k)).length;
  const shown = all
    .filter((m) => (f === "outside" || f === "all" ? true : m.in_register) && matchesFilter(m, f))
    .filter((m) => !needle || [m.name, m.full_name, m.email, m.web_email, m.phone].some((v) => (v ?? "").toLowerCase().includes(needle)));
  const href = (k: FilterKey) => `/office/members?f=${k}${needle ? `&q=${encodeURIComponent(needle)}` : ""}`;

  return (
    <main className="page wide">
      <div className="topbar">
        <div><h1>Office · Members</h1><div className="muted small">Everyone the app knows. Tap a name for the details. The identity number is not shown here — only whether it needs a check.</div></div>
        <TopNav current="office" me={me} />
      </div>
      <div className="stack" style={{ gap: 16 }}>
        <OfficeNav current="members" admin={admin} periods={admin || canUsePayments(me)} />
        {error ? <LoadError what="the register" retry="/office/members" /> : (
          <div className="card stack" style={{ padding: 18 }}>
            <form className="row" style={{ gap: 8 }} action="/office/members">
              <input type="hidden" name="f" value={f} />
              <input name="q" defaultValue={q.q ?? ""} placeholder="Search name, e-mail or phone" aria-label="Search" />
              <button className="btn line sm">Search</button>
            </form>
            <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
              {FILTERS.map((x) => <Link key={x.key} href={href(x.key)} className={`pill ${f === x.key ? "active" : ""}`}>{x.label} <span className="muted" style={{ marginLeft: 4 }}>{count(x.key)}</span></Link>)}
            </div>
            {shown.length === 0 && <div className="muted">Nobody here.</div>}
            <div>
              {shown.map((m) => (
                <Link key={m.id} href={`/office/members/${m.id}`} className="orow">
                  <div>
                    <div style={{ fontWeight: 600 }}>{m.full_name ?? m.name}{m.full_name && m.full_name.toLowerCase() !== m.name.toLowerCase() ? <span className="muted small" style={{ fontWeight: 400 }}> · in the app: {m.name}</span> : null}{!m.active ? <span className="muted small"> · inactive</span> : null}{m.left_on ? <span className="muted small"> · left {m.left_on}</span> : null}</div>
                    <div className="muted small">{m.phone ?? "no phone"}{m.logged_in ? "" : " · not logged in yet"}{m.roles?.length ? ` · ${roleLabels(m.roles)}` : ""}{m.board ? " · Board" : ""}</div>
                  </div>
                  <div className="muted small mid">{m.email ?? m.web_email ?? ""}{m.period_end ? <><br />until {m.period_end}</> : null}</div>
                  <div className="tags">
                    {!m.in_register && <span className="tag o">Not in register</span>}
                    {m.member_type === "supporting" && <span className="tag o">Supporting</span>}
                    {m.register_status === "pending" && <span className="tag o warn">Pending</span>}
                    {m.in_register && m.register_status !== "pending" && <span className={`tag o ${PERIOD_CLASS[m.period_state]}`}>{PERIOD_LABEL[m.period_state]}</span>}
                    {idNeedsCheck(m.id_state) && <span className="tag o warn">{ID_LABEL[m.id_state]}</span>}
                  </div>
                </Link>
              ))}
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
