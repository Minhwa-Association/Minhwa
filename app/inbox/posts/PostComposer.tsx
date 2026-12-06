"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { MAX_POST_PHOTOS, POSTS_BUCKET, SHAPES, type PostShape } from "@/lib/comms/posts";
import { CaptionBox } from "./CaptionBox";
import { createPost } from "./actions";

type Pic = { key: string; file: File; url: string; x: number; y: number };

/** Cut one photo to the post's shape at 1080 px wide (JPEG), keeping the part the person dragged into view. */
async function crop(p: Pic, w: number, h: number): Promise<Blob> {
  let source: ImageBitmap | HTMLImageElement;
  let iw: number, ih: number;
  try {
    const bmp = await createImageBitmap(p.file, { imageOrientation: "from-image" } as ImageBitmapOptions);
    source = bmp; iw = bmp.width; ih = bmp.height;
  } catch {
    const img = new Image();
    img.src = p.url;
    await img.decode();
    source = img; iw = img.naturalWidth; ih = img.naturalHeight;
  }
  const scale = Math.max(w / iw, h / ih);
  const sw = w / scale, sh = h / scale;
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser cannot prepare pictures");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(source, (iw - sw) * p.x, (ih - sh) * p.y, sw, sh, 0, 0, w, h);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not read a picture"))), "image/jpeg", 0.88));
}

/**
 * New post: choose up to ten photos, pick one shape for all of them (portrait 4:5 by default), drag each photo
 * to choose what shows, write the caption, then Save draft or Publish. Photos are cut and shrunk here in the
 * browser, so what you see is what Instagram gets.
 */
