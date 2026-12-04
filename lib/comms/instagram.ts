import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createServiceClient } from "@/lib/supabase/service";
import type { Attachment, InboundMessage } from "@/lib/comms/types";

/**
 * Instagram — the association's account, through Meta's "Instagram API with Unified Login" (the only
 * setup Meta offers apps created after autumn 2026). Meta posts every DM to /api/inbound/instagram
 * (webhook field "messages"); replies go back through graph.facebook.com with the Instagram account's id.
 * Plain fetch, no SDK. Env: IG_APP_SECRET (the Meta app's secret — signature) · IG_VERIFY_TOKEN (webhook
 * handshake) · IG_ACCESS_TOKEN (system-user token, does not expire) · IG_USER_ID (the Instagram
 * professional account's id). IG_GRAPH_HOST / IG_GRAPH_VERSION override the host and version.
 *
 * v24: Inbox → Settings → "Connect with Facebook" runs Meta's login (a configuration that also asks for the
 * linked Facebook Page — without the Page Meta does not deliver DMs). The token from that login is kept
 * encrypted in ig_connection and wins over IG_ACCESS_TOKEN. META_APP_ID / IG_LOGIN_CONFIG_ID are not secrets.
 */

const VERSION = process.env.IG_GRAPH_VERSION || "v27.0";
const HOST = process.env.IG_GRAPH_HOST || "graph.facebook.com";
const API = `https://${HOST}/${VERSION}`;

export const META_APP_ID = process.env.META_APP_ID || "1189823043539262";
/** Facebook Login for Business configuration that asks for the Instagram account AND its Facebook Page. */
export const IG_LOGIN_CONFIG_ID = process.env.IG_LOGIN_CONFIG_ID || "28919772254372244";

export function igConfigured(): boolean {
  return !!(process.env.IG_ACCESS_TOKEN && process.env.IG_USER_ID);
}

/** X-Hub-Signature-256: "sha256=<hmac-sha256(app secret, raw body)>" */
export function verifySignature(rawBody: string, header: string | null, appSecret: string): boolean {
  if (!header?.startsWith("sha256=")) return false;
  const expected = createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex");
  const given = header.slice("sha256=".length).trim();
  if (given.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(given, "hex"), Buffer.from(expected, "hex"));
}

/* ───────── webhook payload ───────── */

type IgAttachment = { type?: string; payload?: { url?: string; title?: string } };
/** A comment under one of our posts (webhook field "comments"). */
export type IgComment = { id?: string; text?: string; parent_id?: string; from?: { id?: string; username?: string }; media?: { id?: string; media_product_type?: string } };
type IgMessaging = {
  sender?: { id?: string };
  recipient?: { id?: string };
  timestamp?: number;
  message?: {
    mid?: string;
    text?: string;
    attachments?: IgAttachment[];
    is_echo?: boolean;
    is_deleted?: boolean;
    is_unsupported?: boolean;
    reply_to?: { mid?: string; story?: { url?: string; id?: string } };
  };
  read?: { mid?: string };
  reaction?: { mid?: string; action?: string; reaction?: string; emoji?: string };
};
export type IgWebhook = { object?: string; entry?: { id?: string; time?: number; messaging?: IgMessaging[]; changes?: { field?: string; value?: IgMessaging | IgComment }[] }[] };

/** Comment threads live in the same table as DMs; their external id is "c:<commenter id>". */
export const COMMENT_PREFIX = "c:";
export const isCommentThread = (externalId: string | null | undefined) => !!externalId && externalId.startsWith(COMMENT_PREFIX);

/** The comments in one webhook body (reactions, mentions and other fields are ignored). */
export function parseComments(body: IgWebhook): { comment: IgComment; at: string }[] {
  const out: { comment: IgComment; at: string }[] = [];
  if (body.object !== "instagram") return out;
  for (const entry of body.entry ?? []) {
    const t = Number(entry.time);
    const at = new Date(Number.isFinite(t) && t > 0 ? (t < 1e11 ? t * 1000 : t) : Date.now()).toISOString();
    for (const c of entry.changes ?? []) {
      if (c.field !== "comments" || !c.value) continue;
      const v = c.value as IgComment;
      if (v.id && v.from?.id) out.push({ comment: v, at });
    }
  }
  return out;
}

export type IgProfile = { name: string | null; username: string | null; profile_pic: string | null };

