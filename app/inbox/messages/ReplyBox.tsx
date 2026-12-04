"use client";
import { useState, useTransition } from "react";
import { SubmitButton } from "@/app/SubmitButton";
import type { TemplateRow } from "@/lib/comms/types";

/**
 * The reply box: a textarea and three buttons — Draft (the AI writes or polishes; language Auto follows them, or pick English / Swedish / Korean),
 * Send, Done. Quick replies are folded under "Quick replies". Nothing is sent until a person presses Send.
 */
export function ReplyBox({ sendAction, doneAction, draft, threadId, templates, hidden, canSend, cannotSendText, max = 1000, rows = 4 }: {
  sendAction: (fd: FormData) => void | Promise<void>;
  doneAction: (fd: FormData) => void | Promise<void>;
  draft: (threadId: string, typed: string, lang?: string) => Promise<{ text?: string; error?: string }>;
  threadId: string;
  templates: TemplateRow[];
  hidden: Record<string, string>;
  canSend: boolean;
  cannotSendText?: string;
  /** Longest text (1000 for Instagram; more for mail). */
  max?: number;
  rows?: number;
}) {
  const [text, setText] = useState("");
  const [lang, setLang] = useState("auto");
  const [note, setNote] = useState<string | null>(null);
  const [drafting, startDraft] = useTransition();
  const onDraft = () => startDraft(async () => {
    setNote(null);
    const r = await draft(threadId, text, lang);
    if (r.text) { setText(r.text); setNote("Draft ready — read it, change what you like, then Send."); }
    else setNote(r.error ?? "Could not write a draft.");
  });
  return (
    <form action={sendAction} className="stack" style={{ gap: 8 }}>
      <input type="hidden" name="thread_id" value={threadId} />
      {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <textarea name="text" rows={rows} value={text} onChange={(e) => setText(e.target.value)} placeholder="Write in English or Korean — or press Draft" maxLength={max} className="grow" aria-label="Reply" />
      <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <button type="button" className="btn line" onClick={onDraft} disabled={drafting} aria-busy={drafting}>{drafting ? "Writing…" : "Draft"}</button>
        <select value={lang} onChange={(e) => setLang(e.target.value)} className="sm" aria-label="Draft language" title="Language of the draft">
          <option value="auto">Auto</option>
          <option value="en">English</option>
          <option value="sv">Svenska</option>
          <option value="ko">한국어</option>
        </select>
        {canSend ? <SubmitButton className="btn" pendingText="Sending…">Send</SubmitButton> : <button type="button" className="btn" disabled title={cannotSendText}>Send</button>}
        <button type="submit" formAction={doneAction} name="status" value="done" className="btn line" formNoValidate>Done</button>
        <span className="muted small" style={{ marginLeft: "auto" }}>{text.length}/{max}</span>
      </div>
      {note && <div className="muted small" role="status">{note}</div>}
      {!canSend && cannotSendText && <div className="small err-text">{cannotSendText}</div>}
      {templates.length > 0 && (
        <details>
          <summary className="small muted" style={{ cursor: "pointer" }}>Quick replies</summary>
          <div className="row" style={{ flexWrap: "wrap", gap: 6, marginTop: 6 }}>
            {templates.map((t) => (
              <button key={t.id} type="button" className="btn quiet sm" title={t.body} onClick={() => setText((cur) => (cur ? `${cur}\n${t.body}` : t.body))}>{t.title} <span className="muted">{t.lang}</span></button>
            ))}
          </div>
        </details>
      )}
    </form>
  );
}
