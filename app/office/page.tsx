import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient, currentMember } from "@/lib/supabase/server";
import { canUseOffice, canUsePayments, hasRole } from "@/lib/roles";
import { LoadError, TopNav } from "@/app/components";
import { idNeedsCheck, isMember, type OfficeMember } from "@/lib/office";
import { OfficeNav } from "./OfficeNav";

/** Office → Overview: the register in numbers, and the desks still to come. (v20) */
export default async function OfficePage() {
  const me = await currentMember();
  if (!me) redirect("/login");
  if (!canUseOffice(me)) redirect("/");
  const admin = hasRole(me, "admin");
  const supabase = await createClient();
  const [{ data, error }, { data: apps }] = await Promise.all([supabase.rpc("office_members"), supabase.rpc("office_applications")]);
  const waitingApps = ((apps ?? []) as { status: string }[]).filter((a) => a.status === "waiting").length;
  const all = ((data ?? []) as OfficeMember[]).filter((m) => m.active && !m.left_on);
  const reg = all.filter(isMember);
  const pending = all.filter((m) => m.in_register && m.register_status === "pending").length;
  const n = (f: (m: OfficeMember) => boolean) => reg.filter(f).length;
  const stats: { label: string; value: number; href: string }[] = [
    { label: "Applications waiting for a yes", value: waitingApps, href: "/office/applications" },
    { label: "Full members", value: n((m) => m.member_type === "full"), href: "/office/members" },
    { label: "Supporting", value: n((m) => m.member_type === "supporting"), href: "/office/members?f=supporting" },
    { label: "Ending in 30 days", value: n((m) => m.period_state === "ending"), href: "/office/members?f=ending" },
    { label: "Expired", value: n((m) => m.period_state === "expired"), href: "/office/members?f=expired" },
    { label: "No period yet", value: n((m) => m.period_state === "none"), href: "/office/members?f=none" },
    { label: "Pending applications", value: pending, href: "/office/members?f=pending" },
    { label: "ID needs check", value: n((m) => idNeedsCheck(m.id_state)), href: "/office/members?f=check" },
    { label: "No phone (can't log in)", value: n((m) => !m.phone), href: "/office/members?f=nophone" },
    { label: "In the app, not in the register", value: all.filter((m) => !m.in_register).length, href: "/office/members?f=outside" },
  ];

  return (
    <main className="page wide">
      <div className="topbar">
        <div><h1>Office</h1><div className="muted small">The association&apos;s paperwork in one place. First desk: the member register.</div></div>
        <TopNav current="office" me={me} />
      </div>
      <div className="stack" style={{ gap: 16 }}>
        <OfficeNav current="overview" admin={admin} periods={admin || canUsePayments(me)} />
        {error ? <LoadError what="the register" retry="/office" /> : (
          <div className="card stack" style={{ padding: 18 }}>
            <h2>Members</h2>
            {reg.length + pending === 0 && <div className="notice">The register is empty. {admin ? <>Start with <Link href="/office/import" style={{ textDecoration: "underline" }}>Import</Link> — paste the Members List from minhwa.org.</> : "An admin brings the list over from minhwa.org first."}</div>}
            <div className="ostats">
              {stats.map((x) => (
                <Link key={x.label} href={x.href} className="card"><div className="n">{x.value}</div><div className="muted small">{x.label}</div></Link>
              ))}
            </div>
          </div>
        )}
        <div className="card stack" style={{ padding: 18 }}>
          <h2>Coming next</h2>
          <div className="muted small">Contacts (people outside the association) · Records (meetings, decisions, contracts) · Year plan (what comes back every year) · Accounts (which services the association uses and who can get in).</div>
        </div>
      </div>
    </main>
  );
}
