"use server";

import { redirect } from "next/navigation";
import { createClient, currentMember } from "@/lib/supabase/server";

/** Join (v23) — what an applicant can send in. The database checks everything again. */

const s = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();

async function applicant() {
  const me = await currentMember({ applicant: true });
  if (!me) redirect("/login");
  if (me.access !== "applicant") redirect("/");
  return me;
}

function back(as: "new" | "existing", error: string): never {
  redirect(`/join?${as === "existing" ? "as=existing&" : ""}error=${encodeURIComponent(error)}`);
}

export async function sendApplication(fd: FormData) {
  await applicant();
  if (s(fd, "agree") !== "yes") back("new", "Please tick the box to join the association.");
  const supabase = await createClient();
  const { error } = await supabase.rpc("join_apply", {
    p_name: s(fd, "name"), p_email: s(fd, "email"), p_personnummer: s(fd, "personnummer"),
    p_type: s(fd, "member_type") === "supporting" ? "supporting" : "full", p_memo: s(fd, "memo"),
  });
  if (error) back("new", error.message);
  redirect("/join?ok=sent");
}

export async function sendExisting(fd: FormData) {
  await applicant();
  const supabase = await createClient();
  const { error } = await supabase.rpc("join_existing", { p_name: s(fd, "name"), p_email: s(fd, "email"), p_memo: s(fd, "memo") });
  if (error) back("existing", error.message);
  redirect("/join?ok=sent");
}
