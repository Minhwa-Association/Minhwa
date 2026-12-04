"use client";
import { useState, useTransition } from "react";
import { CAPTION_MAX } from "@/lib/comms/posts";
import { polishCaptionAction } from "./actions";

/**
 * The caption: write in Korean or English, then "Make English" (or Korean / Swedish) lets the AI translate and
 * polish it. Nothing is posted from here; the text stays editable.
 */
export function CaptionBox({ value, onChange, name, disabled }: { value: string; onChange: (v: string) => void; name?: string; disabled?: boolean }) {
  const [lang, setLang] = useState("en");
  const [note, setNote] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const polish = () => start(async () => {
    setNote(null);
    const r = await polishCaptionAction(value, lang);
    if (r.text) { onChange(r.text); setNote("Ready. Read it and change what you like."); }
    else setNote(r.error ?? "Could not write it.");
  });
  const label = lang === "ko" ? "Make Korean" : lang === "sv" ? "Make Swedish" : "Make English";
  return (
    <div className="stack" style={{ gap: 8 }}>
      <textarea name={name} rows={7} value={value} onChange={(e) => onChange(e.target.value)} maxLength={CAPTION_MAX} disabled={disabled}
        placeholder="Write the caption in Korean or English, then press Make English" aria-label="Caption" />
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <button type="button" className="btn line sm" onClick={polish} disabled={busy || disabled || !value.trim()} aria-busy={busy}>{busy ? "Writing…" : label}</button>
        <select value={lang} onChange={(e) => setLang(e.target.value)} className="sm" aria-label="Caption language" disabled={disabled}>
          <option value="en">English</option>
          <option value="ko">한국어</option>
          <option value="sv">Svenska</option>
        </select>
        <span className="muted small" style={{ marginLeft: "auto" }}>{value.length}/{CAPTION_MAX}</span>
      </div>
      {note && <div className="muted small" role="status">{note}</div>}
    </div>
  );
}
