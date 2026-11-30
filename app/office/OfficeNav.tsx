import Link from "next/link";

/** The Office's own row of pills. Applications (v23) is where people who joined in the app wait for a yes. Import shows for Admin only; Periods for Admin and Treasurer; Income and Expenses for everyone who reaches the Office. */
export function OfficeNav({ current, admin, periods, counts }: {
  current: "overview" | "members" | "applications" | "import" | "periods" | "income" | "expenses";
  admin?: boolean; periods?: boolean; counts?: { waiting?: number };
}) {
  const pill = (key: typeof current) => `pill ${current === key ? "active" : ""}`;
  return (
    <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
      <Link href="/office" className={pill("overview")}>Overview</Link>
      <Link href="/office/members" className={pill("members")}>Members</Link>
      <Link href="/office/applications" className={pill("applications")}>Applications</Link>
      {periods && <Link href="/office/periods" className={pill("periods")}>Periods</Link>}
      <Link href="/office/income" className={pill("income")}>Income</Link>
      <Link href="/office/expenses" className={pill("expenses")}>Expenses</Link>
      {admin && <Link href="/office/import" className={pill("import")}>Import{counts?.waiting ? <span className="count"> {counts.waiting}</span> : null}</Link>}
    </div>
  );
}
