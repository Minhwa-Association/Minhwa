import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient, currentMember } from "@/lib/supabase/server";
import { canUseOffice, canUsePayments, hasRole } from "@/lib/roles";
import { LoadError, Notice, TopNav } from "@/app/components";
import { SubmitButton } from "@/app/SubmitButton";
import { OfficeNav } from "../OfficeNav";
import { clearExpense, saveExpenseSort } from "./actions";

type Q = { y?: string; m?: string; ok?: string; n?: string; error?: string };
type Row = { month: number; code: string; name: string; kind: string; sort: number; amount_sek: number; n: number };
type Line = { tx_id: string; booked_on: string; code: string; name: string; kind: string; amount_sek: number; who: string | null; note: string | null; from_claim: boolean };
type Unsorted = { tx_id: string; booked_on: string; amount_sek: number; who: string | null; note: string | null; suggestion: string | null };
type Category = { code: string; name: string; kind: string };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const COLOURS = ["#b5483b", "#2d3352", "#c9a227", "#5f8a6b", "#7a6aa8", "#3d7f9c", "#a86a3d", "#8c8f9e", "#d18a9a", "#4c5a2e", "#6b4f3a"];
const kr = (v: number) => `${Math.round(Number(v)).toLocaleString("en-US").replace(/,/g, " ")} kr`;
const num = (v: number) => (Number(v) ? Math.round(Number(v)).toLocaleString("en-US").replace(/,/g, " ") : "");
const day = (d: string) => `${d.slice(8, 10)}/${Number(d.slice(5, 7))}`;

function okText(q: Q): string | undefined {
  if (q.ok === "sorted") return `${q.n ?? ""} ${q.n === "1" ? "line" : "lines"} sorted.`.trim();
  if (q.ok === "cleared") return "Category taken off — the line is back in the list to sort.";
  return undefined;
}

/**
 * Office → Expenses (Admin · Manager · Treasurer): what went out, month by month and by category — a chart and
 * the same numbers as a table, read from the outgoing lines of the bank statement. The Treasurer or Admin gives
 * each line its category here; money that is not a cost (a deposit, a loan paid back) is shown apart. (v22.5)
 */
