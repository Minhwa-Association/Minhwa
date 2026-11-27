-- Migration v22.2 — Bank lines: the work that can be done in one go (2026-11-27)
-- Run once in Supabase SQL Editor (after v22). Safe to run again.
--
--   * A membership fee line whose member already has a period ENTERED BY HAND for that very day takes that
--     period over (it becomes "from the bank") instead of being refused. Undo gives the hand-entered period back.
--   * bank_fees_attach_manual() — every fee line whose name fits a member with such a period, in one go.
--   * bank_fee_suggestions() also gives a hint when the name does not fit: the member who has a hand-entered
--     period from that day (by a shared name word, or because nobody else is left for that day).
--   * bank_amount_groups() — unsorted incoming lines grouped by amount, with a suggestion: the seat fee,
--     or a Store price. bank_sort_bulk() sorts one group as one category. Every bulk run is a batch that
--     can be undone in one go (bank_batches() / bank_unsort_batch()).

do $$
begin
  if to_regclass('public.bank_parts') is null then raise exception 'Run migration_v22_bank_sort.sql first'; end if;
end $$;

alter table bank_parts  add column if not exists batch_id uuid;
alter table memberships add column if not exists was_manual boolean not null default false;
create index if not exists bank_parts_batch on bank_parts (batch_id) where batch_id is not null;

drop function if exists bank_sort(uuid, jsonb, boolean);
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
      if not exists (select 1 from ledger_categories where code = v_code and kind = 'income' and active) then raise exception 'Unknown income category'; end if;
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

