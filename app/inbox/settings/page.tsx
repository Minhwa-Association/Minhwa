import { redirect } from "next/navigation";
import { createClient, currentMember } from "@/lib/supabase/server";
import { canUseInbox, hasRole } from "@/lib/roles";
import { Notice, TopNav } from "@/app/components";
import { SubmitButton } from "@/app/SubmitButton";
import { connectionStatus, igConfigured, loginConfigured } from "@/lib/comms/instagram";
import { mailCheck } from "@/lib/mail/resend";
import type { TemplateRow } from "@/lib/comms/types";
import { InboxNav } from "../InboxNav";
import { deleteTemplate, saveInboxSettings, saveTemplate, saveTones, subscribeInstagram, enableMailReceiving, verifyMailDomains } from "../actions";

type Q = { error?: string; ok?: string; check?: string };

function okText(q: Q): string | undefined {
  switch (q.ok) {
    case "subscribed": return "Meta will now send Instagram DMs and comments here.";
    case "ig_connected": return "Instagram is connected and Meta will send DMs here. Send a new test DM to check.";
    case "ig_connected_nosub": return "Instagram is connected. Now press Turn on message delivery.";
    case "receiving": return "Asked Resend to receive mail for the inbound domain. Look at the check below, then send a new test mail.";
    case "verifying": return "Asked Resend to check the DNS again. It can take a minute: press Check mail delivery again to see the result.";
    case "tones": return "Tone saved. New drafts use it from now on.";
    case "saved": return "Saved.";
    case "removed": return "Removed.";
    case "settings": return "Settings saved.";
    default: return undefined;
  }
}