export function PostComposer() {
  const router = useRouter();
  const [pics, setPics] = useState<Pic[]>([]);
  const [shape, setShape] = useState<PostShape>("portrait");
  const [caption, setCaption] = useState("");
  const [busy, setBusy] = useState<null | "draft" | "publish">(null);
  const [later, setLater] = useState(false);
  const [day, setDay] = useState("");
  const [time, setTime] = useState("10:00");
  const [msg, setMsg] = useState<string | null>(null);
  const drag = useRef<{ key: string; px: number; py: number; x: number; y: number; w: number; h: number } | null>(null);
  const picsRef = useRef<Pic[]>([]);
  picsRef.current = pics;
  useEffect(() => () => { picsRef.current.forEach((p) => URL.revokeObjectURL(p.url)); }, []);

  const S = SHAPES[shape];
  const add = (files: FileList | null) => {
    if (!files) return;
    const fresh = Array.from(files).filter((f) => f.type.startsWith("image/")).map((f) => ({ key: `${Date.now()}-${Math.random().toString(36).slice(2)}`, file: f, url: URL.createObjectURL(f), x: 0.5, y: 0.5 }));
    setPics((cur) => [...cur, ...fresh].slice(0, MAX_POST_PHOTOS));
    setMsg(null);
  };
  const remove = (key: string) => setPics((cur) => cur.filter((p) => { if (p.key === key) URL.revokeObjectURL(p.url); return p.key !== key; }));
  const move = (key: string, d: -1 | 1) => setPics((cur) => {
    const i = cur.findIndex((p) => p.key === key), j = i + d;
    if (i < 0 || j < 0 || j >= cur.length) return cur;
    const next = cur.slice();
    [next[i], next[j]] = [next[j], next[i]];
    return next;
  });

  const onDown = (e: React.PointerEvent<HTMLDivElement>, p: Pic) => {
    const r = e.currentTarget.getBoundingClientRect();
    drag.current = { key: p.key, px: e.clientX, py: e.clientY, x: p.x, y: p.y, w: r.width, h: r.height };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const clamp = (v: number) => Math.min(1, Math.max(0, v));
    const x = clamp(d.x - (e.clientX - d.px) / d.w), y = clamp(d.y - (e.clientY - d.py) / d.h);
    setPics((cur) => cur.map((p) => (p.key === d.key ? { ...p, x, y } : p)));
  };
  const onUp = () => { drag.current = null; };

  async function submit(publish: boolean) {
    if (!pics.length) { setMsg("Add at least one photo."); return; }
    const schedule = publish && later ? { date: day, time } : null;
    if (publish && later && !day) { setMsg("Choose a day and a time."); return; }
    if (publish && !later && !window.confirm(`Publish this post on Instagram now?`)) return;
    setBusy(publish ? "publish" : "draft");
    setMsg(null);
    try {
      const id = crypto.randomUUID();
      const supabase = createClient();
      const bucket = supabase.storage.from(POSTS_BUCKET);
      const paths: string[] = [];
      for (let i = 0; i < pics.length; i++) {
        setMsg(`Preparing photo ${i + 1} of ${pics.length}…`);
        const blob = await crop(pics[i], S.w, S.h);
        const path = `${id}/${i + 1}.jpg`;
        const up = await bucket.upload(path, blob, { contentType: "image/jpeg", cacheControl: "31536000", upsert: false });
        if (up.error) throw new Error(/bucket/i.test(up.error.message) ? "The photo store is not ready yet (migration v25 has not been run)." : up.error.message);
        paths.push(path);
      }
      setMsg(schedule ? "Scheduling…" : publish ? "Publishing on Instagram…" : "Saving…");
      const res = await createPost({ id, caption, photos: paths, shape, publish: publish && !schedule, schedule });
      if (res.error && res.id) { router.push(`/inbox/posts/${res.id}?error=${encodeURIComponent(res.error)}`); return; }
      if (res.error) throw new Error(res.error);
      router.push(`/inbox/posts?ok=${res.ok === "published" ? "published" : res.ok === "scheduled" ? "scheduled" : "draft"}`);
      router.refresh();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Something went wrong.");
      setBusy(null);
    }
  }

  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="card stack" style={{ padding: 18 }}>
        <h2>Photos</h2>
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          <label className={`btn line sm ${busy || pics.length >= MAX_POST_PHOTOS ? "disabled" : ""}`} style={{ cursor: "pointer" }}>
            {pics.length ? "Add more" : "Choose photos"}
            <input type="file" accept="image/*" multiple style={{ display: "none" }} disabled={!!busy || pics.length >= MAX_POST_PHOTOS} onChange={(e) => { add(e.target.files); e.target.value = ""; }} />
          </label>
          <select value={shape} onChange={(e) => setShape(e.target.value as PostShape)} className="sm" aria-label="Shape" disabled={!!busy}>
            {(Object.keys(SHAPES) as PostShape[]).map((k) => <option key={k} value={k}>{SHAPES[k].label}</option>)}
          </select>
          <span className="muted small">{pics.length}/{MAX_POST_PHOTOS} · every photo is cut to {S.w}×{S.h}. Drag a photo to choose what shows.</span>
        </div>
        {pics.length > 0 && (
          <div className="row" style={{ gap: 12, flexWrap: "wrap", alignItems: "flex-start" }}>
            {pics.map((p, i) => (
              <div key={p.key} className="stack" style={{ gap: 6, width: 200 }}>
                <div onPointerDown={(e) => onDown(e, p)} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
                  style={{ width: 200, aspectRatio: `${S.w} / ${S.h}`, overflow: "hidden", borderRadius: 10, border: "1px solid var(--line)", cursor: "grab", touchAction: "none", background: "var(--bg)" }}>
                  <img src={p.url} alt={`Photo ${i + 1}`} draggable={false} style={{ width: "100%", height: "100%", objectFit: "cover", objectPosition: `${p.x * 100}% ${p.y * 100}%`, display: "block", userSelect: "none", pointerEvents: "none" }} />
                </div>
                <div className="row" style={{ gap: 4 }}>
                  <span className="muted small">{i + 1}</span>
                  <button type="button" className="btn quiet sm" onClick={() => move(p.key, -1)} disabled={i === 0 || !!busy} aria-label={`Move photo ${i + 1} earlier`}>←</button>
                  <button type="button" className="btn quiet sm" onClick={() => move(p.key, 1)} disabled={i === pics.length - 1 || !!busy} aria-label={`Move photo ${i + 1} later`}>→</button>
                  <button type="button" className="btn quiet sm" onClick={() => remove(p.key)} disabled={!!busy} style={{ marginLeft: "auto" }}>Remove</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="card stack" style={{ padding: 18 }}>
        <h2>Caption</h2>
        <CaptionBox value={caption} onChange={setCaption} disabled={!!busy} />
      </div>

      <div className="card stack" style={{ padding: 18, gap: 10 }}>
        <h2>When</h2>
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          <button type="button" className={`btn sm ${later ? "line" : "ink"}`} aria-pressed={!later} onClick={() => setLater(false)} disabled={!!busy}>Publish now</button>
          <button type="button" className={`btn sm ${later ? "ink" : "line"}`} aria-pressed={later} onClick={() => setLater(true)} disabled={!!busy}>Schedule</button>
        </div>
        {later && (
          <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <input type="date" className="sm" value={day} onChange={(e) => setDay(e.target.value)} aria-label="Day" disabled={!!busy} />
            <input type="time" className="sm" step={900} value={time} onChange={(e) => setTime(e.target.value)} aria-label="Time" disabled={!!busy} />
            <span className="muted small">Stockholm time. It goes out within 15 minutes after.</span>
          </div>
        )}
      </div>

      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <button type="button" className="btn ink sm" onClick={() => void submit(true)} disabled={!!busy || !pics.length}>{busy === "publish" ? (later ? "Scheduling…" : "Publishing…") : later ? "Schedule" : "Publish"}</button>
        <button type="button" className="btn line sm" onClick={() => void submit(false)} disabled={!!busy || !pics.length}>{busy === "draft" ? "Saving…" : "Save draft"}</button>
        {msg && <span className={`small ${busy ? "muted" : "err-text"}`} role="status">{msg}</span>}
      </div>
    </div>
  );
}