-- Take a sorted line apart again. A period that was first entered by hand goes back to "entered by hand";
-- a period the line itself created is removed.
create or replace function bank_unsort(p_tx uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not (can_use_payments() or office_admin()) then raise exception 'Treasurer or Admin only'; end if;
  if not exists (select 1 from bank_transactions where id = p_tx and status = 'sorted') then raise exception 'That line is not sorted'; end if;
  update memberships set bank_tx_id = null, source = 'manual', was_manual = false where bank_tx_id = p_tx and was_manual;
  delete from memberships where bank_tx_id = p_tx and source = 'bank' and payment_id is null;
  delete from bank_parts where tx_id = p_tx;
  update bank_transactions set status = 'unmatched', decided_at = null, decided_by = null where id = p_tx;
end $$;

-- ───────────────────────── fee suggestions, with the hint ─────────────────────────
drop function if exists bank_fee_suggestions();
create or replace function bank_fee_suggestions()
returns table (tx_id uuid, booked_on date, amount_sek numeric, counterparty text, title text, own_notes text,
               member_id uuid, member_name text, reason text, fits int,
               has_manual boolean, hint_member_id uuid, hint_name text)
language sql stable security definer set search_path = public as $$
  with base as (
    select t.id as tx_id, t.booked_on, t.amount_sek, t.counterparty, t.title, t.own_notes, t.imported_at,
           case when c.n = 1 then c.id end as member_id,
           case when c.n = 1 then c.name end as member_name,
           case when c.n = 1 and c.by_name = 1 then 'name' when c.n = 1 then 'payer' when c.n = 0 then 'nobody' else 'several' end as reason,
           c.n::int as fits
      from bank_transactions t
      cross join settings s
      cross join lateral (
        select count(*) as n, min(x.id::text)::uuid as id, min(x.name) as name, count(*) filter (where x.by_name) as by_name
          from (
            select m.id, coalesce(d.full_name, m.name) as name,
                   bool_or(names_match(t.counterparty, m.name) or names_match(t.counterparty, d.full_name)
                           or name_key(t.counterparty) = any(m.bank_names)
                           or (length(t.counterparty) >= 19 and (name_prefix_match(t.counterparty, m.name) or name_prefix_match(t.counterparty, coalesce(d.full_name, m.name))))) as by_name
              from members m
              left join member_details d on d.member_id = m.id
              left join bank_payers bp on bp.member_id = m.id and bp.purpose = 'membership' and bp.bank_key = name_key(t.counterparty)
             where m.active
               and (bp.member_id is not null
                    or names_match(t.counterparty, m.name) or names_match(t.counterparty, d.full_name)
                    or name_key(t.counterparty) = any(m.bank_names)
                    or (length(t.counterparty) >= 19 and (name_prefix_match(t.counterparty, m.name) or name_prefix_match(t.counterparty, coalesce(d.full_name, m.name)))))
             group by m.id, coalesce(d.full_name, m.name)
          ) x
      ) c
     where can_use_payments()
       and t.status = 'unmatched' and t.amount_sek > 0 and t.payment_id is null and not t.not_fee
       and (t.amount_sek in (s.fee_full_sek, s.fee_supporting_sek) or t.own_notes ilike '%member%' or t.category_code = 'membership')
  ),
  manual as (   -- periods entered by hand that no bank line carries yet
    select s.member_id, s.starts_on, coalesce(d.full_name, m.name) as name,
           name_tokens(coalesce(d.full_name, '') || ' ' || m.name) as tokens
      from memberships s join members m on m.id = s.member_id left join member_details d on d.member_id = m.id
     where s.source = 'manual' and s.bank_tx_id is null and s.payment_id is null
  ),
  free as (     -- … and that no line of that day already fits by name
    select mn.* from manual mn
     where not exists (select 1 from base b where b.booked_on = mn.starts_on and b.member_id = mn.member_id)
  )
  select b.tx_id, b.booked_on, b.amount_sek, b.counterparty, b.title, b.own_notes, b.member_id, b.member_name, b.reason, b.fits,
         b.member_id is not null and exists (select 1 from manual mn where mn.member_id = b.member_id and mn.starts_on = b.booked_on),
         h.id, h.name
    from base b
    left join lateral (
      select case when w.n = 1 then w.id when w.n = 0 and a.n = 1 then a.id end as id,
             case when w.n = 1 then w.name when w.n = 0 and a.n = 1 then a.name end as name
        from (select count(*) as n, min(f.member_id::text)::uuid as id, min(f.name) as name
                from free f where f.starts_on = b.booked_on and f.tokens && name_tokens(b.counterparty)) w,
             (select count(*) as n, min(f.member_id::text)::uuid as id, min(f.name) as name
                from free f where f.starts_on = b.booked_on) a
    ) h on b.member_id is null
   order by b.booked_on desc, b.imported_at desc;
$$;

-- every fee line whose name fits one member who has a hand-entered period from that day → attached in one go
create or replace function bank_fees_attach_manual() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s       record;
  v_batch uuid := gen_random_uuid();
  v_n     int := 0;
begin
  if not can_use_payments() then raise exception 'Treasurer or Admin only'; end if;
  for s in select * from bank_fee_suggestions() where member_id is not null and has_manual loop
    perform bank_sort(s.tx_id, jsonb_build_array(jsonb_build_object('kind', 'membership', 'amount', s.amount_sek, 'member_id', s.member_id)), true, v_batch);
    v_n := v_n + 1;
  end loop;
  return jsonb_build_object('attached', v_n, 'batch', v_batch);
end $$;

-- ───────────────────────── by amount ─────────────────────────
-- Unsorted incoming lines that are not fee-like, grouped by amount, with a guess at what they were for.
drop function if exists bank_amount_groups();
create or replace function bank_amount_groups()
returns table (amount_sek numeric, n int, first_on date, last_on date, sample text, suggestion text, why text,
               split_amount numeric, split_why text)
language sql stable security definer set search_path = public as $$
  with lines as (
    select t.* from bank_transactions t cross join settings s
     where can_use_payments() and t.status = 'unmatched' and t.amount_sek > 0 and t.payment_id is null
       and not (not t.not_fee and (t.amount_sek in (s.fee_full_sek, s.fee_supporting_sek) or coalesce(t.own_notes ilike '%member%', false) or coalesce(t.category_code = 'membership', false)))
  ),
  g as (
    select l.amount_sek, count(*)::int as n, min(l.booked_on) as first_on, max(l.booked_on) as last_on,
           (select string_agg(x.counterparty, ', ') from (select distinct l2.counterparty from lines l2 where l2.amount_sek = l.amount_sek and l2.counterparty is not null order by 1 limit 3) x) as sample
      from lines l group by l.amount_sek
  ),
  prices as (select p.price_sek::numeric as price, min(p.name || coalesce(' ' || p.variant, '')) as name, count(*) as k from products p where p.category <> 'Special' group by p.price_sek)
  select g.amount_sek, g.n, g.first_on, g.last_on, g.sample,
         case when g.amount_sek = (select seat_price_sek from settings where id = 1) then 'seat'
              when exists (select 1 from prices p where p.price = g.amount_sek) then 'material_sale'
              when exists (select 1 from prices a join prices b on a.price + b.price = g.amount_sek) then 'material_sale'
         end,
         case when g.amount_sek = (select seat_price_sek from settings where id = 1) then 'the seat fee'
              when exists (select 1 from prices p where p.price = g.amount_sek)
                then 'a Store price: ' || (select p.name || case when p.k > 1 then ' (and ' || (p.k - 1) || ' more)' else '' end from prices p where p.price = g.amount_sek)
              when exists (select 1 from prices a join prices b on a.price + b.price = g.amount_sek)
                then 'could be two Store items: ' || (select a.name || ' + ' || b.name from prices a join prices b on a.price + b.price = g.amount_sek order by a.price desc limit 1)
              else 'no price like this in the Store'
         end,
         -- another reading: one seat and one Store item in the same payment
         case when exists (select 1 from prices p, settings st where st.id = 1 and p.price = g.amount_sek - st.seat_price_sek)
              then (select seat_price_sek::numeric from settings where id = 1) end,
         (select 'the seat fee + ' || p.name || ' (' || p.price::int || ' kr)' from prices p, settings st
           where st.id = 1 and p.price = g.amount_sek - st.seat_price_sek)
    from g order by g.n desc, g.amount_sek;
$$;

-- One group, one category — or two: p_split_amount of every line goes to p_split_category, the rest to p_category
-- ("250 kr = 100 kr seat fee + 150 kr material"). Fee amounts are refused here — they go through Membership fees.
drop function if exists bank_sort_bulk(numeric, date, date, text);
create or replace function bank_sort_bulk(p_amount numeric, p_from date, p_to date, p_category text,
                                          p_split_amount numeric default null, p_split_category text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_batch uuid := gen_random_uuid();
  v_n     int;
begin
  if not can_use_payments() then raise exception 'Treasurer or Admin only'; end if;
  if not exists (select 1 from ledger_categories where code = p_category and kind = 'income' and active) then raise exception 'Unknown income category'; end if;
  if p_category = 'membership' or p_split_category = 'membership'
     or exists (select 1 from settings where p_amount in (fee_full_sek, fee_supporting_sek)) then
    raise exception 'Membership fees are confirmed one member at a time, under Membership fees';
  end if;
  if p_from is null or p_to is null or p_from > p_to then raise exception 'Give both dates'; end if;
  if p_split_amount is not null then
    if p_split_amount <= 0 or p_split_amount >= p_amount then raise exception 'The split amount must be more than zero and less than the line'; end if;
    if not exists (select 1 from ledger_categories where code = p_split_category and kind = 'income' and active) then raise exception 'Pick what the split part was for'; end if;
  end if;
  create temporary table if not exists _bank_picked (id uuid primary key) on commit drop;
  truncate _bank_picked;
  insert into _bank_picked
  select t.id from bank_transactions t
   where t.status = 'unmatched' and t.amount_sek = p_amount and t.payment_id is null
     and t.booked_on between p_from and p_to
     and not coalesce(t.own_notes ilike '%member%', false)
     for update;
  get diagnostics v_n = row_count;
  if p_split_amount is not null then
    insert into bank_parts (tx_id, amount_sek, kind, category_code, batch_id, created_by)
    select id, p_split_amount, 'category', p_split_category, v_batch, current_member_id() from _bank_picked;
  end if;
  insert into bank_parts (tx_id, amount_sek, kind, category_code, batch_id, created_by)
  select id, p_amount - coalesce(p_split_amount, 0), 'category', p_category, v_batch, current_member_id() from _bank_picked;
  update bank_transactions t set status = 'sorted', category_code = null, decided_at = now(), decided_by = current_member_id()
   where t.id in (select id from _bank_picked);
  return jsonb_build_object('sorted', v_n, 'batch', v_batch);
end $$;

create or replace function bank_batches()
returns table (batch_id uuid, n int, what text, total_sek numeric, made_at timestamptz)
language sql stable security definer set search_path = public as $$
  select p.batch_id, count(distinct p.tx_id)::int,
         string_agg(distinct case when p.kind = 'membership' then 'Membership fee' else c.name end, ' · '),
         sum(p.amount_sek), min(p.created_at)
    from bank_parts p join ledger_categories c on c.code = p.category_code
   where can_use_payments() and p.batch_id is not null
   group by p.batch_id
   order by min(p.created_at) desc
   limit 20;
$$;

create or replace function bank_unsort_batch(p_batch uuid) returns int
language plpgsql security definer set search_path = public as $$
declare
  r   record;
  v_n int := 0;
begin
  if not can_use_payments() then raise exception 'Treasurer or Admin only'; end if;
  for r in select distinct tx_id from bank_parts where batch_id = p_batch loop
    perform bank_unsort(r.tx_id);
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;