/** Inbox → Settings: quick replies, notification senders, how long we keep conversations, the Instagram token date. (v19) */
export default async function InboxSettingsPage({ searchParams }: { searchParams: Promise<Q> }) {
  const me = await currentMember();
  if (!me) redirect("/login");
  if (!canUseInbox(me)) redirect("/");
  const q = await searchParams;
  const supabase = await createClient();
  const [{ data: settings }, { data: templates }, { count: unread }, { count: suggested }] = await Promise.all([
    supabase.from("settings").select("notify_domains, inbox_retention_months, ig_token_expires_at").eq("id", 1).single(),
    supabase.from("comms_templates").select("*").order("sort").order("title"),
    supabase.from("comms_threads").select("id", { count: "exact", head: true }).gt("unread", 0),
    supabase.from("comms_tasks").select("id", { count: "exact", head: true }).eq("status", "suggested"),
  ]);
  const igConn = await connectionStatus();
  const inboundDomain = (process.env.MAIL_INBOUND_DOMAIN || `in.${process.env.MAIL_DOMAIN || "minhwa.org"}`).toLowerCase();
  const mail = q.check === "mail" && (hasRole(me, "admin") || hasRole(me, "manager")) ? await mailCheck() : null;
  const { data: toneRow } = await supabase.from("settings").select("tone_posts, tone_posts_examples, tone_ig, tone_ig_examples, tone_email, tone_email_examples").eq("id", 1).maybeSingle();
  const tones = (toneRow ?? {}) as Record<string, string | null>;
  const TONES = [
    { key: "tone_posts", title: "Posts", hint: "Captions written with Make English in Posts." },
    { key: "tone_ig", title: "Instagram replies", hint: "Drafts for direct messages and for comments." },
    { key: "tone_email", title: "E-mail replies", hint: "Drafts for mail. Put the greeting and the signature you want in the description." },
  ];
  const T = (templates ?? []) as TemplateRow[];
  const canEdit = hasRole(me, "admin") || hasRole(me, "manager");
  const exp = settings?.ig_token_expires_at as string | null | undefined;
  const daysLeft = exp ? Math.round((new Date(exp).getTime() - Date.now()) / 86400000) : null;
  const appUrl = (process.env.APP_URL ?? "https://app.minhwa.org").replace(/\/$/, "");

  return (
    <main className="page wide">
      <div className="topbar">
        <div><h1>Inbox · Settings</h1><div className="muted small">Quick replies for everyone with inbox access; the rest for Admin and Manager.</div></div>
        <TopNav current="inbox" me={me} />
      </div>
      <div className="stack" style={{ gap: 16 }}>
        <InboxNav current="settings" counts={{ unread: unread ?? 0, suggested: suggested ?? 0 }} />
        <Notice error={q.error} ok={q.ok} text={okText(q)} />

        <div className="card stack" style={{ padding: 18 }}>
          <h2>Quick replies</h2>
          <div className="muted small">Shown as buttons under the reply box; a tap puts the text in, you can still edit before sending.</div>
          {T.map((t) => (
            <form key={t.id} action={saveTemplate} className="tmplrow">
              <input type="hidden" name="template_id" value={t.id} />
              <input name="title" defaultValue={t.title} maxLength={80} aria-label="Title" />
              <select name="lang" defaultValue={t.lang} className="sm" aria-label="Language"><option value="sv">sv</option><option value="en">en</option><option value="ko">ko</option></select>
              <select name="channel" defaultValue={t.channel} className="sm" aria-label="Channel"><option value="any">any</option><option value="instagram">Instagram</option><option value="email">mail</option></select>
              <input name="sort" type="number" defaultValue={t.sort} className="sm" style={{ width: 64 }} aria-label="Order" />
              <textarea name="body" defaultValue={t.body} rows={2} maxLength={2000} style={{ gridColumn: "1 / -1" }} aria-label="Text" />
              <div className="row" style={{ gap: 6, gridColumn: "1 / -1" }}>
                <button className="btn line sm">Save</button>
                <button className="btn quiet sm" formAction={deleteTemplate}>Remove</button>
              </div>
            </form>
          ))}
          <form action={saveTemplate} className="tmplrow">
            <input name="title" placeholder="New quick reply — title" maxLength={80} required />
            <select name="lang" defaultValue="sv" className="sm" aria-label="Language"><option value="sv">sv</option><option value="en">en</option><option value="ko">ko</option></select>
            <select name="channel" defaultValue="any" className="sm" aria-label="Channel"><option value="any">any</option><option value="instagram">Instagram</option><option value="email">mail</option></select>
            <input name="sort" type="number" defaultValue={100} className="sm" style={{ width: 64 }} aria-label="Order" />
            <textarea name="body" placeholder="Text" rows={2} maxLength={2000} style={{ gridColumn: "1 / -1" }} required />
            <div style={{ gridColumn: "1 / -1" }}><SubmitButton className="btn line sm" pendingText="…">Add</SubmitButton></div>
          </form>
        </div>

        <div className="card stack" style={{ padding: 18 }}>
          <h2>Tone</h2>
          <div className="muted small">How the association sounds. Each kind has its own tone: describe it in a few sentences and paste two or three texts you like as examples. Every AI draft of that kind follows it. Leave empty for a plain, neutral tone.</div>
          <form action={saveTones} className="stack" style={{ gap: 14 }}>
            {TONES.map((t) => (
              <div key={t.key} className="stack" style={{ gap: 6 }}>
                <div><b>{t.title}</b> <span className="muted small">{t.hint}</span></div>
                <label className="fld"><span>Description</span>
                  <textarea name={t.key} rows={3} maxLength={3000} defaultValue={tones[t.key] ?? ""} disabled={!canEdit} placeholder="For example: warm and calm, short sentences, no exclamation marks, no sales talk." /></label>
                <label className="fld"><span>Examples</span>
                  <textarea name={`${t.key}_examples`} rows={4} maxLength={3000} defaultValue={tones[`${t.key}_examples`] ?? ""} disabled={!canEdit} placeholder="Paste two or three texts in this tone, with an empty line between them." /></label>
              </div>
            ))}
            {canEdit && <div><SubmitButton className="btn ink sm" pendingText="Saving…">Save tone</SubmitButton></div>}
          </form>
        </div>

        <div className="card stack" style={{ padding: 18 }}>
          <h2>Sorting and keeping</h2>
          <form action={saveInboxSettings} className="stack" style={{ gap: 10 }}>
            <label className="fld"><span>Notification senders — mail from these domains is filed as &ldquo;Notification&rdquo; and folded away (one per line or comma-separated)</span>
              <textarea name="notify_domains" rows={3} defaultValue={((settings?.notify_domains ?? []) as string[]).join("\n")} disabled={!canEdit} /></label>
            <label className="fld"><span>Keep finished conversations for (months) — the originals stay in Gmail and Instagram</span>
              <input type="number" name="inbox_retention_months" min={1} max={60} defaultValue={settings?.inbox_retention_months ?? 12} disabled={!canEdit} style={{ width: 100 }} /></label>
            <label className="fld"><span>Instagram token expires on (leave empty — the token from Meta&rsquo;s Unified login does not expire)</span>
              <input type="date" name="ig_token_expires_at" defaultValue={exp ?? ""} disabled={!canEdit} style={{ width: 180 }} /></label>
            {canEdit && <div><SubmitButton className="btn" pendingText="Saving…">Save</SubmitButton></div>}
          </form>
        </div>

        <div className="card stack" style={{ padding: 18 }}>
          <h2>Connections</h2>
          <div className="kv">
            <div>Instagram</div>
            <div>{igConfigured() ? <span className="tag" style={{ background: "var(--green)" }}>configured</span> : <span className="tag">not configured — IG_ACCESS_TOKEN / IG_USER_ID missing in Vercel</span>}
              {daysLeft !== null && <span className={`small ${daysLeft <= 7 ? "err-text" : "muted"}`}> · token {daysLeft < 0 ? `expired ${-daysLeft} d ago` : `${daysLeft} d left`}</span>}
              <div className="muted small">Webhook URL for Meta: <span className="mono">{appUrl}/api/inbound/instagram</span> · fields <span className="mono">messages</span>, <span className="mono">comments</span></div>
              {canEdit && loginConfigured() && (
                <div style={{ marginTop: 6 }}>
                  <a className="btn line sm" href="/api/instagram/connect">Connect with Facebook</a>
                  <span className="muted small"> {igConn ? `Connected${igConn.username ? ` as @${igConn.username}` : ""} on ${igConn.connected_at.slice(0, 10)}. ` : ""}Log in with Facebook and select the Instagram account and its Facebook Page. Meta needs both to deliver DMs.</span>
                </div>
              )}
              {igConfigured() && canEdit && (
                <form action={subscribeInstagram} style={{ marginTop: 6 }}>
                  <SubmitButton className="btn line sm" pendingText="Asking Meta…">Turn on message delivery</SubmitButton>
                  <span className="muted small"> Press once after the keys are in Vercel: tells Meta to send this account&rsquo;s DMs and comments here.</span>
                </form>
              )}
            </div>
            <div>Mail</div>
            <div><div className="muted small">Google Admin → Gmail → Routing: copy mail for <span className="mono">manager@minhwa.org</span> to <span className="mono">manager@in.minhwa.org</span> (same as the receipt@ rule). Resend posts to <span className="mono">{appUrl}/api/inbound/mail</span>.</div>
              {canEdit && <div style={{ marginTop: 6 }}><a className="btn line sm" href="/inbox/settings?check=mail">Check mail delivery</a><span className="muted small"> Asks Resend what it has: domains, webhooks, the last mails it received.</span></div>}
              {mail && mail.domains.rows.some((r) => r.startsWith(`${inboundDomain} `) && r.includes("\"receiving\":\"disabled\"")) && (
                <form action={enableMailReceiving} style={{ marginTop: 6 }}>
                  <SubmitButton className="btn ink sm" pendingText="Asking Resend…">Turn on mail receiving</SubmitButton>
                  <span className="muted small"> Resend has receiving switched off for the inbound domain, so mail never reaches the app.</span>
                </form>
              )}
              {mail && mail.domains.rows.some((r) => /^\s+(failed|pending|not_started|temporary_failure) ·/.test(r)) && (
                <form action={verifyMailDomains} style={{ marginTop: 6 }}>
                  <SubmitButton className="btn line sm" pendingText="Asking Resend…">Check DNS again</SubmitButton>
                  <span className="muted small"> After a DNS record was fixed: asks Resend to verify the domains again.</span>
                </form>
              )}
              {mail && (
                <div className="stack small" style={{ gap: 6, marginTop: 8 }}>
                  {([["Domains", mail.domains], ["Webhooks", mail.webhooks], ["Last received", mail.received]] as const).map(([title, part]) => (
                    <div key={title}>
                      <b>{title}</b> <span className={part.ok ? "muted" : "err-text"}>{part.note}</span>
                      {part.rows.map((r, i) => <div key={i} className="mono prewrap" style={{ wordBreak: "break-all" }}>{r}</div>)}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
