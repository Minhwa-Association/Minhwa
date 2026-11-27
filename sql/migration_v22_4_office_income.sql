-- Minhwa member app — v22.4: Office → Income (what came in, month by month)
-- Run AFTER migration_v22_3_not_income.sql. Safe to run more than once.
--
-- Read-only. Adds two functions the Office → Income page reads; no table changes.
--   * office_income(year)              one row per month and category: the sum and the number of lines
--   * office_income_lines(year, month) the lines behind one month
-- Counted (the same three sources as the Tax check, plus hand entries), by calendar year:
--   member payments confirmed in the app · bank lines sorted into parts · bank lines given one category · hand entries.
-- Categories of kind 'balance' (a loan, a transfer between own accounts, money back) are returned too, marked,
-- so the page can show them apart from income. Admin, Manager and Treasurer may read.
-- A monthly pass counts as a seat fee on this page (the Tax check still lists passes on their own line).

create or replace function office_can_see_income() returns boolean
language sql stable security definer set search_path = public as $$
  select can_use_payments() or 'admin' = any(my_roles()) or 'manager' = any(my_roles());
$$;

create or replace function office_income_src()
returns table (booked_on date, code text, amount_sek numeric, source text, who text, note text)
language sql stable security definer set search_path = public as $$
  -- a monthly pass is a kind of seat fee: shown under Seat fee here (the line keeps "Monthly pass" in its note)
  select x.booked_on, case when x.code = 'pass' then 'seat' else x.code end, x.amount_sek, x.source, x.who,
         case when x.code = 'pass' then concat_ws(' · ', 'Monthly pass', nullif(x.note, '')) else x.note end
    from (
  select p.confirmed_at::date as booked_on, payment_category(p.kind::text) as code, (p.amount_sek + coalesce(p.credit_sek, 0))::numeric as amount_sek, 'app'::text as source,
         m.name as who, p.note as note
    from payments p left join members m on m.id = p.member_id
   where p.status = 'confirmed' and p.confirmed_at is not null
  union all
  select t.booked_on, bp.category_code, bp.amount_sek, 'bank', coalesce(nullif(t.counterparty, ''), t.title), bp.note
    from bank_parts bp join bank_transactions t on t.id = bp.tx_id
  union all
  select t.booked_on, t.category_code, t.amount_sek, 'bank', coalesce(nullif(t.counterparty, ''), t.title), null
    from bank_transactions t
   where t.payment_id is null and t.category_code is not null and t.amount_sek > 0
     and not exists (select 1 from bank_parts bp where bp.tx_id = t.id)
  union all
  select e.booked_on, e.category_code, e.amount_sek, 'entry', null, e.note
    from tax_income_entries e
    ) x
$$;
revoke all on function office_income_src() from public, anon, authenticated;

create or replace function office_income(p_year int)
returns table (month int, code text, name text, kind text, sort int, amount_sek numeric, n int)
language plpgsql stable security definer set search_path = public as $$
begin
  if not office_can_see_income() then raise exception 'Admin, Manager or Treasurer only'; end if;
  return query
  select extract(month from s.booked_on)::int, c.code, c.name, c.kind, c.sort, sum(s.amount_sek)::numeric(12,2), count(*)::int
    from office_income_src() s join ledger_categories c on c.code = s.code
   where s.booked_on >= make_date(p_year, 1, 1) and s.booked_on < make_date(p_year + 1, 1, 1)
     and c.kind in ('income', 'balance')
   group by 1, c.code, c.name, c.kind, c.sort
   order by 1, c.sort;
end $$;

create or replace function office_income_lines(p_year int, p_month int)
returns table (booked_on date, code text, name text, kind text, amount_sek numeric, source text, who text, note text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not office_can_see_income() then raise exception 'Admin, Manager or Treasurer only'; end if;
  if p_month not between 1 and 12 then raise exception 'No such month'; end if;
  return query
  select s.booked_on, c.code, c.name, c.kind, s.amount_sek::numeric(12,2), s.source, s.who, s.note
    from office_income_src() s join ledger_categories c on c.code = s.code
   where s.booked_on >= make_date(p_year, p_month, 1) and s.booked_on < (make_date(p_year, p_month, 1) + interval '1 month')::date
     and c.kind in ('income', 'balance')
   order by s.booked_on, c.sort, s.who
   limit 1000;
end $$;

create or replace function office_income_years() returns setof int
language sql stable security definer set search_path = public as $$
  select distinct extract(year from s.booked_on)::int from office_income_src() s where office_can_see_income()
  union select extract(year from current_date)::int where office_can_see_income()
  order by 1 desc
$$;

grant execute on function office_can_see_income(), office_income(int), office_income_lines(int, int), office_income_years() to authenticated;
