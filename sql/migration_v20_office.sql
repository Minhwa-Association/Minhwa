-- Migration v20 — Office: the member register (2026-11-27)
-- Run once in Supabase SQL Editor (after v19.5). Safe to run again.
--
-- What this adds
--   * The Office tab (Admin · Manager). First desk: Members.
--   * member_details — what the office keeps about a member (type, dates, language, note …). Kept apart
--     from members, because every logged-in member can read the members table (names on the roster).
--   * member_ids — the personal identity number (personnummer). Nobody reads this table directly:
--     Admin and Treasurer open one number at a time through member_id_reveal(), and every look is
--     written to member_id_views. The Manager sees only "ok / needs check / none".
--   * memberships — one row per paid year (starts_on … ends_on). Old years come from the bank statement
--     (the last membership Swish), new ones from the app (v21).
--   * web_import_rows — a waiting table for the list pasted from minhwa.org. A pasted row does nothing
--     until an Admin has decided it (link to a member / create / skip) and pressed Apply. The identity
--     number is wiped from the waiting row the moment it is applied.
--   * settings: fee_full_sek (300) · fee_supporting_sek (120) · membership_months (12).

do $$
begin
  if to_regclass('public.comms_threads') is null then
    raise exception 'Run migration_v19_inbox.sql first';
  end if;
end $$;

-- ───────────────────────── 1. access ─────────────────────────
create or replace function can_use_office() returns boolean
language sql stable security definer set search_path = public as $$
  select my_roles() && array['admin','manager'];
$$;

create or replace function can_see_member_ids() returns boolean
language sql stable security definer set search_path = public as $$
  select my_roles() && array['admin','treasurer'];
$$;

create or replace function office_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select 'admin' = any(my_roles());
$$;

-- ───────────────────────── 2. settings ─────────────────────────
alter table settings add column if not exists fee_full_sek        int not null default 300 check (fee_full_sek between 0 and 100000);
alter table settings add column if not exists fee_supporting_sek  int not null default 120 check (fee_supporting_sek between 0 and 100000);
alter table settings add column if not exists membership_months   int not null default 12  check (membership_months between 1 and 36);

-- ───────────────────────── 3. tables ─────────────────────────
create table if not exists member_details (
  member_id    uuid primary key references members(id) on delete cascade,
  member_type  text not null default 'full' check (member_type in ('full','supporting')),
  applied_on   date,                                  -- applied on minhwa.org
  joined_on    date,                                  -- approved on minhwa.org (for members from before 2026-03 this is the day the new site opened)
  language     text check (language in ('sv','en','ko')),
  board        boolean not null default false,        -- sits on the board
  left_on      date,
  web_email    text,                                  -- the address of their minhwa.org account (may repeat)
  web_status   text,                                  -- status on minhwa.org when imported
  note         text,
  updated_by   uuid references members(id) on delete set null,
  updated_at   timestamptz not null default now()
);

create table if not exists member_ids (
  member_id     uuid primary key references members(id) on delete cascade,
  personnummer  text,                                 -- digits only: 12 (YYYYMMDDNNNN) or, when the century is unknown, 10
  needs_check   text check (needs_check in ('missing','century','checksum','duplicate')),
  updated_by    uuid references members(id) on delete set null,
  updated_at    timestamptz not null default now()
);

create table if not exists member_id_views (
  id         bigint generated always as identity primary key,
  member_id  uuid not null references members(id) on delete cascade,
  viewed_by  uuid references members(id) on delete set null,
  viewed_at  timestamptz not null default now()
);
create index if not exists member_id_views_member on member_id_views (member_id, viewed_at desc);

