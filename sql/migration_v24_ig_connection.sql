-- v24 — Instagram: the token from "Connect with Facebook" (Inbox → Settings)
-- Run once in Supabase → SQL editor. Safe to run again.
--
-- Meta's login hands the app a lasting token for the association's Instagram account (and its Facebook Page).
-- The app encrypts it (key made from the Meta app secret) and keeps it in this one row. Only the app's own
-- server key reads or writes the table: row level security is on and there are no policies.

create table if not exists ig_connection (
  id            int primary key default 1 check (id = 1),
  token_enc     text,                                   -- encrypted by the app (null = disconnected)
  username      text,                                   -- the Instagram account that was shared
  connected_by  uuid references members(id) on delete set null,
  connected_at  timestamptz not null default now()
);
alter table ig_connection enable row level security;
revoke all on ig_connection from anon, authenticated;
