-- Minhwa member app — v22.5: Office → Expenses (what went out, month by month)
-- Run AFTER migration_v22_4_office_income.sql. Safe to run more than once.
--
-- Money going out is read from the bank statement. Each outgoing line gets one category:
--   * a line that paid an approved receipt claim takes the claim's category by itself;
--   * every other line is given a category by the Treasurer or Admin on Office → Expenses
--     (bank_transactions.category_code — until now only used for incoming lines);
--   * a few safe guesses are offered (bank and Swish fees, rent, material, a deposit) — a person saves them.
-- Categories of kind 'balance' (a deposit paid, a loan paid back) are shown apart from the costs.
--
--   * ledger_categories: adds 'equipment' (expense) and 'deposit_paid' (balance). Their BAS numbers are a
--     first guess for the treasurer to check.
--   * office_expense(year) · office_expense_lines(year, month) · office_expense_unsorted() · office_expense_years()
--   * bank_out_set(rows) · bank_out_clear(tx)                                   (Treasurer · Admin)
-- No table changes.

insert into ledger_categories (code, name, bas, kind, sort) values
  ('equipment',    'Furniture and equipment',                    '5410', 'expense', 105),
  ('deposit_paid', 'Deposit paid (we get it back later)',        '1385', 'balance', 66)
on conflict (code) do nothing;

create or replace function office_expense_src()
returns table (tx_id uuid, booked_on date, code text, amount_sek numeric, who text, note text, from_claim boolean)
language sql stable security definer set search_path = public as $$
  select t.id, t.booked_on, coalesce(t.category_code, c.category_code), -t.amount_sek,
         coalesce(nullif(t.counterparty, ''), t.title),
         nullif(concat_ws(' · ', nullif(t.message, ''), nullif(t.own_notes, '')), ''),
         (t.category_code is null and c.category_code is not null)
    from bank_transactions t left join expense_claims c on c.id = t.claim_id
   where t.amount_sek < 0
$$;
revoke all on function office_expense_src() from public, anon, authenticated;

create or replace function office_expense(p_year int)
returns table (month int, code text, name text, kind text, sort int, amount_sek numeric, n int)
language plpgsql stable security definer set search_path = public as $$
begin
  if not office_can_see_income() then raise exception 'Admin, Manager or Treasurer only'; end if;
  return query
  select extract(month from s.booked_on)::int, c.code, c.name, c.kind, c.sort, sum(s.amount_sek)::numeric(12,2), count(*)::int
    from office_expense_src() s join ledger_categories c on c.code = s.code
   where s.booked_on >= make_date(p_year, 1, 1) and s.booked_on < make_date(p_year + 1, 1, 1)
   group by 1, c.code, c.name, c.kind, c.sort
   order by 1, c.sort;
end $$;

create or replace function office_expense_lines(p_year int, p_month int)
returns table (tx_id uuid, booked_on date, code text, name text, kind text, amount_sek numeric, who text, note text, from_claim boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  if not office_can_see_income() then raise exception 'Admin, Manager or Treasurer only'; end if;
  if p_month not between 1 and 12 then raise exception 'No such month'; end if;
  return query
  select s.tx_id, s.booked_on, c.code, c.name, c.kind, s.amount_sek::numeric(12,2), s.who, s.note, s.from_claim
    from office_expense_src() s join ledger_categories c on c.code = s.code
   where s.booked_on >= make_date(p_year, p_month, 1) and s.booked_on < (make_date(p_year, p_month, 1) + interval '1 month')::date
   order by s.booked_on, c.sort, s.who
   limit 1000;
end $$;

-- Outgoing lines without a category yet, each with a guess where the statement makes it plain.
create or replace function office_expense_unsorted(p_year int)
returns table (tx_id uuid, booked_on date, amount_sek numeric, who text, note text, suggestion text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not office_can_see_income() then raise exception 'Admin, Manager or Treasurer only'; end if;
  return query
  select s.tx_id, s.booked_on, s.amount_sek::numeric(12,2), s.who, s.note,
         case when s.who ~* '^(swish (pris|årspris)|avgifter nordea)' then 'fee'
              when coalesce(s.note, '') ~* 'deposition|deposit' then 'deposit_paid'
              when coalesce(s.note, '') ~* '(hyra|\mrent\M)' then 'venue'
              when coalesce(s.note, '') ~* 'repay loan' then 'loan'
              when coalesce(s.note, '') ~* 'material' then 'material'
         end
    from office_expense_src() s
   where s.code is null
     and s.booked_on >= make_date(p_year, 1, 1) and s.booked_on < make_date(p_year + 1, 1, 1)
   order by s.booked_on desc, s.amount_sek desc
   limit 500;
end $$;

create or replace function office_expense_years() returns setof int
language sql stable security definer set search_path = public as $$
  select distinct extract(year from t.booked_on)::int from bank_transactions t where t.amount_sek < 0 and office_can_see_income()
  union select extract(year from current_date)::int where office_can_see_income()
  order by 1 desc
$$;

-- p_rows: [{ tx_id, code }] — gives each outgoing line its category. Returns how many were saved.
create or replace function bank_out_set(p_rows jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare
  r   jsonb;
  v_n int := 0;
  v_code text;
begin
  if not can_use_payments() then raise exception 'Treasurer or Admin only'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then raise exception 'Nothing chosen'; end if;
  if jsonb_array_length(p_rows) > 500 then raise exception 'Too many lines at once'; end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    v_code := r->>'code';
    if not exists (select 1 from ledger_categories where code = v_code and kind in ('expense', 'balance') and active) then
      raise exception 'Unknown expense category';
    end if;
    update bank_transactions set category_code = v_code, decided_at = now(), decided_by = current_member_id()
     where id = (r->>'tx_id')::uuid and amount_sek < 0;
    if not found then raise exception 'That is not an outgoing bank line'; end if;
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;

create or replace function bank_out_clear(p_tx uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not can_use_payments() then raise exception 'Treasurer or Admin only'; end if;
  update bank_transactions set category_code = null where id = p_tx and amount_sek < 0;
  if not found then raise exception 'That is not an outgoing bank line'; end if;
end $$;

grant execute on function office_expense(int), office_expense_lines(int, int), office_expense_unsorted(int), office_expense_years(),
                          bank_out_set(jsonb), bank_out_clear(uuid) to authenticated;
