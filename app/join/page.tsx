import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient, currentMember } from "@/lib/supabase/server";
import { signOut } from "@/app/actions";
import { formatSwishNumber, swishUrl } from "@/lib/swish";
import { sendApplication, sendExisting } from "./actions";

type State = {
  phone: string | null; name: string; swedish: boolean; paid: boolean;
  application: { kind: "new" | "existing"; status: "waiting" | "approved" | "declined"; name: string; email: string | null; member_type: "full" | "supporting"; memo: string | null; created_at: string } | null;
  fee_full_sek: number; fee_supporting_sek: number; swish_number: string | null; swish_payee_name: string | null;
};
type Q = { as?: string; error?: string; ok?: string; edit?: string };

function LogOut() {
  return <form action={signOut}><button className="btn quiet">Log out</button></form>;
}

/**
 * Join (v23) — where a phone number the register does not know lands after the code.
 * One form (new member, or "I am already a member"), then one page that shows the fee and the wait for the board's yes.
 */
export default async function JoinPage({ searchParams }: { searchParams: Promise<Q> }) {
  const me = await currentMember({ applicant: true });
  if (!me) redirect("/login");
  if (me.access !== "applicant") redirect("/");
  const q = await searchParams;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("join_state");
  const st = data as State | null;

  if (error || !st) {
    return (
      <main className="page">
        <div style={{ padding: "48px 0 24px" }}><h1>Become a member</h1></div>
        <div className="stack">
          <div className="notice err" role="alert">Couldn&apos;t load this page. Please try again in a moment.</div>
          <Link href="/join" className="btn line">Try again</Link>
          <LogOut />
        </div>
      </main>
    );
  }

  if (!st.swedish) {
    return (
      <main className="page">
        <div style={{ padding: "48px 0 24px" }}><h1>Become a member</h1><p className="muted" style={{ margin: "6px 0 0" }}>{st.phone}</p></div>
        <div className="stack">
          <div className="notice">Only Swedish mobile numbers (+46) can register. Log out and use a Swedish number, or write to the association if you do not have one.</div>
          <LogOut />
        </div>
      </main>
    );
  }

  const app = st.application;

  if (app?.status === "declined") {
    return (
      <main className="page">
        <div style={{ padding: "48px 0 24px" }}><h1>Your application</h1></div>
        <div className="stack">
          <div className="notice">The board could not approve this application. Please write to the association if you have questions.</div>
          <LogOut />
        </div>
      </main>
    );
  }

  /* ───── sent: the fee and the wait ───── */
  if (app && q.edit !== "1") {
    const first = app.name.split(" ")[0];
    if (app.kind === "existing") {
      return (
        <main className="page">
          <div style={{ padding: "48px 0 24px" }}><h1>Thanks, {first}</h1><p className="muted" style={{ margin: "6px 0 0" }}>We are connecting this phone number to your membership.</p></div>
          <div className="stack">
            <div className="card stack" style={{ gap: 6 }}>
              <div className="row between"><span className="bold">The board checks it</span><span className="tag pending">Waiting</span></div>
              <div className="muted small">Nothing for you to do, and no new fee. We send a mail to {app.email}, and the week board opens here.</div>
            </div>
            <Link href="/join?as=existing&edit=1" className="btn line">Change what I sent</Link>
            <LogOut />
          </div>
        </main>
      );
    }
    const fee = app.member_type === "supporting" ? st.fee_supporting_sek : st.fee_full_sek;
    const message = `Membership ${app.name}`;
    const link = st.swish_number ? swishUrl({ payee: st.swish_number, amountSek: fee, message }) : null;
    return (
      <main className="page">
        <div style={{ padding: "32px 0 16px" }}><h1>Thanks, {first}</h1><p className="muted" style={{ margin: "6px 0 0" }}>Your application is sent. Two things are left.</p></div>
        <div className="stack">
          <div className="card stack" style={{ gap: 10, padding: 14 }}>
            <div className="row between"><span className="bold">1 · Pay the membership fee</span><span className="amount" style={{ fontSize: 22 }}>{fee} kr</span></div>
            {st.paid ? <div className="notice ok">Paid and confirmed. Thank you.</div> : (
              <>
                {st.swish_number && <div className="kv"><span className="k">Swish to</span><span className="v">{formatSwishNumber(st.swish_number)}{st.swish_payee_name ? ` · ${st.swish_payee_name}` : ""}</span></div>}
                <div className="kv"><span className="k">Message</span><span className="v">{message}</span></div>
                {link && <a href={link} className="btn red">Open Swish · {fee} kr</a>}
                <div className="muted small">On a computer, send it from the Swish app on your phone with the message above. The treasurer confirms it when it shows up in the bank. If your application is not approved, the fee is paid back.</div>
              </>
            )}
          </div>
          <div className="card stack" style={{ gap: 6, padding: 14 }}>
            <div className="row between"><span className="bold">2 · The board approves</span><span className="tag pending">Waiting</span></div>
            <div className="muted small">Nothing for you to do. We send a mail to {app.email}, and the week board opens here.{app.member_type === "supporting" ? " Supporting members do not book seats." : ""}</div>
          </div>
          <Link href="/join?edit=1" className="btn line">Change what I sent</Link>
          <LogOut />
        </div>
      </main>
    );
  }

  /* ───── the form ───── */
  const existing = q.as === "existing" || (q.as !== "new" && app?.kind === "existing");
  const seg = (on: boolean) => ({
    flex: 1, minHeight: 44, display: "flex", alignItems: "center", justifyContent: "center", borderRadius: 10, fontSize: 14,
    fontWeight: on ? 700 : 600, background: on ? "var(--ink)" : "transparent", color: on ? "var(--white)" : "var(--muted)",
  } as const);
  const knownName = app?.name ?? (st.name === "New member" ? "" : st.name);

  return (
    <main className="page">
      <div style={{ padding: "24px 0 16px" }}>
        <h1>Become a member</h1>
        <p className="muted" style={{ margin: "6px 0 0" }}>{st.phone} is not in our register yet.</p>
      </div>
      <div className="row" style={{ gap: 4, padding: 4, background: "var(--card)", border: "1px solid var(--line)", borderRadius: 14, marginBottom: 14 }}>
        <Link href="/join?as=new&edit=1" style={seg(!existing)} aria-current={!existing ? "page" : undefined}>I am new</Link>
        <Link href="/join?as=existing&edit=1" style={seg(existing)} aria-current={existing ? "page" : undefined}>Already a member</Link>
      </div>
      {q.error && <div className="notice err" role="alert" style={{ marginBottom: 12 }}>{q.error}</div>}

      {existing ? (
        <form action={sendExisting} className="stack">
          <div className="notice ok">We only need to connect this phone number to your membership. No new fee.</div>
          <div><label htmlFor="name">Your name</label><input id="name" name="name" defaultValue={knownName} autoComplete="name" required /></div>
          <div><label htmlFor="email">The e-mail address you joined with</label><input id="email" name="email" type="email" defaultValue={app?.email ?? ""} autoComplete="email" required /></div>
          <div><label htmlFor="memo">Message to the association (optional)</label><textarea id="memo" name="memo" maxLength={1000} defaultValue={app?.memo ?? ""} placeholder="Anything you would like us to know." style={{ minHeight: 72 }} /></div>
          <button className="btn ink">Connect my membership</button>
          <p className="muted small" style={{ margin: 0 }}>The board checks it and opens the app for you. We send you a mail.</p>
        </form>
      ) : (
        <form action={sendApplication} className="stack">
          <div><label htmlFor="name">Your name</label><input id="name" name="name" defaultValue={knownName} autoComplete="name" required /></div>
          <div><label htmlFor="email">E-mail</label><input id="email" name="email" type="email" defaultValue={app?.email ?? ""} autoComplete="email" required /></div>
          <div>
            <label htmlFor="pn">Personal identity number (personnummer)</label>
            <input id="pn" name="personnummer" inputMode="numeric" placeholder="YYYYMMDD-XXXX" autoComplete="off" required />
            <p className="muted small" style={{ margin: "4px 0 0" }}>For the member register. Only the admin and the treasurer can open it, and every look is logged.</p>
          </div>
          <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="muted" style={{ fontSize: 13, padding: 0, marginBottom: 4 }}>Membership, one year</legend>
            <div className="row" style={{ gap: 8, alignItems: "stretch" }}>
              <label className="check" style={{ flex: 1, minHeight: 52 }}><input type="radio" name="member_type" value="full" defaultChecked={app?.member_type !== "supporting"} style={{ width: 18, height: 18, minHeight: 0, padding: 0 }} /><span>Full<br /><span className="muted small" style={{ fontWeight: 500 }}>{st.fee_full_sek} kr · book seats</span></span></label>
              <label className="check" style={{ flex: 1, minHeight: 52 }}><input type="radio" name="member_type" value="supporting" defaultChecked={app?.member_type === "supporting"} style={{ width: 18, height: 18, minHeight: 0, padding: 0 }} /><span>Supporting<br /><span className="muted small" style={{ fontWeight: 500 }}>{st.fee_supporting_sek} kr · no seat booking</span></span></label>
            </div>
          </fieldset>
          <div><label htmlFor="memo">Message to the association (optional)</label><textarea id="memo" name="memo" maxLength={1000} defaultValue={app?.memo ?? ""} placeholder="Anything you would like us to know." style={{ minHeight: 72 }} /></div>
          <label className="row small muted" style={{ alignItems: "flex-start", gap: 10, margin: 0 }}>
            <input type="checkbox" name="agree" value="yes" required />
            <span>I want to join the Minhwa Association and agree that it keeps these details for the member register.</span>
          </label>
          <button className="btn ink">Send application</button>
        </form>
      )}
      <div style={{ marginTop: 8 }}><LogOut /></div>
    </main>
  );
}