create table if not exists memberships (
  id           uuid primary key default gen_random_uuid(),
  member_id    uuid not null references members(id) on delete cascade,
  member_type  text not null default 'full' check (member_type in ('full','supporting')),
  starts_on    date not null,
  ends_on      date not null,
  fee_sek      int,
  payment_id   uuid references payments(id) on delete set null,            -- paid in the app (v21)
  bank_tx_id   uuid references bank_transactions(id) on delete set null,   -- an old Swish found on the statement
  source       text not null default 'manual' check (source in ('bank','app','manual')),
  note         text,
  created_by   uuid references members(id) on delete set null,
  created_at   timestamptz not null default now(),
  check (ends_on > starts_on)
);
create index if not exists memberships_member on memberships (member_id, ends_on desc);
create unique index if not exists memberships_bank_tx_unique on memberships (bank_tx_id) where bank_tx_id is not null;
create unique index if not exists memberships_payment_unique on memberships (payment_id) where payment_id is not null;

create table if not exists web_import_rows (
  id                  uuid primary key default gen_random_uuid(),
  line                int not null,
  member_type         text not null default 'full' check (member_type in ('full','supporting')),
  name                text not null,
  email               text,
  phone               text,
  personnummer        text,                            -- wiped when the row is applied
  web_status          text,
  applied_on          date,
  approved_on         date,
  suggested_member_id uuid references members(id) on delete set null,
  match_reason        text check (match_reason in ('phone','email','name')),
  flags               text[] not null default '{}',    -- no_phone · id_missing · id_century · id_checksum · id_duplicate · email_shared · rejected · name_only
  decision            text not null default 'pending' check (decision in ('pending','link','create','skip')),
  member_id           uuid references members(id) on delete set null,      -- link target, or the member created
  result              text,                            -- what Apply did, or why it could not
  applied_at          timestamptz,
  created_by          uuid references members(id) on delete set null,
  created_at          timestamptz not null default now()
);
create index if not exists web_import_rows_open on web_import_rows (applied_at, line);

-- ───────────────────────── 4. row-level security ─────────────────────────
alter table member_details   enable row level security;
alter table member_ids       enable row level security;
alter table member_id_views  enable row level security;
alter table memberships      enable row level security;
alter table web_import_rows  enable row level security;

drop policy if exists member_details_read on member_details;
create policy member_details_read on member_details for select using (can_use_office() or member_id = current_member_id());
drop policy if exists memberships_read on memberships;
create policy memberships_read on memberships for select using (can_use_office() or can_use_payments() or member_id = current_member_id());
drop policy if exists member_id_views_read on member_id_views;
create policy member_id_views_read on member_id_views for select using (can_see_member_ids());
-- member_ids and web_import_rows: no policy at all — read and written only through the functions below.

-- ───────────────────────── 5. identity-number helpers ─────────────────────────
create or replace function pn_luhn_ok(d text) returns boolean
language sql immutable as $$
  select d ~ '^\d{10}$' and (
    select sum(case when x > 9 then x - 9 else x end) % 10 = 0
      from (select substr(d, i, 1)::int * (case when i % 2 = 1 then 2 else 1 end) as x from generate_series(1, 10) i) s);
$$;

-- digits only, or null when there is nothing
create or replace function pn_digits(p text) returns text
language sql immutable as $$
  select nullif(regexp_replace(coalesce(p, ''), '\D', '', 'g'), '');
$$;

-- null = fine · 'missing' · 'century' (10 digits, valid) · 'checksum'
create or replace function pn_check(p text) returns text
language sql immutable as $$
  select case
    when d is null then 'missing'
    when length(d) = 12 and pn_luhn_ok(right(d, 10)) then null
    when length(d) = 10 and pn_luhn_ok(d) then 'century'
    else 'checksum' end
  from (select pn_digits(p) d) x;
$$;

