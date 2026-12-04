import crypto from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { currentMember } from "@/lib/supabase/server";
import { hasRole } from "@/lib/roles";
import { requestOrigin } from "@/lib/drive";
import { igCallbackUrl, loginConfigured, loginUrl } from "@/lib/comms/instagram";

/** Inbox → Settings → "Connect with Facebook": off to Meta's login (Admin or Manager). */
export async function GET(req: NextRequest) {
  const origin = requestOrigin(req);
  const me = await currentMember();
  if (!me || !(hasRole(me, "admin") || hasRole(me, "manager"))) return NextResponse.redirect(new URL("/", origin));
  if (!loginConfigured()) {
    const settings = new URL("/inbox/settings", origin);
    settings.searchParams.set("error", "Meta login is not set up yet (IG_APP_SECRET or the login configuration is missing).");
    return NextResponse.redirect(settings);
  }
  const state = crypto.randomBytes(16).toString("hex");
  const res = NextResponse.redirect(loginUrl(igCallbackUrl(origin), state));
  res.cookies.set("ig_state", state, { httpOnly: true, sameSite: "lax", secure: origin.startsWith("https:"), path: "/api/instagram", maxAge: 900 });
  return res;
}
