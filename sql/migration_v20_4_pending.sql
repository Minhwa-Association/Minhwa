-- Migration v20.4 — Office: pending applications (2026-11-27)
-- Run once in Supabase SQL Editor (after v20.2). Safe to run again.
--
-- Someone who has applied but is not a member yet stays "pending" in the register: listed apart, not counted
-- as a member, not on the voting list, no renewal notices. They become a member when a membership period is
-- added for them (a fee was found), or when the office changes the status by hand.
--   * member_details.register_status — 'member' | 'pending'
--   * rows that came from the website as Pending or Imported, and have no period, start as pending
--   * office_members() gives the status; office_member_save() takes it; adding a period lifts "pending"

do $$
begin
  if to_regclass('public.member_details') is null then raise exception 'Run migration_v20_office.sql first'; end if;
  if not exists (select 1 from information_schema.columns where table_name = 'member_details' and column_name = 'full_name') then
    raise exception 'Run migration_v20_2_full_name.sql first';
  end if;
end $$;

do $$
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'member_details' and column_name = 'register_status') then
    alter table member_details add column register_status text not null default 'member' check (register_status in ('member','pending'));
    -- only the first time: what the website called Pending or Imported, with no paid period, starts as pending
    update member_details d set register_status = 'pending'
     where lower(coalesce(d.web_status, '')) in ('pending','imported')
       and not exists (select 1 from memberships s where s.member_id = d.member_id);
  end if;
end $$;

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

      insert into member_details (member_id, member_type, full_name, applied_on, joined_on, web_email, web_status, register_status, updated_by)
      values (v_member, w.member_type, w.name, w.applied_on, w.approved_on, w.email, w.web_status,
              case when lower(coalesce(w.web_status, '')) = 'pending' then 'pending' else 'member' end, current_member_id())
      on conflict (member_id) do update set
        member_type = excluded.member_type,
        full_name   = coalesce(excluded.full_name, member_details.full_name),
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

drop function if exists office_members();
create or replace function office_members()
returns table (id uuid, name text, phone text, email text, roles text[], active boolean, logged_in boolean,
               member_type text, applied_on date, joined_on date, language text, board boolean, left_on date,
               web_email text, web_status text, note text, in_register boolean, full_name text, register_status text,
               period_start date, period_end date, period_state text, id_state text)
language sql stable security definer set search_path = public as $$
  select m.id, m.name, m.phone, m.email, m.roles, m.active, m.auth_id is not null,
         coalesce(d.member_type, 'full'), d.applied_on, d.joined_on, d.language, coalesce(d.board, false), d.left_on,
         d.web_email, d.web_status, d.note, d.member_id is not null, d.full_name, coalesce(d.register_status, 'member'),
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
   order by lower(coalesce(d.full_name, m.name));
$$;

drop function if exists office_member_save(uuid, text, text, text, text, text, boolean, date, date, text);
create or replace function office_member_save(p_member uuid, p_name text, p_phone text, p_email text, p_type text, p_language text,
                                              p_board boolean, p_joined_on date, p_left_on date, p_note text,
                                              p_status text default 'member') returns void
language plpgsql security definer set search_path = public as $$
declare
  v_phone text := case when pn_digits(p_phone) is null then null else norm_phone(p_phone) end;
  v_email text := nullif(lower(trim(coalesce(p_email, ''))), '');
  v_name  text := left(trim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')), 120);
begin
  if not can_use_office() then raise exception 'Office only'; end if;
  if p_type not in ('full','supporting') then raise exception 'Unknown member type'; end if;
  if p_status not in ('member','pending') then raise exception 'Unknown status'; end if;
  if nullif(p_language, '') is not null and p_language not in ('sv','en','ko') then raise exception 'Unknown language'; end if;
  if office_admin() then
    if v_name = '' then raise exception 'A name is needed'; end if;
    if v_phone is not null and length(v_phone) < 8 then raise exception 'Phone number looks wrong'; end if;
    if v_phone is not null and exists (select 1 from members where phone = v_phone and id <> p_member) then raise exception 'Another member already has this phone number'; end if;
    if v_email is not null and exists (select 1 from members where lower(email) = v_email and id <> p_member) then raise exception 'Another member already has this e-mail address'; end if;
    update members set name = v_name, phone = v_phone, email = v_email where id = p_member;
    if not found then raise exception 'No such member'; end if;
  end if;
  insert into member_details (member_id, member_type, register_status, language, board, joined_on, left_on, note, updated_by)
  values (p_member, p_type, p_status, nullif(p_language, ''), coalesce(p_board, false), p_joined_on, p_left_on, nullif(trim(coalesce(p_note, '')), ''), current_member_id())
  on conflict (member_id) do update set
    member_type = excluded.member_type, register_status = excluded.register_status, language = excluded.language, board = excluded.board,
    joined_on = excluded.joined_on, left_on = excluded.left_on, note = excluded.note,
    updated_by = excluded.updated_by, updated_at = now();
end $$;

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
  on conflict (member_id) do update set register_status = 'member', updated_at = now() where member_details.register_status = 'pending';
  return v_id;
end $$;

create or replace function membership_bulk_apply(p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  r        jsonb;
  v_member uuid; v_start date; v_type text; v_fee int;
  v_months int := (select membership_months from settings where id = 1);
  v_added  int := 0; v_skipped int := 0;
begin
  if not (can_use_payments() or office_admin()) then raise exception 'Admin or Treasurer only'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then raise exception 'Nothing to add'; end if;
  if jsonb_array_length(p_rows) > 500 then raise exception 'Too many rows at once (500 at most)'; end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    v_member := (r->>'member_id')::uuid;
    v_start  := (r->>'starts_on')::date;
    if not exists (select 1 from members where id = v_member) then raise exception 'A member in the list is gone — read the list again'; end if;
    if v_start is null or v_start > current_date + 31 or v_start < date '2015-01-01' then raise exception 'The date % does not look right', r->>'starts_on'; end if;
    if exists (select 1 from memberships where member_id = v_member and starts_on = v_start) then
      v_skipped := v_skipped + 1;
      continue;
    end if;
    v_type := coalesce((select member_type from member_details where member_id = v_member), 'full');
    v_fee  := coalesce(nullif(r->>'fee_sek', '')::int,
                       (select case when v_type = 'supporting' then fee_supporting_sek else fee_full_sek end from settings where id = 1));
    insert into memberships (member_id, member_type, starts_on, ends_on, fee_sek, source, note, created_by)
    values (v_member, v_type, v_start, (v_start + make_interval(months => v_months))::date, v_fee, 'manual',
            left(coalesce(nullif(trim(r->>'note'), ''), 'From the pasted list'), 200), current_member_id());
    insert into member_details (member_id, member_type, updated_by) values (v_member, v_type, current_member_id())
    on conflict (member_id) do update set register_status = 'member', updated_at = now() where member_details.register_status = 'pending';
    v_added := v_added + 1;
  end loop;
  return jsonb_build_object('added', v_added, 'skipped', v_skipped);
end $$;
