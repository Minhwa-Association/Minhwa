"use client";

import { useState, useTransition } from "react";
import { revealMemberId } from "../../actions";

/** Show one identity number on request. It stays in this component only, and hides again after a minute. */
export function IdReveal({ memberId }: { memberId: string }) {
  const [value, setValue] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function show() {
    start(async () => {
      const r = await revealMemberId(memberId);
      if (r.error) { setError(r.error); return; }
      setError(null);
      setValue(r.value || "—");
      setTimeout(() => setValue(null), 60_000);
    });
  }
  const pretty = (v: string) => (/^\d{12}$/.test(v) ? `${v.slice(0, 8)}-${v.slice(8)}` : /^\d{10}$/.test(v) ? `${v.slice(0, 6)}-${v.slice(6)}` : v);

  return (
    <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
      <span className="idnum" aria-live="polite">{value ? pretty(value) : "●●●●●●●●-●●●●"}</span>
      {value
        ? <button type="button" className="btn line sm" onClick={() => setValue(null)}>Hide</button>
        : <button type="button" className="btn line sm" onClick={show} disabled={pending}>{pending ? "…" : "Show"}</button>}
      {error && <span className="err-text small">{error}</span>}
    </div>
  );
}
