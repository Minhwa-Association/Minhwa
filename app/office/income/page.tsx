import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient, currentMember } from "@/lib/supabase/server";
import { canUseOffice, canUsePayments, hasRole } from "@/lib/roles";
import { LoadError, TopNav } from "@/app/components";
import { OfficeNav } from "../OfficeNav";

type Q = { y?: string; m?: string };
type Row = { month: number; code: string; name: string; kind: string; sort: number; amount_sek: number; n: number };
type Line = { booked_on: string; code: string; name: string; kind: string; amount_sek: number; source: string; who: string | null; note: string | null };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// one fixed colour per category, in the order they first appear (the palette of the app: blue, red, gold, green …)
const COLOURS = ["#2d3352", "#b5483b", "#c9a227", "#5f8a6b", "#7a6aa8", "#3d7f9c", "#a86a3d", "#8c8f9e", "#d18a9a", "#4c5a2e", "#6b4f3a"];
const kr = (v: number) => `${Math.round(Number(v)).toLocaleString("en-US").replace(/,/g, " ")} kr`;
const num = (v: number) => (Number(v) ? Math.round(Number(v)).toLocaleString("en-US").replace(/,/g, " ") : "");
const SOURCE: Record<string, string> = { app: "paid in the app", bank: "bank line", entry: "entered by hand" };

/**
 * Office → Income (Admin · Manager · Treasurer): what came in, month by month and by category — a chart and the
 * same numbers as a table. Read from the payments confirmed in the app and the bank lines sorted under
 * Payments → Bank lines. Money that is not income (a loan, a transfer) is shown apart. (v22.4)
 */
