-- Migration v28 — Inbox → Posts: schedule a post
--
-- A post can wait for a chosen time. The Inbox clock (migration v27, every 15 minutes) publishes it.
--   * ig_posts.status gets 'scheduled'; scheduled_at is the time, scheduled_by who chose it.
--
-- Run once in the Supabase SQL editor, after v25 and v27. Safe to run again.

do $$
begin
  if to_regclass('public.ig_posts') is null then raise exception 'Run migration_v25_ig_posts.sql first'; end if;
  if to_regclass('public.app_cron') is null then raise exception 'Run migration_v27_inbox_cron.sql first'; end if;
end $$;

alter table ig_posts add column if not exists scheduled_at timestamptz;
alter table ig_posts add column if not exists scheduled_by uuid references members(id) on delete set null;

alter table ig_posts drop constraint if exists ig_posts_status_check;
alter table ig_posts add constraint ig_posts_status_check check (status in ('draft','scheduled','publishing','published','failed'));

create index if not exists ig_posts_due on ig_posts (scheduled_at) where status = 'scheduled';
