/** Inbox → Posts (v25): what a post is, and the shapes Instagram likes. Safe to import from client components. */

export const POSTS_BUCKET = "ig-posts";
export const MAX_POST_PHOTOS = 10;
export const CAPTION_MAX = 2200;

export type PostShape = "portrait" | "square" | "landscape";
export const SHAPES: Record<PostShape, { label: string; w: number; h: number }> = {
  portrait: { label: "Portrait 4:5", w: 1080, h: 1350 },
  square: { label: "Square 1:1", w: 1080, h: 1080 },
  landscape: { label: "Landscape 1.91:1", w: 1080, h: 566 },
};

export type PostRow = {
  id: string;
  caption: string;
  photos: string[];
  shape: PostShape;
  status: "draft" | "scheduled" | "publishing" | "published" | "failed";
  error: string | null;
  ig_media_id: string | null;
  permalink: string | null;
  created_by: string | null;
  created_at: string;
  published_by: string | null;
  published_at: string | null;
  scheduled_at?: string | null;
  scheduled_by?: string | null;
};

/** Public address of a photo in the ig-posts bucket (Instagram fetches the picture from here). */
export function postPhotoUrl(path: string): string {
  const base = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/$/, "");
  return `${base}/storage/v1/object/public/${POSTS_BUCKET}/${path}`;
}

/** Scheduling (v28): times are chosen as Stockholm wall-clock time, in 15-minute steps. */
export const SCHEDULE_TZ = "Europe/Stockholm";
export const SCHEDULE_MIN_AHEAD_MS = 10 * 60 * 1000;

/** "2026-12-12" + "10:00" in Stockholm → the instant. null when the text is not a date and time. */
export function stockholmToDate(date: string, time: string): Date | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date ?? ""), t = /^(\d{2}):(\d{2})/.exec(time ?? "");
  if (!d || !t) return null;
  const wall = Date.UTC(+d[1], +d[2] - 1, +d[3], +t[1], +t[2]);
  if (!Number.isFinite(wall)) return null;
  // what the Stockholm clock shows at the instant `ms`, read back as if it were UTC
  const shown = (ms: number) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: SCHEDULE_TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  };
  let ms = wall - (shown(wall) - wall);
  ms = wall - (shown(ms) - ms);            // second pass settles the hour around a clock change
  return new Date(ms);
}

/** The instant as Stockholm date and time, for the form fields and for reading. */
export function stockholmParts(iso: string | Date): { date: string; time: string; text: string } {
  const at = typeof iso === "string" ? new Date(iso) : iso;
  const s = new Intl.DateTimeFormat("sv-SE", { timeZone: SCHEDULE_TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(at).replace(",", "");
  const text = new Intl.DateTimeFormat("en-GB", { timeZone: SCHEDULE_TZ, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(at).replace(",", "");
  return { date: s.slice(0, 10), time: s.slice(11, 16), text };
}
