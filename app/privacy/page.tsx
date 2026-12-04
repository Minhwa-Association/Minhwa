import type { Metadata } from "next";

/** Public page (no login): the association's privacy policy. Linked from the Meta app that connects Instagram. */
export const metadata: Metadata = { title: "Privacy policy · Minhwa Association in Sweden" };

const UPDATED = "4 December 2026";

export default function PrivacyPage() {
  return (
    <main className="page" style={{ maxWidth: 680, lineHeight: 1.6 }}>
      <div style={{ padding: "40px 0 8px" }}>
        <h1>Privacy policy</h1>
        <p className="muted" style={{ margin: "6px 0 0" }}>Minhwa Association in Sweden · last updated {UPDATED}</p>
      </div>

      <p>
        This page explains what personal information the Minhwa Association in Sweden (&quot;the association&quot;, &quot;we&quot;)
        keeps when you use our member app at app.minhwa.org or write to us, and what we do with it.
        The association is the controller of this information under the EU General Data Protection Regulation (GDPR).
      </p>

      <h2>What we keep</h2>
      <ul>
        <li><b>Members:</b> your name, phone number, e-mail address, membership type and period, and your role in the association.</li>
        <li><b>Bookings and payments:</b> the sessions you book, passes, store orders, credits, and the payments you make to the association (for example by Swish).</li>
        <li><b>Receipts:</b> receipts and expense claims that members send to the association.</li>
        <li><b>Messages:</b> messages you send to the association by e-mail or as a direct message to our Instagram account, together with your name, user name and profile picture as Instagram or your e-mail shows them, and our replies.</li>
      </ul>

      <h2>Why we keep it</h2>
      <ul>
        <li>To run the membership: sign-in, bookings, payments and the member register (our agreement with you as a member).</li>
        <li>To keep the association&apos;s accounts as Swedish bookkeeping law requires (legal obligation).</li>
        <li>To answer people who write to us and to keep track of what has been answered (our legitimate interest in running the association).</li>
      </ul>
      <p>We do not sell personal information and we do not use it for advertising.</p>

      <h2>Instagram messages</h2>
      <p>
        When you send a direct message to the association&apos;s Instagram account, Meta passes the message to our app so that
        the board members who answer messages can read it and reply in one place. We use this only to answer you.
        We do not read your profile beyond your name, user name and profile picture, and we do not post on your behalf.
      </p>

      <h2>Services that handle information for us</h2>
      <p>
        We use these services to run the app. They handle information on our behalf and only for this purpose:
        Supabase (database and sign-in), Vercel (hosting), Twilio (sign-in codes by SMS), Resend (e-mail),
        Google Drive (copies of approved receipts), Meta (Instagram messages) and Anthropic (an AI assistant that sorts
        incoming messages, reads receipts and suggests reply drafts; a person always decides what is sent).
        Some of these services may process information outside the EU/EEA, under the safeguards that the GDPR requires.
      </p>

      <h2>How long we keep it</h2>
      <p>
        We keep member information while you are a member and for a reasonable time afterwards. Bookkeeping records are kept
        for the time the law requires (seven years). Messages are kept as long as they are needed to follow up the matter.
      </p>

      <h2>Your rights and deleting your data</h2>
      <p>
        You can ask to see the information we hold about you, to have it corrected or deleted, or to object to how we use it.
        To have your information deleted, including Instagram messages you sent us, write to{" "}
        <a href="mailto:manager@minhwa.org">manager@minhwa.org</a> and tell us which account or phone number it concerns.
        We answer within one month. Information that the law requires us to keep, such as bookkeeping records, is deleted
        when that period ends. You can also complain to the Swedish Authority for Privacy Protection (IMY), imy.se.
      </p>

      <h2>Contact</h2>
      <p>
        Minhwa Association in Sweden · <a href="mailto:manager@minhwa.org">manager@minhwa.org</a> · minhwa.org
      </p>
    </main>
  );
}
