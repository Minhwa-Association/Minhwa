-- v23.2 — no pass for the month that is ending once next month's pass is on sale (2026-11-30)
-- Run once in Supabase SQL Editor before the code goes live. Safe to run again.
--
-- On 30 November Hajin bought November's Crew pass (one day left) by mistake, then December's.
-- From the day next month's pass goes on sale (pass_presale_days before it starts; 7 today) until the
-- month ends, this month's pass can no longer be bought:
--   * pass_offer(): this month's row has open = false in that week (the app hides it, unless the member
--     already has that pass, and opens on next month)
--   * buy_pass(): refuses this month's pass in that week, also from an old link
-- A member who already has this month's pass keeps it; nothing else changes.

create or replace function pass_offer() returns table (period_start date, period_end date, buy_from date, open boolean)
language sql stable security definer set search_path = public as $$
  with s as (select * from settings where id = 1),
       cur as (select greatest(pass_period_start(current_date), (select passes_from from s)) as st)
  select st, pass_period_end(st), st - (select pass_presale_days from s),
         current_date between st - (select pass_presale_days from s) and pass_period_end(st)
         -- the period running today closes once the next one is on sale
         and not (st <= current_date
                  and current_date >= pass_period_end(st) + 1 - (select pass_presale_days from s))
    from (select st from cur
          union select (st + interval '1 month')::date from cur where st <= current_date) x
   order by 1;
$$;

create or replace function buy_pass(p_kind text, p_period_start date default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_me    uuid := current_member_id();
  v_m     members%rowtype;
  v_set   settings%rowtype;
  v_start date;
  v_end   date;
  v_old   passes%rowtype;
  v_oldst text;
  v_price int;
  v_code  text;
  v_pay   uuid;
  v_id    uuid;
begin
  if v_me is null then raise exception 'Not logged in'; end if;
  if p_kind not in ('twice','unlimited','crew') then raise exception 'Unknown pass'; end if;
  select * into v_m from members where id = v_me for update;          -- one purchase at a time per member
  select * into v_set from settings where id = 1;
  v_start := coalesce(p_period_start, pass_period_start(current_date));
  if v_start <> pass_period_start(v_start) then raise exception 'That is not the first day of a pass period'; end if;
  if v_start < v_set.passes_from then
    raise exception 'Monthly passes start on %', to_char(v_set.passes_from, 'FMDD FMMonth YYYY');
  end if;
  v_end := pass_period_end(v_start);
  if current_date > v_end then raise exception 'That period is over'; end if;
  if current_date < v_start - v_set.pass_presale_days then
    raise exception 'The pass from % can be bought from %', to_char(v_start, 'FMDD FMMonth'),
                    to_char(v_start - v_set.pass_presale_days, 'FMDD FMMonth');
  end if;
  -- v23.2: the last week of a period (next period on sale) — no new pass for the period that is ending
  if v_start <= current_date and current_date >= v_end + 1 - v_set.pass_presale_days then
    raise exception 'Passes for this period are no longer sold in its last week — buy the one from %',
                    to_char(v_end + 1, 'FMDD FMMonth');
  end if;
  if p_kind = 'crew' and (v_m.crew_rate_until is null or v_m.crew_rate_until < current_date) then
    raise exception 'The Crew rate is not active for you — ask the admin';
  end if;

  select * into v_old from passes where member_id = v_me and period_start = v_start and status = 'active';
  if found then
    select status into v_oldst from payments where id = v_old.payment_id;
    if v_old.kind = p_kind then return v_old.id; end if;
    if v_oldst <> 'pending' then
      raise exception 'You already have a % pass for this period', pass_label(v_old.kind);
    end if;
    update payments set status = 'cancelled' where id = v_old.payment_id;   -- the trigger closes the old pass
  end if;

  v_price := case p_kind when 'twice' then v_set.pass_twice_sek when 'unlimited' then v_set.pass_unlimited_sek else v_set.pass_crew_sek end;
  v_code := next_payment_code('pass');
  insert into payments (member_id, kind, amount_sek, code, note)
  values (v_me, 'pass', v_price, v_code,
          v_code || ' Pass ' || case when v_set.pass_start_day = 1 then to_char(v_start, 'Mon') else to_char(v_start, 'DD/MM') end
                 || ' ' || case p_kind when 'twice' then 'Twice' when 'unlimited' then 'Unlimited' else 'Crew' end
                 || ' ' || v_m.name)
  returning id into v_pay;
  insert into passes (member_id, kind, period_start, period_end, price_sek, payment_id)
  values (v_me, p_kind, v_start, v_end, v_price, v_pay)
  returning id into v_id;
  update payments set ref_id = v_id where id = v_pay;
  return v_id;
end $$;
