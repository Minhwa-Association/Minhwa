import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient, currentMember } from "@/lib/supabase/server";
import { canUseInbox } from "@/lib/roles";
import { Notice, TopNav } from "@/app/components";
import { igConfigured, recentMedia } from "@/lib/comms/instagram";
import { postPhotoUrl, stockholmParts, type PostRow } from "@/lib/comms/posts";
import { InboxNav } from "../InboxNav";

type Q = { error?: string; ok?: string };

function okText(q: Q): string | undefined {
  switch (q.ok) {
    case "published": return "Published on Instagram.";
    case "draft": return "Saved as a draft.";
    case "scheduled": return "Scheduled. It goes out at the chosen time.";
    case "removed": return "Removed.";
    default: return undefined;
  }
}
const snippet = (t: string | null, n = 90) => { const s = (t ?? "").replace(/\s+/g, " ").trim(); return s.length > n ? `${s.slice(0, n)}…` : s; };

/** Inbox → Posts: drafts written here, and what is on the Instagram account (posted from the app or the phone). (v25) */
export default async function PostsPage({ searchParams }: { searchParams: Promise<Q> }) {
  const me = await currentMember();
  if (!me) redirect("/login");
  if (!canUseInbox(me)) redirect("/");
  const q = await searchParams;
  const supabase = await createClient();
  const [{ data: drafts, error: dErr }, { count: unread }, { count: suggested }, media] = await Promise.all([
    supabase.from("ig_posts").select("*").in("status", ["draft", "failed", "publishing", "scheduled"]).order("created_at", { ascending: false }).limit(60),
    supabase.from("comms_threads").select("id", { count: "exact", head: true }).gt("unread", 0),
    supabase.from("comms_tasks").select("id", { count: "exact", head: true }).eq("status", "suggested"),
    igConfigured() ? recentMedia(2) : Promise.resolve([]),
  ]);
  const all = (drafts ?? []) as PostRow[];
  const S = all.filter((p) => p.status === "scheduled").sort((a, b) => String(a.scheduled_at).localeCompare(String(b.scheduled_at)));
  const D = all.filter((p) => p.status !== "scheduled");

  return (
    <main className="page wide">
      <div className="topbar">
        <div><h1>Inbox · Posts</h1><div className="muted small">Write a post here or in the Instagram app. Both show up below.</div></div>
        <TopNav current="inbox" me={me} />
      </div>
      <div className="stack" style={{ gap: 16 }}>
        <InboxNav current="posts" counts={{ unread: unread ?? 0, suggested: suggested ?? 0 }} />
        <Notice error={q.error ?? (dErr ? "The database is not ready for posts yet (migration v25 has not been run)." : undefined)} ok={q.ok} text={okText(q)} />
        <div><Link href="/inbox/posts/new" className="btn ink sm" style={{ display: "inline-flex" }}>New post</Link></div>

        {S.length > 0 && (
          <div className="card stack" style={{ padding: 18 }}>
            <h2>Scheduled</h2>
            {S.map((p) => (
              <Link key={p.id} href={`/inbox/posts/${p.id}`} className="row" style={{ gap: 12, alignItems: "center" }}>
                {p.photos[0] && <img src={postPhotoUrl(p.photos[0])} alt="" loading="lazy" width={56} height={56} style={{ objectFit: "cover", borderRadius: 8, border: "1px solid var(--line)" }} />}
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div>{snippet(p.caption) || <span className="muted">(no caption yet)</span>}</div>
                  <div className="muted small">{p.photos.length} photo{p.photos.length === 1 ? "" : "s"}</div>
                </div>
                <span className="tag" style={{ border: "1px solid var(--ink)", color: "var(--ink)" }}>{p.scheduled_at ? stockholmParts(p.scheduled_at).text : "soon"}</span>
              </Link>
            ))}
          </div>
        )}

        {D.length > 0 && (
          <div className="card stack" style={{ padding: 18 }}>
            <h2>Drafts</h2>
            {D.map((p) => (
              <Link key={p.id} href={`/inbox/posts/${p.id}`} className="row" style={{ gap: 12, alignItems: "center" }}>
                {p.photos[0] && <img src={postPhotoUrl(p.photos[0])} alt="" loading="lazy" width={56} height={56} style={{ objectFit: "cover", borderRadius: 8, border: "1px solid var(--line)" }} />}
                <div style={{ minWidth: 0 }}>
                  <div>{snippet(p.caption) || <span className="muted">(no caption yet)</span>}</div>
                  <div className="muted small">{p.photos.length} photo{p.photos.length === 1 ? "" : "s"} · {p.created_at.slice(0, 10)}{p.status === "failed" ? " · not published, open to try again" : p.status === "publishing" ? " · being published" : ""}</div>
                </div>
              </Link>
            ))}
          </div>
        )}

        <div className="card stack" style={{ padding: 18 }}>
          <h2>On Instagram</h2>
          {media.length === 0 ? (
            <div className="muted small">{igConfigured() ? "Nothing to show yet, or Instagram did not answer." : "Instagram is not connected yet."}</div>
          ) : (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: 12 }}>
              {media.map((m) => (
                <a key={m.id} href={m.permalink ?? "#"} target="_blank" rel="noopener noreferrer" className="stack" style={{ gap: 6 }} title="Open in Instagram">
                  {m.picture ? <img src={m.picture} alt="" loading="lazy" referrerPolicy="no-referrer" style={{ width: "100%", aspectRatio: "4 / 5", objectFit: "cover", borderRadius: 10, border: "1px solid var(--line)" }} /> : <div className="card dashed" style={{ aspectRatio: "4 / 5" }} />}
                  <div className="small">{snippet(m.caption, 60) || <span className="muted">(no caption)</span>}</div>
                  <div className="muted small">{m.timestamp ? m.timestamp.slice(0, 10) : ""}{m.media_type === "CAROUSEL_ALBUM" ? " · several photos" : m.media_type === "VIDEO" ? " · video" : ""}</div>
                </a>
              ))}
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
