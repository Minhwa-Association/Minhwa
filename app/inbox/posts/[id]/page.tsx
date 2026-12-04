import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient, currentMember } from "@/lib/supabase/server";
import { canUseInbox } from "@/lib/roles";
import { Notice, TopNav } from "@/app/components";
import { SubmitButton } from "@/app/SubmitButton";
import { postPhotoUrl, SHAPES, type PostRow } from "@/lib/comms/posts";
import { InboxNav } from "../../InboxNav";
import { DraftCaption } from "../DraftCaption";
import { deletePost, publishDraft, saveCaption } from "../actions";

type Q = { error?: string; ok?: string };

/** Inbox → Posts → one post written in the app: a draft to finish and publish, or a published one to look at. (v25) */
export default async function PostPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Q> }) {
  const me = await currentMember();
  if (!me) redirect("/login");
  if (!canUseInbox(me)) redirect("/");
  const { id } = await params;
  const q = await searchParams;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const supabase = await createClient();
  const { data } = await supabase.from("ig_posts").select("*").eq("id", id).maybeSingle();
  if (!data) notFound();
  const post = data as PostRow;
  const S = SHAPES[post.shape] ?? SHAPES.portrait;
  const open = post.status === "draft" || post.status === "failed";

  return (
    <main className="page wide">
      <div className="topbar">
        <div><h1>Inbox · {open ? "Draft post" : post.status === "published" ? "Published post" : "Post"}</h1><div className="muted small">{open ? "Finish the caption, then Publish. Photos are fixed; make a new post to change them." : "This post is on Instagram."}</div></div>
        <TopNav current="inbox" me={me} />
      </div>
      <div className="stack" style={{ gap: 16 }}>
        <InboxNav current="posts" />
        <div><Link href="/inbox/posts" className="small muted">← All posts</Link></div>
        <Notice error={q.error ?? (post.status === "failed" && post.error ? `Not published: ${post.error}` : undefined)} ok={q.ok} />

        <div className="card stack" style={{ padding: 18 }}>
          <div className="row" style={{ gap: 12, flexWrap: "wrap", alignItems: "flex-start" }}>
            {post.photos.map((p, i) => (
              <img key={p} src={postPhotoUrl(p)} alt={`Photo ${i + 1}`} loading="lazy" style={{ width: 200, aspectRatio: `${S.w} / ${S.h}`, objectFit: "cover", borderRadius: 10, border: "1px solid var(--line)" }} />
            ))}
          </div>
          {open ? (
            <form action={saveCaption} className="stack" style={{ gap: 10 }}>
              <input type="hidden" name="post_id" value={post.id} />
              <DraftCaption initial={post.caption} />
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <SubmitButton className="btn ink sm" pendingText="Publishing…" formAction={publishDraft}>Publish</SubmitButton>
                <SubmitButton className="btn line sm" pendingText="Saving…">Save</SubmitButton>
                <button className="btn quiet sm" formAction={deletePost} style={{ marginLeft: "auto" }}>Delete draft</button>
              </div>
            </form>
          ) : (
            <div className="stack" style={{ gap: 10 }}>
              <div style={{ whiteSpace: "pre-wrap" }}>{post.caption || <span className="muted">(no caption)</span>}</div>
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                {post.permalink && <a className="btn line sm" href={post.permalink} target="_blank" rel="noopener noreferrer">Open in Instagram</a>}
                {post.published_at && <span className="muted small">Published {post.published_at.slice(0, 10)}</span>}
                {post.status === "publishing" && <span className="muted small">Being published. Reload in a moment.</span>}
              </div>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
