import { NextResponse, type NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import { currentMember } from "@/lib/supabase/server";
import { hasRole } from "@/lib/roles";
import { requestOrigin } from "@/lib/drive";
import { assignedAccounts, assignedPages, exchangeCode, igCallbackUrl, saveConnection, subscribeAccount } from "@/lib/comms/instagram";

/** Meta sends the admin back here after the login: keep the token (encrypted), turn on DM delivery, back to Settings. */
export async function GET(req: NextRequest) {
  const origin = requestOrigin(req);
  const me = await currentMember();
  if (!me || !(hasRole(me, "admin") || hasRole(me, "manager"))) return NextResponse.redirect(new URL("/", origin));
  const settings = new URL("/inbox/settings", origin);
  const back = (key: "ok" | "error", value: string) => {
    settings.searchParams.set(key, value);
    const res = NextResponse.redirect(settings);
    res.cookies.set("ig_state", "", { path: "/api/instagram", maxAge: 0 });
    return res;
  };

  const q = req.nextUrl.searchParams;
  if (q.get("error")) return back("error", q.get("error") === "access_denied" ? "Instagram was not connected: access was not allowed." : `Meta said: ${q.get("error_description") ?? q.get("error")}`);
  const code = q.get("code");
  const state = q.get("state");
  if (!code || !state || state !== req.cookies.get("ig_state")?.value) return back("error", "The Meta login timed out or came from somewhere else. Tap Connect with Facebook again.");

  try {
    const accessToken = await exchangeCode(code, igCallbackUrl(origin));
    const accounts = await assignedAccounts(accessToken);
    const own = accounts.find((a) => a.id === process.env.IG_USER_ID);
    if (!own) throw new Error(accounts.length ? `The login shared ${accounts.map((a) => "@" + (a.username ?? a.id)).join(", ")}, not the association's Instagram account. Connect again and select it.` : "No Instagram account was shared. Connect again and select the association's Instagram account.");
    const pages = await assignedPages(accessToken);
    await saveConnection(accessToken, own.username, me.id);
    let delivery = false;
    try { delivery = await subscribeAccount("messages"); } catch (e) { console.error(`[instagram] subscribe after connect: ${e instanceof Error ? e.message : e}`); }
    console.log("instagram connect", JSON.stringify({ account: own.username, pages, delivery }));
    revalidatePath("/inbox/settings");
    if (pages === 0) return back("error", "Connected, but no Facebook Page was shared. Meta needs the Page to deliver DMs: connect again and select the Page too.");
    return back("ok", delivery ? "ig_connected" : "ig_connected_nosub");
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`[instagram] connect: ${msg}`);
    return back("error", msg);
  }
}
