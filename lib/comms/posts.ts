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
  status: "draft" | "publishing" | "published" | "failed";
  error: string | null;
  ig_media_id: string | null;
  permalink: string | null;
  created_by: string | null;
  created_at: string;
  published_by: string | null;
  published_at: string | null;
};

/** Public address of a photo in the ig-posts bucket (Instagram fetches the picture from here). */
export function postPhotoUrl(path: string): string {
  const base = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/$/, "");
  return `${base}/storage/v1/object/public/${POSTS_BUCKET}/${path}`;
}
