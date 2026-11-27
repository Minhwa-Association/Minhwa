-- Migration v22 — Bank lines sorted once, used by the treasurer and the office (2026-11-27)
-- Run once in Supabase SQL Editor (after v20.4). Safe to run again.
--
-- An incoming bank line that is not an app payment (seat, pass, Store order) is sorted into PARTS:
--   * a membership fee for a member  → a membership period from the day the money came, and the
--     member is no longer "pending"
--   * an income category (material sold, course fee, grant, gift …), with or without a member
-- One line may be several parts — "1 400 kr = two membership fees + 800 kr material" — as long as the
-- parts add up to the line. Tax check counts the parts; the office sees only the periods.
--   * bank_parts            — the parts of a sorted line
--   * bank_payers           — remembered: this bank name also pays the fee for that member
--   * bank_transactions     — status 'sorted'; not_fee (looked like a fee, a person said it is not)
--   * bank_fee_suggestions() — unsorted incoming lines that look like a membership fee, with whose
--   * bank_sort() / bank_unsort() / bank_not_fee() / bank_member_options()
--   * tax_watch() counts parts; membership_confirm() with a bank line sorts that line

do $$
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'member_details' and column_name = 'register_status') then
    raise exception 'Run migration_v20_4_pending.sql first';
  end if;
end $$;

-- ───────────────────────── 1. tables ─────────────────────────
alter table bank_transactions drop constraint if exists bank_transactions_status_check;
alter table bank_transactions add constraint bank_transactions_status_check
  check (status in ('unmatched','suggested','matched','confirmed','ignored','outgoing','sorted'));
alter table bank_transactions add column if not exists not_fee boolean not null default false;

-- one line can carry the fee of several members
drop index if exists memberships_bank_tx_unique;
create unique index if not exists memberships_bank_tx_member on memberships (bank_tx_id, member_id) where bank_tx_id is not null;

create table if not exists bank_parts (
  id             uuid primary key default gen_random_uuid(),
  tx_id          uuid not null references bank_transactions(id) on delete cascade,
  amount_sek     numeric(12,2) not null check (amount_sek > 0),
  kind           text not null check (kind in ('membership','category')),
  category_code  text not null references ledger_categories(code),
  member_id      uuid references members(id) on delete set null,
  membership_id  uuid references memberships(id) on delete set null,
  note           text,
  created_by     uuid references members(id) on delete set null,
  created_at     timestamptz not null default now()
);
create index if not exists bank_parts_tx on bank_parts (tx_id);

create table if not exists bank_payers (
  bank_key    text not null,                                  -- name_key() of the name the bank shows
  purpose     text not null default 'membership' check (purpose in ('membership')),
  member_id   uuid not null references members(id) on delete cascade,
  created_by  uuid references members(id) on delete set null,
  created_at  timestamptz not null default now(),
  primary key (bank_key, purpose, member_id)
);

alter table bank_parts  enable row level security;
alter table bank_payers enable row level security;
drop policy if exists bank_parts_read on bank_parts;
create policy bank_parts_read on bank_parts for select using (can_use_payments());
drop policy if exists bank_payers_read on bank_payers;
create policy bank_payers_read on bank_payers for select using (can_use_payments());

-- ───────────────────────── 2. who is who ─────────────────────────
-- members to choose from, by the name the register knows them by
create or replace function bank_member_options()
returns table (id uuid, label text)
language sql stable security definer set search_path = public as $$
  select m.id, case when d.full_name is not null and lower(d.full_name) <> lower(m.name) then d.full_name || ' (' || m.name || ')' else m.name end
    from members m left join member_details d on d.member_id = m.id
   where can_use_payments() and m.active
   order by lower(coalesce(d.full_name, m.name));
$$;

-- Unsorted incoming lines that look like a membership fee: the amount is a fee, or the bank note says so.
-- member_id is filled when exactly one member fits the name, or the name is remembered as paying for one member.
create or replace function bank_fee_suggestions()
returns table (tx_id uuid, booked_on date, amount_sek numeric, counterparty text, title text, own_notes text,
               member_id uuid, member_name text, reason text, fits int)