/** Turn one webhook body into messages for comms_upsert_inbound. Reads, reactions and deletions are skipped. */
export function parseWebhook(body: IgWebhook, ownId: string): { counterpartId: string; message: InboundMessage }[] {
  const out: { counterpartId: string; message: InboundMessage }[] = [];
  if (body.object !== "instagram") return out;
  for (const entry of body.entry ?? []) {
    // Meta sends DMs as entry.messaging[]; some setups (and the dashboard's Test button) send entry.changes[] with field "messages"
    const events: IgMessaging[] = [
      ...(entry.messaging ?? []),
      ...(entry.changes ?? []).filter((c) => c.field === "messages" && c.value).map((c) => c.value as IgMessaging),
    ];
    for (const ev of events) {
      const m = ev.message;
      if (!m?.mid || m.is_deleted) continue;
      const echo = !!m.is_echo || ev.sender?.id === ownId;
      const counterpartId = echo ? ev.recipient?.id : ev.sender?.id;
      if (!counterpartId) continue;
      const attachments: Attachment[] = (m.attachments ?? []).map((a) => ({ type: a.type ?? "file", url: a.payload?.url ?? null, name: a.payload?.title ?? null }));
      if (m.reply_to?.story?.url) attachments.unshift({ type: "story_reply", url: m.reply_to.story.url, name: "Reply to a story" });
      const text = m.text?.trim() || (m.is_unsupported ? "(message type not supported)" : null);
      const ts = Number(ev.timestamp);
      const sentAt = new Date(Number.isFinite(ts) && ts > 0 ? (ts < 1e11 ? ts * 1000 : ts) : Date.now()).toISOString();
      out.push({
        counterpartId,
        message: {
          channel: "instagram",
          external_thread_id: counterpartId,
          mailbox: null,
          counterpart_name: null,
          counterpart_handle: null,
          message: {
            external_id: m.mid,
            direction: echo ? "out" : "in",
            from_name: null,
            from_handle: echo ? "instagram" : null,
            to_handle: echo ? null : "instagram",
            text,
            attachments,
            is_echo: echo,
            sent_at: sentAt,
            raw: ev,
          },
        },
      });
    }
  }
  return out;
}

/* ───────── Graph calls ───────── */

