-- Migration v20.2 — Office: the member's full name (2026-11-27)
-- Run once in Supabase SQL Editor (after v20.1). Safe to run again.
--
-- In the app many members go by a short name ("Angela", "Hyunmi") — that is what the roster shows and it stays.
-- The register needs the full name too: the bank statement and the fee list say "Angela Chong".
--   * member_details.full_name — filled from the website list when a row is linked or created
--   * office_members() gives it, and sorts by it
--   * fee suggestions from the bank and the pasted fee list match on the full name as well as the app name

do $$
begin
  if to_regclass('public.member_details') is null then raise exception 'Run migration_v20_office.sql first'; end if;
  if to_regprocedure('public.membership_bulk_apply(jsonb)') is null then raise exception 'Run migration_v20_1_period_paste.sql first'; end if;
end $$;

alter table member_details add column if not exists full_name text;

-- same as v20, plus full_name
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

      insert into member_details (member_id, member_type, full_name, applied_on, joined_on, web_email, web_status, updated_by)
      values (v_member, w.member_type, w.name, w.applied_on, w.approved_on, w.email, w.web_status, current_member_id())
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

-- the return type grows by one column, so the old one goes first
drop function if exists office_members();
create or replace function office_members()
returns table (id uuid, name text, phone text, email text, roles text[], active boolean, logged_in boolean,
               member_type text, applied_on date, joined_on date, language text, board boolean, left_on date,
               web_email text, web_status text, note text, in_register boolean, full_name text,
               period_start date, period_end date, period_state text, id_state text)
language sql stable security definer set search_path = public as $$
  select m.id, m.name, m.phone, m.email, m.roles, m.active, m.auth_id is not null,
         coalesce(d.member_type, 'full'), d.applied_on, d.joined_on, d.language, coalesce(d.board, false), d.left_on,
         d.web_email, d.web_status, d.note, d.member_id is not null, d.full_name,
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

create or replace function membership_suggest_from_bank()
returns table (member_id uuid, member_name text, member_type text, tx_id uuid, booked_on date, amount_sek numeric,
               counterparty text, own_notes text, strength text)
language sql stable security definer set search_path = public as $$
  select distinct on (m.id)
         m.id, coalesce(d.full_name, m.name), coalesce(d.member_type, 'full'), t.id, t.booked_on, t.amount_sek, t.counterparty, t.own_notes,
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
          or names_match(t.counterparty, d.full_name)
          or name_key(t.counterparty) = any(m.bank_names)
          or (length(t.counterparty) >= 19 and name_prefix_match(t.counterparty, m.name)))
     and not exists (select 1 from memberships x where x.bank_tx_id = t.id)
     and t.booked_on > coalesce((select max(x.starts_on) from memberships x where x.member_id = m.id), date '1900-01-01')
   where (can_use_payments() or office_admin())
     and m.active
     and not exists (select 1 from memberships x where x.member_id = m.id and x.ends_on >= current_date)
   order by m.id, (t.own_notes ilike '%member%' or t.category_code = 'membership') desc, t.booked_on desc;
$$;

create or replace function membership_bulk_match(p_names text[])
returns table (idx int, member_id uuid, member_name text, member_type text, matches int, latest_start date, latest_end date)
language sql stable security definer set search_path = public as $$
  select n.idx::int,
         case when c.n = 1 then c.id end,
         case when c.n = 1 then c.name end,
         case when c.n = 1 then coalesce(d.member_type, 'full') end,
         c.n::int,
         p.starts_on, p.ends_on
    from unnest(p_names) with ordinality as n(name, idx)
    cross join lateral (
      select count(*) as n, min(m.id::text)::uuid as id, min(coalesce(x.full_name, m.name)) as name
        from members m left join member_details x on x.member_id = m.id
       where names_match(m.name, n.name) or names_match(x.full_name, n.name)
    ) c
    left join member_details d on d.member_id = c.id and c.n = 1
    left join lateral (select s.starts_on, s.ends_on from memberships s where c.n = 1 and s.member_id = c.id order by s.ends_on desc limit 1) p on true
   where (can_use_payments() or office_admin())
   order by n.idx;
$$;