language sql stable security definer set search_path = public as $$
  select t.id, t.booked_on, t.amount_sek, t.counterparty, t.title, t.own_notes,
         case when c.n = 1 then c.id end,
         case when c.n = 1 then c.name end,
         case when c.n = 1 and c.by_name = 1 then 'name' when c.n = 1 then 'payer' when c.n = 0 then 'nobody' else 'several' end,
         c.n::int
    from bank_transactions t
    cross join settings s
    cross join lateral (
      -- everyone this bank name could be paying for: the member with that name, and members it is remembered to pay for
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
   order by t.booked_on desc, t.imported_at desc;
$$;

-- ───────────────────────── 3. sort / unsort ─────────────────────────
-- p_parts: [{ kind: 'membership' | 'category', amount, member_id?, category_code?, note? }] — must add up to the line.
create or replace function bank_sort(p_tx uuid, p_parts jsonb, p_remember boolean default true) returns jsonb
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
      if exists (select 1 from memberships where member_id = v_member and starts_on = t.booked_on) then
        raise exception 'That member already has a period starting % — look at their page first', t.booked_on;
      end if;
      v_type := coalesce((select member_type from member_details where member_id = v_member), 'full');
      insert into memberships (member_id, member_type, starts_on, ends_on, fee_sek, bank_tx_id, source, note, created_by)
      values (v_member, v_type, t.booked_on, (t.booked_on + make_interval(months => v_months))::date, v_amount::int, t.id, 'bank',
              nullif(left(trim(coalesce(r->>'note', '')), 200), ''), current_member_id())
      returning id into v_ms;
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
    insert into bank_parts (tx_id, amount_sek, kind, category_code, member_id, membership_id, note, created_by)
    values (t.id, v_amount, v_kind, v_code, v_member, v_ms, nullif(left(trim(coalesce(r->>'note', '')), 200), ''), current_member_id());
  end loop;

  update bank_transactions set status = 'sorted', category_code = null, decided_at = now(), decided_by = current_member_id() where id = t.id;
  return jsonb_build_object('fees', v_fees, 'categories', v_cats, 'membership_id', v_first_ms);
end $$;

-- Take a sorted line apart again: its parts go, and so do the membership periods that came from it.
create or replace function bank_unsort(p_tx uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not (can_use_payments() or office_admin()) then raise exception 'Treasurer or Admin only'; end if;
  if not exists (select 1 from bank_transactions where id = p_tx and status = 'sorted') then raise exception 'That line is not sorted'; end if;
  delete from memberships where bank_tx_id = p_tx and source = 'bank' and payment_id is null;
  delete from bank_parts where tx_id = p_tx;
  update bank_transactions set status = 'unmatched', decided_at = null, decided_by = null where id = p_tx;
end $$;

create or replace function bank_not_fee(p_tx uuid, p_not boolean default true) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not can_use_payments() then raise exception 'Treasurer or Admin only'; end if;
  update bank_transactions set not_fee = p_not where id = p_tx and status = 'unmatched';
  if not found then raise exception 'That line is already accounted for'; end if;
end $$;

-- ───────────────────────── 4. the office side goes through the same door ─────────────────────────
-- Confirm a period: from a bank line (the line is sorted as that member's fee) or from a date typed by hand.
create or replace function membership_confirm(p_member uuid, p_tx uuid default null, p_start date default null,
                                              p_type text default null, p_fee int default null, p_note text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_type   text := coalesce(nullif(p_type, ''), (select member_type from member_details where member_id = p_member), 'full');
  v_months int := (select membership_months from settings where id = 1);
  v_amount numeric;
  v_id     uuid;
begin
  if not (can_use_payments() or office_admin()) then raise exception 'Admin or Treasurer only'; end if;
  if v_type not in ('full','supporting') then raise exception 'Unknown member type'; end if;
  if not exists (select 1 from members where id = p_member) then raise exception 'No such member'; end if;
  if p_tx is not null then
    select amount_sek into v_amount from bank_transactions where id = p_tx and amount_sek > 0;
    if v_amount is null then raise exception 'That bank line is not there'; end if;
    return (bank_sort(p_tx, jsonb_build_array(jsonb_build_object('kind', 'membership', 'amount', v_amount, 'member_id', p_member, 'note', p_note)))->>'membership_id')::uuid;
  end if;
  if p_start is null then raise exception 'A start date is needed'; end if;
  if p_start > current_date + 31 then raise exception 'The start date is too far ahead'; end if;
  insert into memberships (member_id, member_type, starts_on, ends_on, fee_sek, source, note, created_by)
  values (p_member, v_type, p_start, (p_start + make_interval(months => v_months))::date, p_fee, 'manual', nullif(trim(coalesce(p_note, '')), ''), current_member_id())
  returning id into v_id;
  insert into member_details (member_id, member_type, updated_by) values (p_member, v_type, current_member_id())
  on conflict (member_id) do update set register_status = 'member', updated_at = now() where member_details.register_status = 'pending';
  return v_id;
end $$;

create or replace function membership_remove(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not (can_use_payments() or office_admin()) then raise exception 'Admin or Treasurer only'; end if;
  if exists (select 1 from bank_parts where membership_id = p_id) then
    raise exception 'This period comes from a bank line — undo that line under Payments → Bank lines';
  end if;
  delete from memberships where id = p_id and payment_id is null;
  if not found then raise exception 'Not there, or it was paid in the app (take the payment back instead)'; end if;
end $$;

-- only lines still waiting are offered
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
     and t.status = 'unmatched'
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

-- ───────────────────────── 5. Tax check counts the parts ─────────────────────────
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
    from src s join ledger_categories c on c.code = s.code
   group by c.code, c.name, c.bas, c.tax_class, s.source, c.sort
   order by c.sort, s.source;
end $$;

create or replace function tax_watch_years() returns setof int
language sql stable security definer set search_path = public as $$
  select y from (
    select tax_year(current_date) as y
    union select tax_year(confirmed_at::date) from payments where status = 'confirmed' and confirmed_at is not null
    union select tax_year(booked_on) from bank_transactions where payment_id is null and category_code is not null and amount_sek > 0
    union select tax_year(t.booked_on) from bank_parts bp join bank_transactions t on t.id = bp.tx_id
    union select tax_year(booked_on) from tax_income_entries
  ) t where can_use_payments() order by y desc
$$;