-- ───────────────────────── 6. paste → suggestions ─────────────────────────
-- p_rows: [{ name, email, phone, personnummer, status, applied_on, approved_on }]  (dates as YYYY-MM-DD or null)
-- Replaces whatever was still waiting (rows not applied yet). Nothing reaches members here.
create or replace function office_import_paste(p_rows jsonb, p_type text default 'full') returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  r        jsonb;
  v_line   int := 0;
  v_name   text; v_email text; v_phone text; v_pn text; v_status text;
  v_member uuid; v_reason text; v_flags text[]; v_decision text; v_n int;
  v_check  text;
begin
  if not office_admin() then raise exception 'Admin only'; end if;
  if p_type not in ('full','supporting') then raise exception 'Unknown member type'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then raise exception 'Nothing to read in what was pasted'; end if;
  if jsonb_array_length(p_rows) > 500 then raise exception 'Too many rows at once (500 at most)'; end if;

  delete from web_import_rows where applied_at is null;

  for r in select * from jsonb_array_elements(p_rows) loop
    v_line   := v_line + 1;
    v_name   := left(trim(regexp_replace(coalesce(r->>'name', ''), '\s+', ' ', 'g')), 120);
    v_email  := nullif(lower(trim(coalesce(r->>'email', ''))), '');
    v_phone  := case when pn_digits(r->>'phone') is null then null else norm_phone(r->>'phone') end;
    v_pn     := pn_digits(r->>'personnummer');
    v_status := nullif(trim(coalesce(r->>'status', '')), '');
    if v_name = '' then continue; end if;
    if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then v_email := null; end if;

    v_member := null; v_reason := null; v_flags := '{}';
    if v_phone is not null then
      select id into v_member from members where phone = v_phone;
      if v_member is not null then v_reason := 'phone'; end if;
    else
      v_flags := array_append(v_flags, 'no_phone');
    end if;
    if v_member is null and v_email is not null then
      select count(*), min(m.id::text)::uuid into v_n, v_member
        from members m left join member_details d on d.member_id = m.id
       where lower(m.email) = v_email or v_email = any(select lower(e) from unnest(m.extra_emails) e) or lower(d.web_email) = v_email;
      if v_n = 1 then v_reason := 'email'; else v_member := null; end if;
    end if;
    if v_member is null then
      select count(*), min(id::text)::uuid into v_n, v_member from members where names_match(name, v_name);
      if v_n = 1 then v_reason := 'name'; v_flags := array_append(v_flags, 'name_only'); else v_member := null; end if;
    end if;

    v_check := pn_check(v_pn);
    if v_check is not null then v_flags := array_append(v_flags, 'id_' || v_check); end if;
    if lower(coalesce(v_status, '')) = 'rejected' then v_flags := array_append(v_flags, 'rejected'); end if;

    v_decision := case
      when 'rejected' = any(v_flags) then 'skip'
      when v_reason in ('phone','email') then 'link'
      when v_reason = 'name' then 'pending'
      else 'create' end;

    insert into web_import_rows (line, member_type, name, email, phone, personnummer, web_status, applied_on, approved_on,
                                 suggested_member_id, match_reason, flags, decision, member_id, created_by)
    values (v_line, p_type, v_name, v_email, v_phone, v_pn, v_status,
            nullif(r->>'applied_on', '')::date, nullif(r->>'approved_on', '')::date,
            v_member, v_reason, v_flags, v_decision, case when v_decision = 'link' then v_member end, current_member_id());
  end loop;

  -- the same identity number on several rows, or already on another member: a person decides
  update web_import_rows w set flags = array_append(w.flags, 'id_duplicate'), decision = case when w.decision = 'skip' then 'skip' else 'pending' end
   where w.applied_at is null and w.personnummer is not null
     and (exists (select 1 from web_import_rows o where o.applied_at is null and o.id <> w.id and right(o.personnummer, 10) = right(w.personnummer, 10))
       or exists (select 1 from member_ids i where right(i.personnummer, 10) = right(w.personnummer, 10) and i.member_id is distinct from w.suggested_member_id));
  -- the same address on several rows: only one of them can carry it as the login contact
  update web_import_rows w set flags = array_append(w.flags, 'email_shared')
   where w.applied_at is null and w.email is not null
     and exists (select 1 from web_import_rows o where o.applied_at is null and o.id <> w.id and o.email = w.email);
  -- two rows pointing at the same member: a person decides
  update web_import_rows w set decision = 'pending'
   where w.applied_at is null and w.decision = 'link'
     and exists (select 1 from web_import_rows o where o.applied_at is null and o.id <> w.id and o.member_id = w.member_id);

  return (select jsonb_build_object('rows', count(*),
                                    'link', count(*) filter (where decision = 'link'),
                                    'create', count(*) filter (where decision = 'create'),
                                    'pending', count(*) filter (where decision = 'pending'),
                                    'skip', count(*) filter (where decision = 'skip'))
            from web_import_rows where applied_at is null);
