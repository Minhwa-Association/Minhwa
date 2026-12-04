-- v25 — Inbox → Posts: write an Instagram post in the app and publish it
-- Run once in Supabase → SQL editor (after v19 and v24). Safe to run again.
--
--   * ig_posts — one row per post written in the app: caption, photos (paths in the bucket), shape, status.
--     Posts made in the Instagram app itself are not stored here; the Posts page reads them from Instagram.
--   * Storage bucket "ig-posts": public to read (Instagram fetches the JPEGs from their public address, and
--     they are published anyway), written only by people with inbox access. The browser crops every photo to
--     the chosen shape at 1080 px wide before uploading.

do $$
begin
  if to_regclass('public.comms_threads') is null then raise exception 'Run migration_v19_inbox.sql first'; end if;
end $$;

create table if not exists ig_posts (
  id            uuid primary key default gen_random_uuid(),
  caption       text not null default '',
  photos        text[] not null default '{}' check (cardinality(photos) <= 10),
  shape         text not null default 'portrait' check (shape in ('portrait','square','landscape')),
  status        text not null default 'draft' check (status in ('draft','publishing','published','failed')),
  error         text,
  ig_media_id   text,
  permalink     text,
  created_by    uuid references members(id) on delete set null,
  created_at    timestamptz not null default now(),
  published_by  uuid references members(id) on delete set null,
  published_at  timestamptz
);
create index if not exists ig_posts_order on ig_posts (status, created_at desc);

alter table ig_posts enable row level security;
drop policy if exists ig_posts_inbox on ig_posts;
create policy ig_posts_inbox on ig_posts for all using (can_use_inbox()) with check (can_use_inbox());

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('ig-posts', 'ig-posts', true, 8388608, array['image/jpeg'])
on conflict (id) do update
  set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "ig posts: anyone can view" on storage.objects;
create policy "ig posts: anyone can view" on storage.objects
  for select using (bucket_id = 'ig-posts');

drop policy if exists "ig posts: inbox uploads" on storage.objects;
create policy "ig posts: inbox uploads" on storage.objects
  for insert to authenticated with check (bucket_id = 'ig-posts' and public.can_use_inbox());

drop policy if exists "ig posts: inbox removes" on storage.objects;
create policy "ig posts: inbox removes" on storage.objects
  for delete to authenticated using (bucket_id = 'ig-posts' and public.can_use_inbox());