// the token at rest: AES-256-GCM with a key made from the Meta app secret
function sealKey(): Buffer {
  return createHash("sha256").update(`minhwa-ig-token:${process.env.IG_APP_SECRET ?? ""}`).digest();
}
export function sealToken(t: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", sealKey(), iv);
  const body = Buffer.concat([c.update(t, "utf8"), c.final()]);
  return ["v1", iv.toString("base64url"), body.toString("base64url"), c.getAuthTag().toString("base64url")].join(".");
}
function openToken(sealed: string): string | null {
  try {
    const [v, iv, body, tag] = sealed.split(".");
    if (v !== "v1") return null;
    const d = createDecipheriv("aes-256-gcm", sealKey(), Buffer.from(iv, "base64url"));
    d.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([d.update(Buffer.from(body, "base64url")), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}

export type IgConnection = { username: string | null; connected_at: string };

/** When (and as which account) "Connect with Facebook" was last done. Null before that, or before migration v24. */
export async function connectionStatus(): Promise<IgConnection | null> {
  try {
    const { data } = await createServiceClient().from("ig_connection").select("username, connected_at, token_enc").eq("id", 1).maybeSingle();
    return data?.token_enc ? { username: data.username ?? null, connected_at: data.connected_at } : null;
  } catch {
    return null;
  }
}

/** Keep the token from Meta's login (replaces the one row). */
export async function saveConnection(accessToken: string, username: string | null, memberId: string | null): Promise<void> {
  const { error } = await createServiceClient().from("ig_connection").upsert({ id: 1, token_enc: sealToken(accessToken), username, connected_by: memberId, connected_at: new Date().toISOString() });
  if (error) throw new Error(/ig_connection/.test(error.message) ? "The database is not ready for this yet (migration v24 has not been run)." : error.message);
}

/** The token from "Connect with Facebook" when there is one, else IG_ACCESS_TOKEN. */
async function token(): Promise<string> {
  try {
    const { data } = await createServiceClient().from("ig_connection").select("token_enc").eq("id", 1).maybeSingle();
    const t = data?.token_enc ? openToken(data.token_enc as string) : null;
    if (t) return t;
  } catch { /* no table yet, or no service key: fall back to the env token */ }
  const t = process.env.IG_ACCESS_TOKEN;
  if (!t) throw new Error("IG_ACCESS_TOKEN is not set");
  return t;
}

/* ───────── Connect with Facebook (Meta's login for businesses) ───────── */

export function loginConfigured(): boolean {
  return !!process.env.IG_APP_SECRET && /^\d+$/.test(IG_LOGIN_CONFIG_ID);
}
export function igCallbackUrl(origin: string): string { return `${origin}/api/instagram/callback`; }

export function loginUrl(redirectUri: string, state: string): string {
  const p = new URLSearchParams({ client_id: META_APP_ID, config_id: IG_LOGIN_CONFIG_ID, redirect_uri: redirectUri, response_type: "code", state });
  return `https://www.facebook.com/dialog/oauth?${p.toString()}`;
}

/** Swap the code Meta sent back for the lasting token (server to server, with the app secret). */
export async function exchangeCode(code: string, redirectUri: string): Promise<string> {
  const p = new URLSearchParams({ client_id: META_APP_ID, client_secret: process.env.IG_APP_SECRET ?? "", redirect_uri: redirectUri, code });
  const res = await fetch(`${API}/oauth/access_token?${p.toString()}`, { cache: "no-store" });
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; error?: { message?: string } };
  if (!res.ok || !body.access_token) throw new Error(body.error?.message ? `Meta: ${body.error.message}` : `Meta token exchange → ${res.status}`);
  return body.access_token;
}

/** The Instagram accounts that were shared in the login. */
export async function assignedAccounts(accessToken: string): Promise<{ id: string; username: string | null }[]> {
  const res = await fetch(`${API}/me/assigned_instagram_accounts?fields=id,username`, { headers: { Authorization: `Bearer ${accessToken}` }, cache: "no-store" });
  const body = (await res.json().catch(() => ({}))) as { data?: { id?: string; username?: string }[]; error?: { message?: string } };
  if (!res.ok) throw new Error(body.error?.message ? `Meta: ${body.error.message}` : `Meta accounts → ${res.status}`);
  return (body.data ?? []).filter((a) => a.id).map((a) => ({ id: a.id as string, username: a.username ?? null }));
}

/** The Facebook Pages that were shared in the login (Meta needs the linked Page to deliver DMs). */
export async function assignedPages(accessToken: string): Promise<number | null> {
  try {
    const res = await fetch(`${API}/me/assigned_pages?fields=id`, { headers: { Authorization: `Bearer ${accessToken}` }, cache: "no-store" });
    if (!res.ok) return null;
    const body = (await res.json()) as { data?: unknown[] };
    return (body.data ?? []).length;
  } catch {
    return null;
  }
}

/** Name, @username and picture of an Instagram-scoped user id. Null when Meta will not tell us. */
export async function fetchProfile(igsid: string): Promise<IgProfile | null> {
  try {
    const res = await fetch(`${API}/${encodeURIComponent(igsid)}?fields=name,username,profile_pic&access_token=${encodeURIComponent(await token())}`, { cache: "no-store" });
    if (!res.ok) return null;
    const j = (await res.json()) as { name?: string; username?: string; profile_pic?: string };
    return { name: j.name ?? null, username: j.username ?? null, profile_pic: j.profile_pic ?? null };
  } catch {
    return null;
  }
}

/** Send one text DM. Returns Meta's message id (becomes the message's external_id). */
export async function sendText(igsid: string, text: string): Promise<string> {
  const userId = process.env.IG_USER_ID;
  if (!userId) throw new Error("IG_USER_ID is not set");
  const res = await fetch(`${API}/${encodeURIComponent(userId)}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await token()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ recipient: { id: igsid }, message: { text } }),
  });
  const body = (await res.json().catch(() => ({}))) as { message_id?: string; error?: { message?: string; code?: number } };
  if (!res.ok) throw new Error(body.error?.message ? `Instagram: ${body.error.message}` : `Instagram send → ${res.status}`);
  return body.message_id ?? `sent:${Date.now()}`;
}

/** Answer a comment under one of our posts (shows publicly under that comment). Returns the new comment's id. */
export async function replyToComment(commentId: string, text: string): Promise<string> {
  const res = await fetch(`${API}/${encodeURIComponent(commentId)}/replies`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await token()}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ message: text }).toString(),
  });
  const body = (await res.json().catch(() => ({}))) as { id?: string; error?: { message?: string } };
  if (!res.ok) throw new Error(body.error?.message ? `Instagram: ${body.error.message}` : `Instagram comment reply → ${res.status}`);
  return body.id ?? `sent:${Date.now()}`;
}

/** Tell Meta to send this account's events to our webhook (once after connecting; safe to repeat). */
export async function subscribeAccount(fields = "messages,comments"): Promise<boolean> {
  const userId = process.env.IG_USER_ID;
  if (!userId) throw new Error("IG_USER_ID is not set");
  const res = await fetch(`${API}/${encodeURIComponent(userId)}/subscribed_apps`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await token()}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ subscribed_fields: fields }).toString(),
  });
  const body = (await res.json().catch(() => ({}))) as { success?: boolean; error?: { message?: string } };
  if (!res.ok) throw new Error(body.error?.message ? `Instagram: ${body.error.message}` : `Instagram subscribe → ${res.status}`);
  return !!body.success;
}

/* ───────── Posts (v25): publish photos, read what is on the account ───────── */

async function graphPost(path: string, params: Record<string, string>): Promise<{ id?: string }> {
  const res = await fetch(`${API}/${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await token()}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  });
  const body = (await res.json().catch(() => ({}))) as { id?: string; error?: { message?: string; error_user_msg?: string } };
  if (!res.ok) throw new Error(`Instagram: ${body.error?.error_user_msg ?? body.error?.message ?? res.status}`);
  return body;
}

/** Instagram fetches and checks each picture after we hand over its address; wait until it says FINISHED. */
async function waitReady(containerId: string): Promise<void> {
  for (let i = 0; i < 20; i++) {
    const res = await fetch(`${API}/${encodeURIComponent(containerId)}?fields=status_code,status`, { headers: { Authorization: `Bearer ${await token()}` }, cache: "no-store" });
    const j = (await res.json().catch(() => ({}))) as { status_code?: string; status?: string };
    if (j.status_code === "FINISHED" || j.status_code === "PUBLISHED") return;
    if (j.status_code === "ERROR" || j.status_code === "EXPIRED") throw new Error(`Instagram could not use a photo${j.status ? `: ${j.status}` : ""}`);
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error("Instagram is still preparing the photos. Try Publish again in a minute.");
}

/** Publish one photo, or up to ten as a carousel. imageUrls must be public JPEG addresses. */
export async function publishPost(imageUrls: string[], caption: string): Promise<{ id: string; permalink: string | null }> {
  const userId = process.env.IG_USER_ID;
  if (!userId) throw new Error("IG_USER_ID is not set");
  if (!imageUrls.length) throw new Error("A post needs at least one photo.");
  const base = encodeURIComponent(userId);
  let creation: string | undefined;
  if (imageUrls.length === 1) {
    creation = (await graphPost(`${base}/media`, { image_url: imageUrls[0], caption })).id;
  } else {
    const children: string[] = [];
    for (const url of imageUrls.slice(0, 10)) {
      const c = (await graphPost(`${base}/media`, { image_url: url, is_carousel_item: "true" })).id;
      if (!c) throw new Error("Instagram did not take a photo.");
      await waitReady(c);
      children.push(c);
    }
    creation = (await graphPost(`${base}/media`, { media_type: "CAROUSEL", children: children.join(","), caption })).id;
  }
  if (!creation) throw new Error("Instagram did not prepare the post.");
  await waitReady(creation);
  const id = (await graphPost(`${base}/media_publish`, { creation_id: creation })).id;
  if (!id) throw new Error("Instagram did not confirm the post.");
  let permalink: string | null = null;
  try {
    const res = await fetch(`${API}/${encodeURIComponent(id)}?fields=permalink`, { headers: { Authorization: `Bearer ${await token()}` }, cache: "no-store" });
    permalink = ((await res.json()) as { permalink?: string }).permalink ?? null;
  } catch { /* the post is up; the link is only a convenience */ }
  return { id, permalink };
}

export type IgMedia = { id: string; caption: string | null; media_type: string | null; picture: string | null; permalink: string | null; timestamp: string | null };

/** The latest posts on the account, wherever they were made (app or phone). Empty when Meta will not tell us. */
export async function recentMedia(limit = 12): Promise<IgMedia[]> {
  const userId = process.env.IG_USER_ID;
  if (!userId) return [];
  try {
    const res = await fetch(`${API}/${encodeURIComponent(userId)}/media?fields=id,caption,media_type,media_url,thumbnail_url,permalink,timestamp&limit=${limit}`, { headers: { Authorization: `Bearer ${await token()}` }, cache: "no-store" });
    if (!res.ok) return [];
    const j = (await res.json()) as { data?: { id: string; caption?: string; media_type?: string; media_url?: string; thumbnail_url?: string; permalink?: string; timestamp?: string }[] };
    return (j.data ?? []).map((m) => ({ id: m.id, caption: m.caption ?? null, media_type: m.media_type ?? null, picture: (m.media_type === "VIDEO" ? m.thumbnail_url : m.media_url) ?? m.thumbnail_url ?? null, permalink: m.permalink ?? null, timestamp: m.timestamp ?? null }));
  } catch {
    return [];
  }
}