end $$;

-- the waiting rows, without the identity number itself
create or replace function office_import_rows()
returns table (id uuid, line int, member_type text, name text, email text, phone text, has_id boolean, web_status text,
               applied_on date, approved_on date, suggested_member_id uuid, match_reason text, flags text[],
               decision text, member_id uuid, result text, applied_at timestamptz)
language sql stable security definer set search_path = public as $$
  select w.id, w.line, w.member_type, w.name, w.email, w.phone, w.personnummer is not null, w.web_status,
         w.applied_on, w.approved_on, w.suggested_member_id, w.match_reason, w.flags, w.decision, w.member_id, w.result, w.applied_at
    from web_import_rows w
   where office_admin() and (w.applied_at is null or w.applied_at > now() - interval '1 day')
   order by w.applied_at nulls first, w.line;
$$;

create or replace function office_import_decide(p_row uuid, p_decision text, p_member uuid default null, p_name text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not office_admin() then raise exception 'Admin only'; end if;
  if p_decision not in ('pending','link','create','skip') then raise exception 'Unknown choice'; end if;
  if p_decision = 'link' and p_member is null then raise exception 'Pick the member to link to'; end if;
  update web_import_rows
     set decision  = p_decision,
         member_id = case when p_decision = 'link' then p_member end,
         name      = coalesce(nullif(left(trim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')), 120), ''), name),
         result    = null
   where id = p_row and applied_at is null;
  if not found then raise exception 'That row is no longer waiting'; end if;
end $$;

-- Apply every decided row (link / create / skip). Rows still "pending" stay where they are.
create or replace function office_import_apply() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  w         web_import_rows;
  v_member  uuid;
  v_check   text;
  v_linked  int := 0; v_created int := 0; v_failed int := 0;
  v_seen    uuid[] := '{}';
begin
  if not office_admin() then raise exception 'Admin only'; end if;
  for w in select * from web_import_rows where applied_at is null and decision in ('link','create') order by line loop
    begin
      if w.decision = 'link' then
        v_member := w.member_id;
        if not exists (select 1 from members where id = v_member) then raise exception 'The member to link to is gone'; end if;
        if v_member = any(v_seen) then raise exception 'Another row is already linked to this member'; end if;
        update members m
           set phone = coalesce(m.phone, case when w.phone is not null and not exists (select 1 from members x where x.phone = w.phone) then w.phone end),
               email = coalesce(m.email, case when w.email is not null and not exists (select 1 from members x where lower(x.email) = w.email) then w.email end)
         where m.id = v_member;
      else
        if w.phone is not null and exists (select 1 from members where phone = w.phone) then
          raise exception 'A member with this phone number already exists — link instead';
        end if;
        insert into members (name, phone, email)
        values (w.name, w.phone, case when w.email is not null and not exists (select 1 from members x where lower(x.email) = w.email) then w.email end)
        returning id into v_member;
      end if;

      insert into member_details (member_id, member_type, applied_on, joined_on, web_email, web_status, updated_by)
      values (v_member, w.member_type, w.applied_on, w.approved_on, w.email, w.web_status, current_member_id())
      on conflict (member_id) do update set
        member_type = excluded.member_type,
        applied_on  = coalesce(excluded.applied_on, member_details.applied_on),
        joined_on   = coalesce(excluded.joined_on, member_details.joined_on),
        web_email   = coalesce(excluded.web_email, member_details.web_email),
        web_status  = coalesce(excluded.web_status, member_details.web_status),
        updated_by  = excluded.updated_by, updated_at = now();

      v_check := pn_check(w.personnummer);
      if w.personnummer is not null and exists (select 1 from member_ids i where i.member_id <> v_member and right(i.personnummer, 10) = right(w.personnummer, 10)) then
        v_check := 'duplicate';
      end if;
      insert into member_ids (member_id, personnummer, needs_check, updated_by)
      values (v_member, w.personnummer, v_check, current_member_id())
      on conflict (member_id) do update set
        personnummer = coalesce(excluded.personnummer, member_ids.personnummer),
        needs_check  = case when excluded.personnummer is null and member_ids.personnummer is not null then member_ids.needs_check else excluded.needs_check end,
        updated_by   = excluded.updated_by, updated_at = now();

      update web_import_rows set applied_at = now(), member_id = v_member, personnummer = null,
             result = case when w.decision = 'link' then 'linked' else 'created' end
       where id = w.id;
      if w.decision = 'link' then v_linked := v_linked + 1; else v_created := v_created + 1; end if;
      v_seen := v_seen || v_member;
    exception when others then
      update web_import_rows set result = left(sqlerrm, 200), decision = 'pending' where id = w.id;
      v_failed := v_failed + 1;
    end;
  end loop;
  -- skipped rows are finished too: keep the line as a receipt, drop the identity number
  update web_import_rows set applied_at = now(), personnummer = null, result = 'skipped' where applied_at is null and decision = 'skip';
  -- old applied rows are only a short receipt
  delete from web_import_rows where applied_at < now() - interval '30 days';
  return jsonb_build_object('linked', v_linked, 'created', v_created, 'failed', v_failed,
                            'waiting', (select count(*) from web_import_rows where applied_at is null));
end $$;

-- throw the waiting rows away (identity numbers with them)
create or replace function office_import_clear() returns void
language plpgsql security definer set search_path = public as $$
begin
  if not office_admin() then raise exception 'Admin only'; end if;
  delete from web_import_rows where applied_at is null;
end $$;

-- ───────────────────────── 7. the register ─────────────────────────
-- period_state: none · expired · ending (30 days or less) · active       id_state: ok · none · missing · century · checksum · duplicate
create or replace function office_members()
returns table (id uuid, name text, phone text, email text, roles text[], active boolean, logged_in boolean,
               member_type text, applied_on date, joined_on date, language text, board boolean, left_on date,
               web_email text, web_status text, note text, in_register boolean,
               period_start date, period_end date, period_state text, id_state text)
language sql stable security definer set search_path = public as $$
  select m.id, m.name, m.phone, m.email, m.roles, m.active, m.auth_id is not null,
         coalesce(d.member_type, 'full'), d.applied_on, d.joined_on, d.language, coalesce(d.board, false), d.left_on,
         d.web_email, d.web_status, d.note, d.member_id is not null,
         p.starts_on, p.ends_on,
         case when p.ends_on is null then 'none'
              when p.ends_on < current_date then 'expired'
              when p.ends_on <= current_date + 30 then 'ending'
              else 'active' end,
         case when i.member_id is null then 'none' else coalesce(i.needs_check, 'ok') end
    from members m
    left join member_details d on d.member_id = m.id
    left join member_ids i on i.member_id = m.id
    left join lateral (select s.starts_on, s.ends_on from memberships s where s.member_id = m.id order by s.ends_on desc limit 1) p on true
   where can_use_office()
   order by lower(m.name);
$$;

-- Office saves a member's details. Name · phone · e-mail change only when an Admin saves.
create or replace function office_member_save(p_member uuid, p_name text, p_phone text, p_email text, p_type text, p_language text,
                                              p_board boolean, p_joined_on date, p_left_on date, p_note text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_phone text := case when pn_digits(p_phone) is null then null else norm_phone(p_phone) end;
  v_email text := nullif(lower(trim(coalesce(p_email, ''))), '');
  v_name  text := left(trim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')), 120);
begin
  if not can_use_office() then raise exception 'Office only'; end if;
  if p_type not in ('full','supporting') then raise exception 'Unknown member type'; end if;
  if nullif(p_language, '') is not null and p_language not in ('sv','en','ko') then raise exception 'Unknown language'; end if;
  if office_admin() then
    if v_name = '' then raise exception 'A name is needed'; end if;
    if v_phone is not null and length(v_phone) < 8 then raise exception 'Phone number looks wrong'; end if;
    if v_phone is not null and exists (select 1 from members where phone = v_phone and id <> p_member) then raise exception 'Another member already has this phone number'; end if;
    if v_email is not null and exists (select 1 from members where lower(email) = v_email and id <> p_member) then raise exception 'Another member already has this e-mail address'; end if;
    update members set name = v_name, phone = v_phone, email = v_email where id = p_member;
    if not found then raise exception 'No such member'; end if;
  end if;
  insert into member_details (member_id, member_type, language, board, joined_on, left_on, note, updated_by)
  values (p_member, p_type, nullif(p_language, ''), coalesce(p_board, false), p_joined_on, p_left_on, nullif(trim(coalesce(p_note, '')), ''), current_member_id())
  on conflict (member_id) do update set
    member_type = excluded.member_type, language = excluded.language, board = excluded.board,
    joined_on = excluded.joined_on, left_on = excluded.left_on, note = excluded.note,
    updated_by = excluded.updated_by, updated_at = now();
end $$;

-- ───────────────────────── 8. identity number: one at a time, every look logged ─────────────────────────
create or replace function member_id_reveal(p_member uuid) returns text
language plpgsql security definer set search_path = public as $$
declare v text;
begin
  if not can_see_member_ids() then raise exception 'Admin or Treasurer only'; end if;
  select personnummer into v from member_ids where member_id = p_member;
  insert into member_id_views (member_id, viewed_by) values (p_member, current_member_id());
  return v;
end $$;

-- set or correct the number (empty = remove it)
create or replace function member_id_set(p_member uuid, p_personnummer text) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_d     text := pn_digits(p_personnummer);
  v_check text := pn_check(p_personnummer);
begin
  if not can_see_member_ids() then raise exception 'Admin or Treasurer only'; end if;
  if not exists (select 1 from members where id = p_member) then raise exception 'No such member'; end if;
  if v_check = 'checksum' then raise exception 'That number does not add up — check the digits (12 digits, YYYYMMDDNNNN)'; end if;
  if v_d is not null and exists (select 1 from member_ids i where i.member_id <> p_member and right(i.personnummer, 10) = right(v_d, 10)) then
    v_check := 'duplicate';
  end if;
  insert into member_ids (member_id, personnummer, needs_check, updated_by)
  values (p_member, v_d, v_check, current_member_id())
  on conflict (member_id) do update set personnummer = excluded.personnummer, needs_check = excluded.needs_check,
                                        updated_by = excluded.updated_by, updated_at = now();
  return coalesce(v_check, 'ok');
end $$;

-- ───────────────────────── 9. membership periods ─────────────────────────
-- For every member: the latest incoming bank line that looks like their membership fee and is not used yet.
-- strength: 'note' (the bank note or the category says membership) · 'amount' (only the amount fits)
create or replace function membership_suggest_from_bank()
returns table (member_id uuid, member_name text, member_type text, tx_id uuid, booked_on date, amount_sek numeric,
               counterparty text, own_notes text, strength text)
language sql stable security definer set search_path = public as $$
  select distinct on (m.id)
         m.id, m.name, coalesce(d.member_type, 'full'), t.id, t.booked_on, t.amount_sek, t.counterparty, t.own_notes,
         case when t.own_notes ilike '%member%' or t.category_code = 'membership' then 'note' else 'amount' end
    from members m
    left join member_details d on d.member_id = m.id
    cross join settings s
    join bank_transactions t
      on t.amount_sek > 0
     and t.status <> 'ignored'
     and (t.own_notes ilike '%member%' or t.category_code = 'membership'
          or (t.payment_id is null and t.amount_sek in (s.fee_full_sek, s.fee_supporting_sek)))
     and (names_match(t.counterparty, m.name)
          or name_key(t.counterparty) = any(m.bank_names)
          or (length(t.counterparty) >= 19 and name_prefix_match(t.counterparty, m.name)))
     and not exists (select 1 from memberships x where x.bank_tx_id = t.id)
     and t.booked_on > coalesce((select max(x.starts_on) from memberships x where x.member_id = m.id), date '1900-01-01')
   where (can_use_payments() or office_admin())
     and m.active
     and not exists (select 1 from memberships x where x.member_id = m.id and x.ends_on >= current_date)
   order by m.id, (t.own_notes ilike '%member%' or t.category_code = 'membership') desc, t.booked_on desc;
$$;

-- Confirm a period: from a bank line (start = the day it was booked) or from a date typed by hand.
create or replace function membership_confirm(p_member uuid, p_tx uuid default null, p_start date default null,
                                              p_type text default null, p_fee int default null, p_note text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_start date := p_start;
  v_fee   int  := p_fee;
  v_type  text := coalesce(nullif(p_type, ''), (select member_type from member_details where member_id = p_member), 'full');
  v_months int := (select membership_months from settings where id = 1);
  v_id    uuid;
begin
  if not (can_use_payments() or office_admin()) then raise exception 'Admin or Treasurer only'; end if;
  if v_type not in ('full','supporting') then raise exception 'Unknown member type'; end if;
  if not exists (select 1 from members where id = p_member) then raise exception 'No such member'; end if;
  if p_tx is not null then
    select booked_on, amount_sek::int into v_start, v_fee from bank_transactions where id = p_tx and amount_sek > 0;
    if v_start is null then raise exception 'That bank line is not there'; end if;
    if exists (select 1 from memberships where bank_tx_id = p_tx) then raise exception 'That bank line already carries a membership'; end if;
  end if;
  if v_start is null then raise exception 'A start date is needed'; end if;
  if v_start > current_date + 31 then raise exception 'The start date is too far ahead'; end if;
  insert into memberships (member_id, member_type, starts_on, ends_on, fee_sek, bank_tx_id, source, note, created_by)
  values (p_member, v_type, v_start, (v_start + make_interval(months => v_months))::date, v_fee, p_tx,
          case when p_tx is not null then 'bank' else 'manual' end, nullif(trim(coalesce(p_note, '')), ''), current_member_id())
  returning id into v_id;
  insert into member_details (member_id, member_type, updated_by) values (p_member, v_type, current_member_id())
  on conflict (member_id) do nothing;
  return v_id;
end $$;

create or replace function membership_remove(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not (can_use_payments() or office_admin()) then raise exception 'Admin or Treasurer only'; end if;
  delete from memberships where id = p_id and payment_id is null;
  if not found then raise exception 'Not there, or it was paid in the app (take the payment back instead)'; end if;
end $$;

create or replace function set_membership_settings(p_full int, p_supporting int, p_months int) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not office_admin() then raise exception 'Admin only'; end if;
  update settings set fee_full_sek = p_full, fee_supporting_sek = p_supporting, membership_months = p_months where id = 1;
end $$;
