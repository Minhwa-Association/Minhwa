-- Migration v20.1 — Office → Periods: paste a list of fee dates (2026-11-27)
-- Run once in Supabase SQL Editor (after v20). Safe to run again.
--
-- The membership periods were worked out outside the app (bank statement × member list, in a sheet).
-- This lets Admin / Treasurer paste that list: each name is matched to a member, a person looks at the
-- result, and only then are the periods added — each from the day the fee was paid.
--   * membership_bulk_match(names)  — who each pasted name is (exactly one member, several, or nobody)
--   * membership_bulk_apply(rows)   — add the ticked rows; a period that is already there is skipped

do $$
begin
  if to_regclass('public.memberships') is null then
    raise exception 'Run migration_v20_office.sql first';
  end if;
end $$;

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
      select count(*) as n, min(m.id::text)::uuid as id, min(m.name) as name
        from members m where names_match(m.name, n.name)
    ) c
    left join member_details d on d.member_id = c.id and c.n = 1
    left join lateral (select s.starts_on, s.ends_on from memberships s where c.n = 1 and s.member_id = c.id order by s.ends_on desc limit 1) p on true
   where (can_use_payments() or office_admin())
   order by n.idx;
$$;

-- p_rows: [{ member_id, starts_on (YYYY-MM-DD), fee_sek?, note? }]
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
    on conflict (member_id) do nothing;
    v_added := v_added + 1;
  end loop;
  return jsonb_build_object('added', v_added, 'skipped', v_skipped);
end $$;
