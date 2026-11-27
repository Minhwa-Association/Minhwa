import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient, currentMember } from "@/lib/supabase/server";
import { canUseOffice, hasRole } from "@/lib/roles";
import { LoadError, Notice, TopNav } from "@/app/components";
import { SubmitButton } from "@/app/SubmitButton";
import { FLAG_LABEL, type ImportRow } from "@/lib/office";
import { OfficeNav } from "../OfficeNav";
import { applyImport, clearImport, decideImportRow, pasteImport } from "../actions";

type Q = { error?: string; ok?: string; n?: string; linked?: string; created?: string; failed?: string; confirm?: string };
type Member = { id: string; name: string; phone: string | null };

function okText(q: Q): string | undefined {
  switch (q.ok) {
    case "pasted": return `Read ${q.n ?? "the"} rows. Nothing is in the register yet — check the suggestions below, then press Apply.`;
    case "decided": return "Saved for that row.";
    case "applied": return `Done — ${q.linked ?? 0} linked to members already in the app, ${q.created ?? 0} created.${Number(q.failed) > 0 ? ` ${q.failed} could not be applied — see the reason on the row.` : ""}`;
    case "cleared": return "Waiting rows thrown away.";
    default: return undefined;
  }
}

/** Office → Import (Admin): the Members List from minhwa.org, pasted → suggested → decided → applied. (v20) */
export default async function ImportPage({ searchParams }: { searchParams: Promise<Q> }) {
  const me = await currentMember();
  if (!me) redirect("/login");
  if (!canUseOffice(me)) redirect("/");
  if (!hasRole(me, "admin")) redirect("/office");
  const q = await searchParams;
  const supabase = await createClient();
  const [{ data, error }, { data: members }] = await Promise.all([
    supabase.rpc("office_import_rows"),
    supabase.from("members").select("id, name, phone").order("name"),
  ]);
  const rows = (data ?? []) as ImportRow[];
  const waiting = rows.filter((r) => !r.applied_at);
  const done = rows.filter((r) => r.applied_at);
  const M = (members ?? []) as Member[];
  const nameOf = (id: string | null) => M.find((x) => x.id === id)?.name ?? null;
  const c = (d: ImportRow["decision"]) => waiting.filter((r) => r.decision === d).length;
  const ready = c("link") + c("create") + c("skip");
  const confirming = q.confirm === "1" && ready > 0;

  return (
    <main className="page wide">
      <div className="topbar">
        <div><h1>Office · Import</h1><div className="muted small">Bring the member list over from minhwa.org. A pasted row does nothing until you have decided it and pressed Apply.</div></div>
        <TopNav current="office" me={me} />
      </div>
      <div className="stack" style={{ gap: 16 }}>
        <OfficeNav current="import" admin periods counts={{ waiting: waiting.length }} />
        <Notice error={q.error} ok={q.ok} text={okText(q)} />

        {confirming && (
          <div className="card stack" style={{ padding: 18, borderColor: "var(--ink)" }}>
            <h2>Apply these rows?</h2>
            <div><b>{c("link")}</b> will be linked to a member already in the app · <b>{c("create")}</b> will be created as new members · <b>{c("skip")}</b> will be skipped · <b>{c("pending")}</b> stay waiting.</div>
            <div className="muted small">Identity numbers go to their own table (Admin and Treasurer only) and are wiped from the waiting rows. New members without a phone number cannot log in until a number is added.</div>
            <div className="row" style={{ gap: 8 }}>
              <form action={applyImport}><input type="hidden" name="confirm" value="yes" /><SubmitButton className="btn sm" pendingText="Applying…">Yes, apply {c("link") + c("create")} rows</SubmitButton></form>
              <Link href="/office/import" className="btn line sm">Not yet</Link>
            </div>
          </div>
        )}

        <div className="card stack" style={{ padding: 18 }}>
          <h2>1 · Paste</h2>
          <div className="muted small">On minhwa.org open Admin Tools → Members List. Select the whole table (from the first name down to the last row), copy, and paste here. Do the Full Members tab first, apply it, then the Supporting tab. Pasting again replaces rows still waiting.</div>
          <form action={pasteImport} className="stack" style={{ gap: 8 }}>
            <textarea name="text" rows={5} required placeholder="Paste the copied table here" autoComplete="off" spellCheck={false} />
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              <select name="member_type" className="inline" aria-label="Member type"><option value="full">These are Full members</option><option value="supporting">These are Supporting members</option></select>
              <SubmitButton className="btn sm" pendingText="Reading…">Read the list</SubmitButton>
            </div>
          </form>
        </div>

        {error ? <LoadError what="the waiting rows" retry="/office/import" /> : waiting.length > 0 && (
          <div className="card stack" style={{ padding: 18 }}>
            <div className="row between" style={{ flexWrap: "wrap", gap: 8 }}>
              <h2>2 · Check <span className="muted small">({waiting.length} rows · {c("pending")} need a choice)</span></h2>
              <div className="row" style={{ gap: 8 }}>
                <form action={clearImport}><button className="btn quiet sm">Throw away</button></form>
                <form action={applyImport}><button className="btn sm" disabled={ready === 0}>3 · Apply…</button></form>
              </div>
            </div>
            <div className="muted small">Link = this person is already in the app (same phone or e-mail was found). Create = a new member. Skip = leave out. Rows on yellow need your choice: the match is by name only, or the same identity number stands on more than one row.</div>
            <div>
              {waiting.map((r) => (
                <form key={r.id} action={decideImportRow} className={`irow ${r.decision === "pending" ? "todo" : ""}`}>
                  <input type="hidden" name="row_id" value={r.id} />
                  <div className="muted small">{r.line}</div>
                  <div>
                    <input name="name" defaultValue={r.name} maxLength={120} aria-label="Name" />
                    <div className="muted small">{r.member_type}{r.web_status ? ` · ${r.web_status}` : ""}{r.approved_on ? ` · approved ${r.approved_on}` : r.applied_on ? ` · applied ${r.applied_on}` : ""}</div>
                  </div>
                  <div className="small">
                    <div>{r.email ?? <span className="muted">no e-mail</span>}</div>
                    <div className="muted">{r.phone ?? "no phone"} · {r.has_id ? "ID given" : "no ID"}</div>
                    <div className="row" style={{ flexWrap: "wrap", gap: 4, marginTop: 4 }}>{r.flags.map((f) => <span key={f} className={`tag o ${f === "no_phone" ? "" : "warn"}`}>{FLAG_LABEL[f] ?? f}</span>)}</div>
                  </div>
                  <div>
                    <div className="row" style={{ gap: 6 }}>
                      <select name="decision" defaultValue={r.decision} aria-label="What to do">
                        <option value="pending">Decide later</option><option value="link">Link to…</option><option value="create">Create new</option><option value="skip">Skip</option>
                      </select>
                      <select name="member_id" defaultValue={r.member_id ?? r.suggested_member_id ?? ""} aria-label="Member to link to">
                        <option value="">— member —</option>
                        {M.map((x) => <option key={x.id} value={x.id}>{x.name}{x.phone ? ` · …${x.phone.slice(-4)}` : ""}</option>)}
                      </select>
                    </div>
                    <div className="muted small">
                      {r.suggested_member_id ? <>Found by {r.match_reason}: <b>{nameOf(r.suggested_member_id)}</b></> : "Nobody like this in the app yet"}
                      {r.result ? <span className="err-text"> · {r.result}</span> : null}
                    </div>
                  </div>
                  <button className="btn line sm">Set</button>
                </form>
              ))}
            </div>
          </div>
        )}

        {done.length > 0 && (
          <div className="card stack" style={{ padding: 18 }}>
            <h2>Applied in the last day <span className="muted small">({done.length})</span></h2>
            {done.map((r) => (
              <div key={r.id} className="row between small" style={{ gap: 8 }}>
                <span>{r.name}</span>
                <span className="muted">{r.result}{r.member_id && r.result !== "skipped" ? <> · <Link href={`/office/members/${r.member_id}`} style={{ textDecoration: "underline" }}>open</Link></> : null}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </main>
  );
}
