-- Migration v23 — Join: become a member in the app, used after the board says yes (2026-11-30)
-- Run once in Supabase SQL Editor (after v22.5). Safe to run again.
--
-- Before: any phone number that asked for a code got a members row and could book and read the roster.
-- Now:
--   * members.access — 'open' (everyone who is here today) | 'applicant' (a number the register did not know)
--   * an applicant is nobody to the rest of the app: current_member_id() gives null, so booking, the roster,
--     the store and every "my own rows" policy stay shut until the office opens the door
--   * member_applications — what the applicant sent in: a new membership, or "I am already a member"
--   * the office approves, declines, or links an "already a member" application to the member in the register
--   * supporting members cannot book or queue for a seat
-- The membership fee is paid by Swish as before; the treasurer adds the period under Office → Periods.

do $$
begin
  if to_regclass('public.member_details') is null then raise exception 'Run migration_v20_office.sql first'; end if;
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'member_details' and column_name = 'register_status') then
    raise exception 'Run migration_v20_4_pending.sql first';
  end if;
end $$;

-- ───────────────────────── 1. who is let in ─────────────────────────
alter table members add column if not exists access text not null default 'open' check (access in ('open','applicant'));

create table if not exists member_applications (
  member_id    uuid primary key references members(id) on delete cascade,
  kind         text not null check (kind in ('new','existing')),
  status       text not null default 'waiting' check (status in ('waiting','approved','declined')),
  name         text not null,
  email        text,
  member_type  text not null default 'full' check (member_type in ('full','supporting')),
  memo         text,
  created_at   timestamptz not null default now(),
  decided_by   uuid references members(id) on delete set null,
  decided_at   timestamptz
);
alter table member_applications enable row level security;
-- no policy: read and written only through the functions below

-- the member guard learns one column more (access), and lets this migration's own functions through:
-- they set app.member_write for their transaction only; a client cannot set it (set_config is not reachable through the API)
create or replace function guard_member_columns() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or is_admin() then return new; end if;
  if current_setting('app.member_write', true) = 'join' then return new; end if;
  if new.roles        is distinct from old.roles
  or new.role         is distinct from old.role
  or new.phone        is distinct from old.phone
  or new.active       is distinct from old.active
  or new.email        is distinct from old.email
  or new.auth_id      is distinct from old.auth_id
  or new.inbox_access is distinct from old.inbox_access
  or new.instagram    is distinct from old.instagram
  or new.access       is distinct from old.access
  or new.id           is distinct from old.id then
    raise exception 'Only an admin can change this';
  end if;
  if new.bank_names is distinct from old.bank_names and not can_use_payments() then
    raise exception 'Only the treasurer can change this';
  end if;
  return new;
end $$;

-- a number the register does not know starts as an applicant
create or replace function handle_new_user() returns trigger
language plpgsql security definer set search_path = public, auth as $$
declare
  v_phone text := norm_phone(new.phone);
  v_id uuid;
begin
  update public.members set auth_id = new.id
    where phone = v_phone and auth_id is null
    returning id into v_id;
  if v_id is null then
    insert into public.members (auth_id, phone, name, access)
    values (new.id, v_phone, coalesce(new.raw_user_meta_data->>'name', 'New member'), 'applicant')
    on conflict (auth_id) do nothing;
  end if;
  return new;
end $$;

-- an applicant has no identity in the rest of the app
create or replace function current_member_id() returns uuid
language sql stable security definer set search_path = public as $$
  select id from members where auth_id = auth.uid() and access = 'open';
$$;

create or replace function applicant_member_id() returns uuid
language sql stable security definer set search_path = public as $$
  select id from members where auth_id = auth.uid() and access = 'applicant';
$$;

-- the roster is for members; an applicant reads only their own row
drop policy if exists members_read on members;
create policy members_read on members for select using (current_member_id() is not null or auth_id = auth.uid());

-- ───────────────────────── 2. supporting members do not book seats ─────────────────────────
create or replace function no_seat_for_supporting() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from member_details d where d.member_id = new.member_id and d.member_type = 'supporting') then
    raise exception 'Supporting members cannot book seats. Ask the office to change your membership to Full.';
  end if;
  return new;
end $$;

drop trigger if exists bookings_no_supporting on bookings;
create trigger bookings_no_supporting before insert on bookings for each row execute function no_seat_for_supporting();
do $$
begin
  if to_regclass('public.waitlist') is not null then
    drop trigger if exists waitlist_no_supporting on waitlist;
    create trigger waitlist_no_supporting before insert on waitlist for each row execute function no_seat_for_supporting();
  end if;
end $$;

