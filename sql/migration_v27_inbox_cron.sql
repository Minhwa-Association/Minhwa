-- Migration v27 — Inbox clock: a reminder mail before an Instagram DM can no longer be answered
--
-- Instagram lets us answer a direct message only within 24 hours of their last message. The Inbox already
-- marks such a conversation red when under 3 hours are left; this adds a mail, so nobody has to be looking.
--
--   * comms_threads.reminded_for — the last_in_at a reminder was already sent for (one mail per message).
--   * app_cron                   — one row with a random token. The database's own clock (pg_cron) calls
--                                  the app every 15 minutes and shows this token; the app compares it with
--                                  the same row. Nobody has to copy a secret anywhere.
--   * job "minhwa-inbox-tick"    — POST https://app.minhwa.org/api/cron/inbox every 15 minutes.
--
-- Run once in the Supabase SQL editor. Safe to run again.

alter table comms_threads add column if not exists reminded_for timestamptz;

create table if not exists app_cron (
  id    int primary key default 1 check (id = 1),
  token text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
);
alter table app_cron enable row level security;   -- no policies: only the app's own key and the database read it
insert into app_cron (id) values (1) on conflict (id) do nothing;

create extension if not exists pg_cron;
create extension if not exists pg_net;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'minhwa-inbox-tick') then
    perform cron.unschedule('minhwa-inbox-tick');
  end if;
  perform cron.schedule(
    'minhwa-inbox-tick',
    '*/15 * * * *',
    $job$
      select net.http_post(
        url := 'https://app.minhwa.org/api/cron/inbox',
        body := '{}'::jsonb,
        headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-token', (select token from public.app_cron where id = 1)),
        timeout_milliseconds := 10000
      );
    $job$
  );
end $$;