export default async function ExpensesPage({ searchParams }: { searchParams: Promise<Q> }) {
  const me = await currentMember();
  if (!me) redirect("/login");
  const money = canUsePayments(me);
  if (!(canUseOffice(me) || money)) redirect("/");
  const admin = hasRole(me, "admin");
  const q = await searchParams;
  const supabase = await createClient();
  const { data: yearRows } = await supabase.rpc("office_expense_years");
  const years = ((yearRows ?? []) as unknown as number[]).map(Number).filter(Boolean);
  const thisYear = new Date().getFullYear();
  const year = /^\d{4}$/.test(q.y ?? "") ? Number(q.y) : (years[0] ?? thisYear);
  const month = /^\d{1,2}$/.test(q.m ?? "") && Number(q.m) >= 1 && Number(q.m) <= 12 ? Number(q.m) : null;
  const [{ data, error }, { data: lineRows }, { data: unsortedRows }, { data: catRows }] = await Promise.all([
    supabase.rpc("office_expense", { p_year: year }),
    month ? supabase.rpc("office_expense_lines", { p_year: year, p_month: month }) : Promise.resolve({ data: [] as Line[] }),
    supabase.rpc("office_expense_unsorted", { p_year: year }),
    supabase.from("ledger_categories").select("code, name, kind").in("kind", ["expense", "balance"]).eq("active", true).order("sort"),
  ]);
  const rows = (data ?? []) as Row[];
  const cost = rows.filter((r) => r.kind === "expense");
  const other = rows.filter((r) => r.kind !== "expense");
  const U = (unsortedRows ?? []) as Unsorted[];
  const C = (catRows ?? []) as Category[];
  const cats = [...new Map(cost.slice().sort((a, b) => a.sort - b.sort).map((r) => [r.code, r.name])).entries()].map(([code, name], i) => ({ code, name, colour: COLOURS[i % COLOURS.length] }));
  const cell = (m: number, code: string) => Number(cost.find((r) => r.month === m && r.code === code)?.amount_sek ?? 0);
  const monthTotal = (m: number) => cats.reduce((s, c) => s + cell(m, c.code), 0);
  const catTotal = (code: string) => cost.filter((r) => r.code === code).reduce((s, r) => s + Number(r.amount_sek), 0);
  const total = cost.reduce((s, r) => s + Number(r.amount_sek), 0);
  const otherTotal = other.reduce((s, r) => s + Number(r.amount_sek), 0);
  const unsortedTotal = U.reduce((s, r) => s + Number(r.amount_sek), 0);
  const guessed = U.filter((u) => u.suggestion).length;
  const months = Array.from({ length: 12 }, (_, i) => i + 1);
  const lastMonth = year === thisYear ? new Date().getMonth() + 1 : 12;
  const L = (lineRows ?? []) as Line[];

  const W = 720, H = 260, padL = 52, padB = 26, padT = 10, plotW = W - padL - 8, plotH = H - padB - padT;
  const max = Math.max(1, ...months.map(monthTotal));
  const step = [500, 1000, 2000, 2500, 5000, 10000, 20000, 25000, 50000, 100000].find((s) => max / s <= 5) ?? 200000;
  const top = Math.ceil(max / step) * step;
  const bw = plotW / 12;
  const y = (v: number) => padT + plotH - (v / top) * plotH;

  return (
    <main className="page wide">
      <div className="topbar">
        <div><h1>Office · Expenses</h1><div className="muted small">What went out, month by month. Read from the outgoing lines of the bank statement uploaded under Payments.</div></div>
        <TopNav current="office" me={me} />
      </div>
      <div className="stack" style={{ gap: 16 }}>
        <OfficeNav current="expenses" admin={admin} periods={admin || money} />
        <Notice error={q.error} ok={q.ok} text={okText(q)} />
        {error && <LoadError what="the expense numbers" retry="/office/expenses" />}
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          {(years.length ? years : [thisYear]).map((yy) => <Link key={yy} href={`/office/expenses?y=${yy}`} className={`pill ${yy === year ? "active" : ""}`}>{yy}</Link>)}
        </div>

        {U.length > 0 && (
          <div className="card stack" style={{ padding: 18 }}>
            <h2>To sort: {U.length} {U.length === 1 ? "line" : "lines"} · {kr(unsortedTotal)}</h2>
            <div className="muted small">Outgoing lines of {year} without a category — they are missing from the chart and the table below.{money ? ` ${guessed > 0 ? `${guessed} already ${guessed === 1 ? "has" : "have"} a guess filled in (fees, rent, material, a deposit): check and change where needed. ` : ""}Lines left on “— choose —” stay here.` : " The Treasurer or Admin sorts them."}</div>
            <form action={saveExpenseSort} className="stack" style={{ gap: 0 }}>
              <input type="hidden" name="y" value={year} />
              {U.map((u) => (
                <div key={u.tx_id} className="row" style={{ justifyContent: "space-between", gap: 12, borderBottom: "1px solid var(--line)", padding: "8px 0", flexWrap: "wrap" }}>
                  <div style={{ minWidth: 200, flex: 1 }}>
                    <div>{day(u.booked_on)} · {u.who || "—"}</div>
                    {u.note && <div className="muted small">{u.note}</div>}
                  </div>
                  <b style={{ whiteSpace: "nowrap" }}>{kr(u.amount_sek)}</b>
                  {money && (
                    <select name={`cat_${u.tx_id}`} className="inline" defaultValue={u.suggestion ?? ""} aria-label={`Category for ${u.who ?? "the line"} on ${u.booked_on}`} style={{ minHeight: 36 }}>
                      <option value="">— choose —</option>
                      {C.filter((c) => c.kind === "expense").map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
                      <optgroup label="Not a cost">
                        {C.filter((c) => c.kind !== "expense").map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
                      </optgroup>
                    </select>
                  )}
                </div>
              ))}
              {money && <div style={{ paddingTop: 12 }}><SubmitButton className="btn ink sm" pendingText="Saving…">Save the chosen categories</SubmitButton></div>}
            </form>
          </div>
        )}

        <div className="card stack" style={{ padding: 18 }}>
          <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: 8 }}>
            <h2>{year}: {kr(total)}</h2>
            <div className="muted small">Only months with a bank statement in the app are counted.</div>
          </div>
          {total === 0 ? <div className="muted">Nothing sorted for {year} yet.</div> : (
            <>
              <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Expenses per month in ${year}, by category`} style={{ width: "100%", height: "auto" }}>
                {Array.from({ length: top / step + 1 }, (_, i) => i * step).map((v) => (
                  <g key={v}>
                    <line x1={padL} x2={W - 8} y1={y(v)} y2={y(v)} stroke="var(--line)" strokeWidth={v === 0 ? 1.2 : 0.6} />
                    <text x={padL - 6} y={y(v) + 4} textAnchor="end" fontSize="11" fill="var(--muted)">{num(v) || "0"}</text>
                  </g>
                ))}
                {months.map((m) => {
                  let acc = 0;
                  const x = padL + (m - 1) * bw + bw * 0.18;
                  return (
                    <g key={m}>
                      <a href={`/office/expenses?y=${year}&m=${m}#lines`}>
                        <rect x={padL + (m - 1) * bw} y={padT} width={bw} height={plotH} fill="transparent"><title>{`${MONTHS[m - 1]}: ${kr(monthTotal(m))}`}</title></rect>
                        {cats.map((c) => {
                          const v = cell(m, c.code);
                          if (!v) return null;
                          const y1 = y(acc + v); const h = y(acc) - y1; acc += v;
                          return <rect key={c.code} x={x} y={y1} width={bw * 0.64} height={Math.max(h, 0.5)} fill={c.colour}><title>{`${MONTHS[m - 1]} · ${c.name}: ${kr(v)}`}</title></rect>;
                        })}
                      </a>
                      <text x={padL + (m - 1) * bw + bw / 2} y={H - 8} textAnchor="middle" fontSize="11" fontWeight={m === month ? 700 : 400} fill={m === month ? "var(--ink)" : "var(--muted)"}>{MONTHS[m - 1]}</text>
                    </g>
                  );
                })}
              </svg>
              <div className="legend">
                {cats.map((c) => <span key={c.code} className="row" style={{ gap: 6 }}><span style={{ width: 10, height: 10, borderRadius: 2, background: c.colour, display: "inline-block" }} />{c.name}</span>)}
              </div>
            </>
          )}
        </div>

        {total > 0 && (
          <div className="card" style={{ padding: 18, overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13, fontVariantNumeric: "tabular-nums" }}>
              <thead>
                <tr style={{ textAlign: "right", borderBottom: "1px solid var(--line)" }}>
                  <th style={{ textAlign: "left", padding: "6px 8px" }}>Month</th>
                  {cats.map((c) => <th key={c.code} style={{ padding: "6px 8px", fontWeight: 600 }}>{c.name}</th>)}
                  <th style={{ padding: "6px 8px" }}>Total</th>
                </tr>
              </thead>
              <tbody>
                {months.filter((m) => m <= lastMonth || monthTotal(m) > 0).map((m) => (
                  <tr key={m} style={{ textAlign: "right", borderBottom: "1px solid var(--line)", background: m === month ? "var(--card)" : undefined }}>
                    <td style={{ textAlign: "left", padding: "6px 8px" }}><Link href={`/office/expenses?y=${year}&m=${m}#lines`} style={{ textDecoration: "underline" }}>{MONTHS[m - 1]}</Link></td>
                    {cats.map((c) => <td key={c.code} style={{ padding: "6px 8px" }}>{num(cell(m, c.code))}</td>)}
                    <td style={{ padding: "6px 8px", fontWeight: 600 }}>{num(monthTotal(m)) || "0"}</td>
                  </tr>
                ))}
                <tr style={{ textAlign: "right", fontWeight: 700 }}>
                  <td style={{ textAlign: "left", padding: "6px 8px" }}>{year}</td>
                  {cats.map((c) => <td key={c.code} style={{ padding: "6px 8px" }}>{num(catTotal(c.code))}</td>)}
                  <td style={{ padding: "6px 8px" }}>{num(total)}</td>
                </tr>
              </tbody>
            </table>
            <div className="muted small" style={{ marginTop: 8 }}>In kr. Press a month to see its lines.</div>
          </div>
        )}

        {other.length > 0 && (
          <div className="card stack" style={{ padding: 18 }}>
            <h2>Went out, but not a cost: {kr(otherTotal)}</h2>
            <div className="muted small">A deposit we get back, a loan paid back, a transfer between the association&apos;s own accounts. Left out of the chart and the table.</div>
            {other.map((r) => <div key={`${r.month}-${r.code}`} className="row" style={{ justifyContent: "space-between", gap: 12 }}><span>{MONTHS[r.month - 1]} · {r.name}{r.n > 1 ? ` (${r.n} lines)` : ""}</span><b>{kr(r.amount_sek)}</b></div>)}
          </div>
        )}

        {month && (
          <div id="lines" className="card stack" style={{ padding: 18 }}>
            <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
              <h2>{MONTHS[month - 1]} {year} · {L.length} {L.length === 1 ? "line" : "lines"}</h2>
              <Link href={`/office/expenses?y=${year}`} className="muted small" style={{ textDecoration: "underline" }}>Close</Link>
            </div>
            {L.length === 0 ? <div className="muted">Nothing sorted in this month.</div> : L.map((l) => (
              <div key={l.tx_id} className="row" style={{ justifyContent: "space-between", gap: 12, borderBottom: "1px solid var(--line)", padding: "6px 0" }}>
                <div style={{ flex: 1 }}>
                  <div>{day(l.booked_on)} · {l.who || "—"}</div>
                  <div className="muted small">{l.name}{l.kind !== "expense" ? " · not a cost" : ""}{l.from_claim ? " · from the receipt claim" : ""}{l.note ? ` · ${l.note}` : ""}</div>
                </div>
                <b style={{ whiteSpace: "nowrap" }}>{kr(l.amount_sek)}</b>
                {money && !l.from_claim && (
                  <form action={clearExpense}>
                    <input type="hidden" name="y" value={year} /><input type="hidden" name="m" value={month} /><input type="hidden" name="tx_id" value={l.tx_id} />
                    <SubmitButton className="btn sm" pendingText="…">Change</SubmitButton>
                  </form>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </main>
  );
}
