-- Minhwa member app — v22.3: money that came in but is not income
-- Run AFTER migration_v22_2_bank_bulk.sql. Safe to run more than once.
--
-- A loan to the association, a transfer between its own accounts, a deposit paid back: these arrive on the
-- bank statement like any other line, but they are not income. They can now be sorted — one line at a time,
-- under "Not income" — and the Tax check leaves them out.
--
--   * ledger_categories: 'loan' was there since v13; adds 'transfer_own' and 'money_back' (kind 'balance').
--     The BAS numbers of the two new rows are a first guess for the treasurer to check.
--   * bank_sort(): a part may be an income category or a balance category.
--   * tax_watch(): counts income categories only.

insert into ledger_categories (code, name, bas, kind, sort) values
  ('transfer_own', 'Transfer between the association''s own accounts', '1940', 'balance', 62),
  ('money_back',   'Money back (a deposit or refund returned to us)',  '1680', 'balance', 64)
on conflict (code) do nothing;

create or replace function bank_sort(p_tx uuid, p_parts jsonb, p_remember boolean default true, p_batch uuid default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  t         bank_transactions;
  r         jsonb;
  v_sum     numeric := 0;
  v_amount  numeric; v_kind text; v_member uuid; v_code text; v_type text; v_ms uuid; v_first_ms uuid;
  v_months  int := (select membership_months from settings where id = 1);
  v_fees    int := 0; v_cats int := 0;
begin
  if not (can_use_payments() or office_admin()) then raise exception 'Treasurer or Admin only'; end if;
  select * into t from bank_transactions where id = p_tx for update;
  if not found then raise exception 'Bank line not found'; end if;
  if t.amount_sek <= 0 then raise exception 'Only money coming in is sorted here'; end if;
  if t.payment_id is not null or t.status not in ('unmatched','ignored') then raise exception 'This line is already accounted for'; end if;
  if jsonb_typeof(p_parts) <> 'array' or jsonb_array_length(p_parts) = 0 then raise exception 'Say what the money was for'; end if;
  if jsonb_array_length(p_parts) > 8 then raise exception 'At most 8 parts for one line'; end if;
  for r in select * from jsonb_array_elements(p_parts) loop
    v_amount := round((r->>'amount')::numeric, 2);
    if v_amount is null or v_amount <= 0 then raise exception 'Every part needs an amount above zero'; end if;
    v_sum := v_sum + v_amount;
  end loop;
  if v_sum <> t.amount_sek then
    raise exception 'The parts add up to % kr — the line is % kr', trim(to_char(v_sum, 'FM999999990.00')), trim(to_char(t.amount_sek, 'FM999999990.00'));
  end if;

  for r in select * from jsonb_array_elements(p_parts) loop
    v_amount := round((r->>'amount')::numeric, 2);
    v_kind   := r->>'kind';
    v_member := nullif(r->>'member_id', '')::uuid;
    v_ms     := null;
    if v_member is not null and not exists (select 1 from members where id = v_member) then raise exception 'No such member'; end if;
    if v_kind = 'membership' then
      if v_member is null then raise exception 'A membership fee needs the member it is for'; end if;
      v_type := coalesce((select member_type from member_details where member_id = v_member), 'full');
      select id into v_ms from memberships where member_id = v_member and starts_on = t.booked_on;
      if v_ms is not null then
        -- a period for that very day was entered by hand before the statement was in: this line is its money
        update memberships set bank_tx_id = t.id, source = 'bank', was_manual = true, fee_sek = v_amount::int
         where id = v_ms and source = 'manual' and bank_tx_id is null and payment_id is null;
        if not found then
          raise exception 'That member already has a paid period starting % — look at their page first', t.booked_on;
        end if;
      else
        insert into memberships (member_id, member_type, starts_on, ends_on, fee_sek, bank_tx_id, source, note, created_by)
        values (v_member, v_type, t.booked_on, (t.booked_on + make_interval(months => v_months))::date, v_amount::int, t.id, 'bank',
                nullif(left(trim(coalesce(r->>'note', '')), 200), ''), current_member_id())
        returning id into v_ms;
      end if;
      v_first_ms := coalesce(v_first_ms, v_ms);
      insert into member_details (member_id, member_type, updated_by) values (v_member, v_type, current_member_id())
      on conflict (member_id) do update set register_status = 'member', updated_at = now() where member_details.register_status = 'pending';
      -- the money came under another name → remember who that name pays for
      if p_remember and nullif(name_key(t.counterparty), '') is not null
         and not exists (select 1 from members m left join member_details d on d.member_id = m.id
                          where m.id = v_member and (names_match(t.counterparty, m.name) or names_match(t.counterparty, d.full_name)
                                                     or name_key(t.counterparty) = any(m.bank_names))) then
        insert into bank_payers (bank_key, purpose, member_id, created_by)
        values (name_key(t.counterparty), 'membership', v_member, current_member_id())
        on conflict do nothing;
      end if;
      v_code := 'membership'; v_fees := v_fees + 1;
    elsif v_kind = 'category' then
      v_code := r->>'category_code';
      if not exists (select 1 from ledger_categories where code = v_code and kind in ('income', 'balance') and active) then raise exception 'Unknown category'; end if;
      v_cats := v_cats + 1;
    else
      raise exception 'Unknown kind of part';
    end if;
    insert into bank_parts (tx_id, amount_sek, kind, category_code, member_id, membership_id, note, batch_id, created_by)
    values (t.id, v_amount, v_kind, v_code, v_member, v_ms, nullif(left(trim(coalesce(r->>'note', '')), 200), ''), p_batch, current_member_id());
  end loop;

  update bank_transactions set status = 'sorted', category_code = null, decided_at = now(), decided_by = current_member_id() where id = t.id;
  return jsonb_build_object('fees', v_fees, 'categories', v_cats, 'membership_id', v_first_ms);
end $$;


create or replace function tax_watch(p_year int)
returns table (category_code text, name text, bas text, tax_class text, source text, amount_sek numeric, n int)
language plpgsql stable security definer set search_path = public as $$
begin
  if not can_use_payments() then raise exception 'Treasurer or Admin only'; end if;
  return query
  with src as (
    -- member payments the treasurer confirmed (Swish + credits), by confirmation date
    select payment_category(p.kind) as code, 'payments'::text as source,
           (p.amount_sek + coalesce(p.credit_sek, 0))::numeric as amount
      from payments p
     where p.status = 'confirmed' and p.confirmed_at is not null
       and tax_year(p.confirmed_at::date) = p_year
    union all
    -- incoming bank lines that are not a member payment, given a category on the Tax check page
    select t.category_code, 'bank', t.amount_sek
      from bank_transactions t
     where t.payment_id is null and t.category_code is not null and t.amount_sek > 0
       and tax_year(t.booked_on) = p_year
    union all
    -- bank lines sorted into parts (a membership fee, or one payment that covered several things)
    select bp.category_code, 'bank', bp.amount_sek
      from bank_parts bp join bank_transactions t on t.id = bp.tx_id
     where tax_year(t.booked_on) = p_year
    union all
    -- entries typed in by hand
    select e.category_code, 'entries', e.amount_sek
      from tax_income_entries e
     where tax_year(e.booked_on) = p_year
  )
  select c.code, c.name, c.bas, c.tax_class, s.source, sum(s.amount)::numeric(12,2), count(*)::int
    from src s join ledger_categories c on c.code = s.code and c.kind = 'income'   -- a loan or a transfer is not income
   group by c.code, c.name, c.bas, c.tax_class, s.source, c.sort
   order by c.sort, s.source;
end $$;
