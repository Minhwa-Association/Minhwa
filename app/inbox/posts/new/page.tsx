import Link from "next/link";
import { redirect } from "next/navigation";
import { currentMember } from "@/lib/supabase/server";
import { canUseInbox } from "@/lib/roles";
import { TopNav } from "@/app/components";
import { InboxNav } from "../../InboxNav";
import { PostComposer } from "../PostComposer";

/** Inbox → Posts → New post. (v25) */
export default async function NewPostPage() {
  const me = await currentMember();
  if (!me) redirect("/login");
  if (!canUseInbox(me)) redirect("/");
  return (
    <main className="page wide">
      <div className="topbar">
        <div><h1>Inbox · New post</h1><div className="muted small">Photos are shaped for Instagram here. Nothing is posted until you press Publish.</div></div>
        <TopNav current="inbox" me={me} />
      </div>
      <div className="stack" style={{ gap: 16 }}>
        <InboxNav current="posts" />
        <div><Link href="/inbox/posts" className="small muted">← All posts</Link></div>
        <PostComposer />
      </div>
    </main>
  );
}
