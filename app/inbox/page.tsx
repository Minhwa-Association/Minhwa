import { redirect } from "next/navigation";

/** The Inbox opens on Messages; what the old Overview showed is the "Today" line there. */
export default function InboxIndex() {
  redirect("/inbox/messages");
}