export default async function IncomePage({ searchParams }: { searchParams: Promise<Q> }) {
  const me = await currentMember();
  if (!me) redirect("/login");
  const money = canUsePayments(me);
  if (!(canUseOffice(me) || money)) redirect("/");
  const admin = hasRole(me, "admin");
  const q = await searchParams;
  const supabase = await createClient();
  const { data: yearRows } = await supabase.rpc("office_income_years");
  const years = ((yearRows ?? []) as unknown as number[]).map(Number).filter(Boolean);
  const thisYear = new Date().getFullYear();
  const year = /^\d{4}$/.test(q.y ?? "") ? Number(q.y) : (years[0] ?? thisYear);
  const month = /^\d{1,2}$/.test(q.m ?? "") && Number(q.m) >= 1 && Number(q.m) <= 12 ? Number(q.m) : null;
  const [{ data, error }, { data: lineRows }, { count: unsorted }] = await Promise.all([
    supabase.rpc("office_income", { p_year: year }),
    month ? supabase.rpc("office_income_lines", { p_year: year, p_month: month }) : Promise.resolve({ data: [] as Line[] }),
    supabase.from("bank_transactions").select("id", { count: "exact", head: true }).eq("status", "unmatched").gt("amount_sek", 0)
      .gte("booked_on", `${year}-01-01`).lte("booked_on", `${year}-12-31`),
  ]);
  const rows = (data ?? []) as Row[];
  const income = rows.filter((r) => r.kind === "income");
  const other = rows.filter((r) => r.kind !== "income");
  const cats = [...new Map(income.slice().sort((a, b) => a.sort - b.sort).map((r) => [r.code, r.name])).entries()].map(([code, name], i) => ({ code, name, colour: COLOURS[i % COLOURS.length] }));
  const cell = (m: number, code: string) => Number(income.find((r) => r.month === m && r.code === code)?.amount_sek ?? 0);
  const monthTotal = (m: number) => cats.reduce((s, c) => s + cell(m, c.code), 0);
  const catTotal = (code: string) => income.filter((r) => r.code === code).reduce((s, r) => s + Number(r.amount_sek), 0);
  const total = income.reduce((s, r) => s + Number(r.amount_sek), 0);
  const otherTotal = other.reduce((s, r) => s + Number(r.amount_sek), 0);
  const months = Array.from({ length: 12 }, (_, i) => i + 1);
  const lastMonth = year === thisYear ? new Date().getMonth() + 1 : 12;
  const L = (lineRows ?? []) as Line[];

  // chart geometry
  const W = 720, H = 260, padL = 52, padB = 26, padT = 10, plotW = W - padL - 8, plotH = H - padB - padT;
  const max = Math.max(1, ...months.map(monthTotal));
  const step = [500, 1000, 2000, 2500, 5000, 10000, 20000, 25000, 50000, 100000].find((s) => max / s <= 5) ?? 200000;
  const top = Math.ceil(max / step) * step;
  const bw = plotW / 12;
  const y = (v: number) => padT + plotH - (v / top) * plotH;

  return (
    <main className="page wide">
      <div className="topbar">
        <div><h1>Office · Income</h1><div className="muted small">What came in, month by month. Read from the payments confirmed in the app and the bank lines sorted under Payments → Bank lines.</div></div>
        <TopNav current="office" me={me} />
      </div>
      <div className="stack" style={{ gap: 16 }}>
        <OfficeNav current="income" admin={admin} periods={admin || money} />
        {error && <LoadError what="the income numbers" retry="/office/income" />}
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          {(years.length ? years : [thisYear]).map((yy) => <Link key={yy} href={`/office/income?y=${yy}`} className={`pill ${yy === year ? "active" : ""}`}>{yy}</Link>)}
        </div>
        {(unsorted ?? 0) > 0 && (
          <div className="notice">{unsorted} incoming bank {unsorted === 1 ? "line" : "lines"} of {year} {unsorted === 1 ? "is" : "are"} not sorted yet, so {unsorted === 1 ? "it is" : "they are"} missing here.{money && <> <Link href="/payments/bank" style={{ textDecoration: "underline" }}>Sort them under Bank lines</Link>.</>}</div>
        )}

        <div className="card stack" style={{ padding: 18 }}>
          <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: 8 }}>
            <h2>{year}: {kr(total)}</h2>
            <div className="muted small">Months without a bank statement in the app show only what was paid in the app.</div>
          </div>
          {total === 0 ? <div className="muted">Nothing counted for {year} yet.</div> : (
            <>
              <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Income per month in ${year}, by category`} style={{ width: "100%", height: "auto" }}>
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
                      <a href={`/office/income?y=${year}&m=${m}#lines`}>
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
                    <td style={{ textAlign: "left", padding: "6px 8px" }}><Link href={`/office/income?y=${year}&m=${m}#lines`} style={{ textDecoration: "underline" }}>{MONTHS[m - 1]}</Link></td>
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
            <h2>Came in, but not income: {kr(otherTotal)}</h2>
            <div className="muted small">Loans, transfers between the association&apos;s own accounts, money back. Left out of the chart, the table and the Tax check.</div>
            {other.map((r) => <div key={`${r.month}-${r.code}`} className="row" style={{ justifyContent: "space-between", gap: 12 }}><span>{MONTHS[r.month - 1]} · {r.name}{r.n > 1 ? ` (${r.n} lines)` : ""}</span><b>{kr(r.amount_sek)}</b></div>)}
          </div>
        )}

        {month && (
          <div id="lines" className="card stack" style={{ padding: 18 }}>
            <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
              <h2>{MONTHS[month - 1]} {year} · {L.length} {L.length === 1 ? "line" : "lines"}</h2>
              <Link href={`/office/income?y=${year}`} className="muted small" style={{ textDecoration: "underline" }}>Close</Link>
            </div>
            {L.length === 0 ? <div className="muted">Nothing counted in this month.</div> : L.map((l, i) => (
              <div key={i} className="row" style={{ justifyContent: "space-between", gap: 12, borderBottom: "1px solid var(--line)", padding: "6px 0" }}>
                <div>
                  <div>{l.booked_on.slice(8, 10)}/{Number(l.booked_on.slice(5, 7))} · {l.who || "—"}</div>
                  <div className="muted small">{l.name}{l.kind !== "income" ? " · not income" : ""} · {SOURCE[l.source] ?? l.source}{l.note ? ` · ${l.note}` : ""}</div>
                </div>
                <b style={{ whiteSpace: "nowrap" }}>{kr(l.amount_sek)}</b>
              </div>
            ))}
          </div>
        )}
      </div>
    </main>
  );
}