-- ───────────────────────── 3. the applicant's side ─────────────────────────
create or replace function join_state() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'phone', m.phone,
    'name', m.name,
    'swedish', coalesce(m.phone like '+46%', false),
    'application', (select jsonb_build_object('kind', a.kind, 'status', a.status, 'name', a.name, 'email', a.email,
                                              'member_type', a.member_type, 'memo', a.memo, 'created_at', a.created_at)
                      from member_applications a where a.member_id = m.id),
    'paid', exists (select 1 from memberships s where s.member_id = m.id),
    'fee_full_sek', st.fee_full_sek,
    'fee_supporting_sek', st.fee_supporting_sek,
    'swish_number', st.swish_number,
    'swish_payee_name', st.swish_payee_name)
  from members m, settings st
  where m.id = applicant_member_id() and st.id = 1;
$$;

create or replace function join_apply(p_name text, p_email text, p_personnummer text, p_type text, p_memo text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_me    uuid := applicant_member_id();
  v_name  text := left(trim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')), 120);
  v_email text := nullif(lower(trim(coalesce(p_email, ''))), '');
  v_memo  text := nullif(left(trim(coalesce(p_memo, '')), 1000), '');
  v_pn    text := pn_digits(p_personnummer);
  v_check text;
begin
  if v_me is null then raise exception 'This is only for a new application'; end if;
  if not exists (select 1 from members where id = v_me and phone like '+46%') then raise exception 'Only Swedish mobile numbers can register'; end if;
  if exists (select 1 from member_applications where member_id = v_me and status <> 'waiting') then raise exception 'This application has already been decided'; end if;
  if length(v_name) < 2 then raise exception 'Please write your name'; end if;
  if v_email is null or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Please write an e-mail address'; end if;
  if p_type not in ('full','supporting') then raise exception 'Choose Full or Supporting'; end if;
  if v_pn is null or length(v_pn) not in (10, 12) then raise exception 'Please write your personal identity number (10 or 12 digits)'; end if;

  perform set_config('app.member_write', 'join', true);
  update members set name = v_name,
         email = case when not exists (select 1 from members x where lower(x.email) = v_email and x.id <> v_me) then v_email else email end
   where id = v_me;

  insert into member_details (member_id, member_type, full_name, applied_on, register_status)
  values (v_me, p_type, v_name, current_date, 'pending')
  on conflict (member_id) do update set member_type = excluded.member_type, full_name = excluded.full_name, updated_at = now();

  v_check := pn_check(v_pn);
  if exists (select 1 from member_ids i where i.member_id <> v_me and right(i.personnummer, 10) = right(v_pn, 10)) then v_check := 'duplicate'; end if;
  insert into member_ids (member_id, personnummer, needs_check)
  values (v_me, v_pn, v_check)
  on conflict (member_id) do update set personnummer = excluded.personnummer, needs_check = excluded.needs_check, updated_at = now();

  insert into member_applications (member_id, kind, name, email, member_type, memo)
  values (v_me, 'new', v_name, v_email, p_type, v_memo)
  on conflict (member_id) do update set kind = 'new', name = excluded.name, email = excluded.email,
    member_type = excluded.member_type, memo = excluded.memo;
end $$;

create or replace function join_existing(p_name text, p_email text, p_memo text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_me    uuid := applicant_member_id();
  v_name  text := left(trim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')), 120);
  v_email text := nullif(lower(trim(coalesce(p_email, ''))), '');
  v_memo  text := nullif(left(trim(coalesce(p_memo, '')), 1000), '');
begin
  if v_me is null then raise exception 'This is only for a new application'; end if;
  if not exists (select 1 from members where id = v_me and phone like '+46%') then raise exception 'Only Swedish mobile numbers can register'; end if;
  if exists (select 1 from member_applications where member_id = v_me and status <> 'waiting') then raise exception 'This application has already been decided'; end if;
  if length(v_name) < 2 then raise exception 'Please write your name'; end if;
  if v_email is null or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Please write the e-mail address you joined with'; end if;

  update members set name = v_name where id = v_me;
  -- an earlier "I am new" try leaves nothing behind
  delete from member_ids where member_id = v_me;
  delete from member_details where member_id = v_me;
  insert into member_applications (member_id, kind, name, email, memo)
  values (v_me, 'existing', v_name, v_email, v_memo)
  on conflict (member_id) do update set kind = 'existing', name = excluded.name, email = excluded.email, member_type = 'full', memo = excluded.memo;
end $$;

-- ───────────────────────── 4. the office's side ─────────────────────────
drop function if exists office_applications();
create or replace function office_applications()
returns table (member_id uuid, kind text, status text, name text, email text, phone text, member_type text, memo text,
               created_at timestamptz, decided_at timestamptz, has_id boolean, id_state text, paid boolean,
               match_id uuid, match_name text, match_reason text, match_logged_in boolean, match_period_end date)
language sql stable security definer set search_path = public as $$
  select a.member_id, a.kind, a.status, a.name, a.email, m.phone, a.member_type, a.memo, a.created_at, a.decided_at,
         i.personnummer is not null, coalesce(i.needs_check, case when i.member_id is null then 'none' else 'ok' end),
         exists (select 1 from memberships s where s.member_id = a.member_id),
         t.id, t.shown, t.reason, t.logged_in, t.period_end
    from member_applications a
    join members m on m.id = a.member_id
    left join member_ids i on i.member_id = a.member_id
    left join lateral (
      select x.id, coalesce(d.full_name, x.name) as shown, x.auth_id is not null as logged_in,
             case when a.email is not null and (lower(x.email) = a.email or lower(d.web_email) = a.email) then 'email' else 'name' end as reason,
             (select max(s.ends_on) from memberships s where s.member_id = x.id) as period_end
        from members x
        left join member_details d on d.member_id = x.id
       where x.id <> a.member_id and x.access = 'open' and a.status = 'waiting'
         and ((a.email is not null and (lower(x.email) = a.email or lower(d.web_email) = a.email))
              or lower(coalesce(d.full_name, x.name)) = lower(a.name) or lower(x.name) = lower(a.name))
       order by (a.email is not null and (lower(x.email) = a.email or lower(d.web_email) = a.email)) desc, (x.auth_id is null) desc
       limit 1) t on true
   where can_use_office()
   order by (a.status = 'waiting') desc, a.created_at desc
   limit 200;
$$;

create or replace function office_application_approve(p_member uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  a member_applications;
begin
  if not can_use_office() then raise exception 'Office only'; end if;
  select * into a from member_applications where member_id = p_member for update;
  if a.member_id is null then raise exception 'No such application'; end if;
  if a.status = 'approved' then raise exception 'Already approved'; end if;
  perform set_config('app.member_write', 'join', true);
  update members m set access = 'open',
         email = coalesce(m.email, case when a.email is not null and not exists (select 1 from members x where lower(x.email) = a.email) then a.email end)
   where m.id = p_member;
  insert into member_details (member_id, member_type, full_name, applied_on, joined_on, register_status, updated_by)
  values (p_member, a.member_type, a.name, a.created_at::date, current_date, 'pending', current_member_id())
  on conflict (member_id) do update set joined_on = coalesce(member_details.joined_on, current_date), updated_by = excluded.updated_by, updated_at = now();
  update member_applications set status = 'approved', decided_by = current_member_id(), decided_at = now() where member_id = p_member;
  return jsonb_build_object('name', a.name, 'email', a.email);
end $$;

create or replace function office_application_decline(p_member uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not can_use_office() then raise exception 'Office only'; end if;
  if not exists (select 1 from member_applications where member_id = p_member and status = 'waiting') then raise exception 'No waiting application'; end if;
  -- a declined applicant's identity number is not kept
  delete from member_ids where member_id = p_member;
  update member_applications set status = 'declined', decided_by = current_member_id(), decided_at = now() where member_id = p_member;
end $$;

-- "I am already a member": the applicant's phone and login move to the member in the register, and the applicant row goes
create or replace function office_application_link(p_member uuid, p_target uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  a       member_applications;
  v_auth  uuid;
  v_phone text;
begin
  if not can_use_office() then raise exception 'Office only'; end if;
  select * into a from member_applications where member_id = p_member and status = 'waiting' for update;
  if a.member_id is null then raise exception 'No waiting application'; end if;
  if p_target = p_member then raise exception 'Choose the member in the register'; end if;
  if not exists (select 1 from members where id = p_target and access = 'open') then raise exception 'The member to link to is gone'; end if;
  if exists (select 1 from members where id = p_target and auth_id is not null) then
    raise exception 'That member already logs in with another phone number. Change the number on the member''s page instead, or approve this as a new member.';
  end if;
  select auth_id, phone into v_auth, v_phone from members where id = p_member and access = 'applicant';
  if v_auth is null then raise exception 'This applicant cannot be linked'; end if;
  perform set_config('app.member_write', 'join', true);
  delete from members where id = p_member;
  update members m set auth_id = v_auth, phone = v_phone,
         email = coalesce(m.email, case when a.email is not null and not exists (select 1 from members x where lower(x.email) = a.email) then a.email end)
   where m.id = p_target;
  return jsonb_build_object('name', a.name, 'email', a.email);
end $$;

revoke all on function join_state(), join_apply(text, text, text, text, text), join_existing(text, text, text),
  office_applications(), office_application_approve(uuid), office_application_decline(uuid), office_application_link(uuid, uuid) from public, anon;
grant execute on function join_state(), join_apply(text, text, text, text, text), join_existing(text, text, text),
  office_applications(), office_application_approve(uuid), office_application_decline(uuid), office_application_link(uuid, uuid) to authenticated;
