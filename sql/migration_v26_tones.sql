-- v26 — Inbox: three tones for AI drafts (posts · Instagram replies · e-mail replies)
-- Run once in Supabase → SQL editor (after v19). Safe to run again.
--
-- Each tone is a description plus example texts, written by Admin / Manager in Inbox → Settings and added to
-- every AI draft of that kind. Empty = neutral default. (Instagram comments need no new table: they are kept
-- as Instagram threads whose external id starts with "c:".)

alter table settings add column if not exists tone_posts           text;
alter table settings add column if not exists tone_posts_examples  text;
alter table settings add column if not exists tone_ig              text;
alter table settings add column if not exists tone_ig_examples     text;
alter table settings add column if not exists tone_email           text;
alter table settings add column if not exists tone_email_examples  text;

create or replace function set_inbox_tones(p jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not (my_roles() && array['admin','manager']) then raise exception 'Admin or Manager only'; end if;
  update settings
     set tone_posts = nullif(trim(p->>'tone_posts'), ''),           tone_posts_examples = nullif(trim(p->>'tone_posts_examples'), ''),
         tone_ig    = nullif(trim(p->>'tone_ig'), ''),              tone_ig_examples    = nullif(trim(p->>'tone_ig_examples'), ''),
         tone_email = nullif(trim(p->>'tone_email'), ''),           tone_email_examples = nullif(trim(p->>'tone_email_examples'), '')
   where id = 1;
end $$;
