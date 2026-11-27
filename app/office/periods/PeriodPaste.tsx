"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { PeriodPreviewRow } from "@/lib/office";
import { applyPeriodPaste, previewPeriodPaste } from "../actions";

type Row = PeriodPreviewRow & { pick: string; on: boolean };

function addMonths(iso: string, months: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)).getUTCDate();
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

/** Why a row cannot be added as it stands — or null when it can. */
function problem(r: Row): string | null {
  if (!r.date) return "No date";
  if (!r.pick) return r.matches > 1 ? `${r.matches} members with this name — pick one` : "Nobody with this name — pick the member";
  if (r.latest_start === r.date && r.pick === r.member_id) return "Already there";
  return null;
}

/**
 * Office → Periods: paste rows from a sheet → see who each name is → tick → "Add" → "Yes, add". (v20.1)
 * Nothing is written until the second press.
 */
export function PeriodPaste({ members, months }: { members: { id: string; name: string }[]; months: number }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [sure, setSure] = useState(false);
  const [pending, start] = useTransition();

  function read() {
    setDone(null); setSure(false);
    start(async () => {
      const r = await previewPeriodPaste(text);
      if (r.error) { setError(r.error); setRows(null); return; }
      setError(null);
      setRows(r.rows.map((x) => {
        const row: Row = { ...x, pick: x.member_id ?? "", on: false };
        // a row the sheet itself marks as unsure starts unticked — the person ticks it when they are sure
        row.on = problem(row) === null && !(x.status && /확인 필요|check|\?/i.test(x.status));
        return row;
      }));
    });
  }
  function change(i: number, patch: Partial<Row>) {
    setSure(false);
    setRows((old) => old && old.map((r, k) => {
      if (k !== i) return r;
      const next = { ...r, ...patch };
      if (problem(next) !== null) next.on = false;
      else if (patch.pick !== undefined) next.on = true;
      return next;
    }));
  }
  const ticked = (rows ?? []).filter((r) => r.on && problem(r) === null);
  function add() {
    if (!sure) { setSure(true); return; }
    start(async () => {
      const r = await applyPeriodPaste(ticked.map((x) => ({ member_id: x.pick, starts_on: x.date as string, fee_sek: x.fee, note: x.note })));
      if (r.error) { setError(r.error); setSure(false); return; }
      setError(null); setSure(false); setRows(null); setText("");
      setDone(`Added ${r.added} period${r.added === 1 ? "" : "s"}${r.skipped ? ` · ${r.skipped} already there` : ""}.`);
      router.refresh();
    });
  }

  return (
    <div className="stack" style={{ gap: 10 }}>
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} placeholder="Paste the rows here" autoComplete="off" spellCheck={false} aria-label="Rows from the sheet" />
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <button type="button" className="btn sm" onClick={read} disabled={pending || !text.trim()}>{pending && !rows ? "Reading…" : "Read the list"}</button>
        {rows && <button type="button" className="btn quiet sm" onClick={() => { setRows(null); setSure(false); }}>Close the list</button>}
      </div>
      {error && <div className="notice err" role="alert">{error}</div>}
      {done && <div className="notice ok">{done}</div>}
      {rows && (
        <div className="stack" style={{ gap: 8 }}>
          <div className="muted small">{rows.length} rows read · {ticked.length} ticked to add. A period runs {months} months from the date. Rows on yellow are left out until they are put right.</div>
          <div>
            {rows.map((r, i) => {
              const why = problem(r);
              return (
                <div key={r.line} className={`irow ${why ? "todo" : ""}`} style={{ gridTemplateColumns: "34px minmax(0, 1.3fr) minmax(0, 1fr) minmax(0, 1.5fr)" }}>
                  <input type="checkbox" checked={r.on} disabled={!!why} onChange={(e) => change(i, { on: e.target.checked })} aria-label={`Add ${r.name}`} />
                  <div>
                    <div style={{ fontWeight: 600 }}>{r.name}</div>
                    {r.status && <div className="muted small">{r.status}</div>}
                  </div>
                  <div className="small">
                    <div>{r.date ? <>{r.date} → {addMonths(r.date, months)}</> : <span className="muted">no date</span>}</div>
                    {r.latest_end && <div className="muted">now: until {r.latest_end}</div>}
                  </div>
                  <div className="small">
                    {r.member_id
                      ? <div>→ <b>{r.member_name}</b></div>
                      : <select value={r.pick} onChange={(e) => change(i, { pick: e.target.value })} aria-label="Member"><option value="">— pick the member —</option>{members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select>}
                    {why && <div className="err-text">{why}</div>}
                    {r.note && <div className="muted">{r.note}</div>}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <button type="button" className="btn sm" onClick={add} disabled={pending || ticked.length === 0}>{pending ? "Adding…" : sure ? `Yes, add ${ticked.length} periods` : `Add ${ticked.length} periods…`}</button>
            {sure && <><span className="small">Add a period for {ticked.length} members, each from its date?</span><button type="button" className="btn quiet sm" onClick={() => setSure(false)}>Not yet</button></>}
          </div>
        </div>
      )}
    </div>
  );
}
