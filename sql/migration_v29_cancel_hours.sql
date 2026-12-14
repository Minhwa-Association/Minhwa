-- Migration v29 — free cancellation until N hours before the session starts (2026-12-14)
--
-- Before: members could cancel for free until N days before the session (settings.cancel_deadline_days, 1 = the
-- day before), counted by date in UTC. Now: until N hours before the session's start time, Stockholm time
-- (settings.cancel_deadline_hours, set to 6). Example: Tuesday 10:00 session → free until Tuesday 04:00;
-- evening 17:00 → until 11:00 the same day.
--
-- Nothing else changes: what was paid comes back as credits, an unpaid seat from the waiting list can still be
-- declined any time, the admin can always cancel. cancel_deadline_days stays in the table but is no longer used.
--
-- Run once in the Supabase SQL editor, after v16.2. Safe to run again.

do $$
begin
  if not exists (select 1 from information_schema.columns where table_name = 'payments' and column_name = 'credited_sek') then
    raise exception 'Run migration_v16_2_cancel_credits.sql first';
  end if;
end $$;

alter table settings add column if not exists cancel_deadline_hours int not null default 6;
alter table settings drop constraint if exists settings_cancel_hours_check;
alter table settings add constraint settings_cancel_hours_check check (cancel_deadline_hours between 0 and 336);

-- cancel_booking as in v16.2, only the deadline check changes
create or replace function cancel_booking(p_booking_id uuid)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_b      bookings%rowtype;
  v_set    settings%rowtype;
  v_p      payments%rowtype;
  v_unpaid boolean;
  v_start  time;
begin
  select * into v_b from bookings where id = p_booking_id for update;
  if not found then raise exception 'Booking not found'; end if;
  if v_b.status <> 'booked' then return null; end if;                 -- already cancelled (a second tap)
  select * into v_set from settings where id = 1;
  if v_b.member_id is distinct from current_member_id() and not is_admin() then
    raise exception 'Not your booking';
  end if;
  select start_time into v_start from slots where id = v_b.slot_id;
  select * into v_p from payments where id = v_b.payment_id;
  v_unpaid := (not found) or (v_p.status = 'pending');
  if not is_admin()
     and not (v_b.promoted_at is not null and v_unpaid)
     and now() > ((v_b.date + v_start) at time zone 'Europe/Stockholm')
                 - make_interval(hours => v_set.cancel_deadline_hours) then
    raise exception 'Too late to cancel for free — cancelling is free until % hours before the session starts', v_set.cancel_deadline_hours;
  end if;
  perform 1 from slots where id = v_b.slot_id for update;           -- same lock as book_seat
  update bookings set status = 'cancelled', cancelled_at = now() where id = p_booking_id;
  -- not paid → cancelled (credits on it come back through the v14 trigger). If the money turns up in the bank
  -- after all, the line can still find this payment (v16.2) and confirming it gives the credits.
  update payments set status = 'cancelled' where id = v_b.payment_id and status = 'pending';
  select * into v_p from payments where id = v_b.payment_id;
  -- "I have paid", not confirmed yet (v16.2): stays claimed so the bank line can still find it. Credits on it
  -- come back now; the Swish part comes back as credits when the treasurer confirms it.
  if v_p.id is not null and v_p.status = 'claimed' and v_p.credit_sek > v_p.credit_returned_sek then
    perform credits_return(v_p.id, v_p.credit_sek - v_p.credit_returned_sek, 'booking cancelled');
  end if;
  -- confirmed (v16.2): everything comes back as credits — the credits on it and the Swish part
  if v_p.id is not null and v_p.status = 'confirmed' then
    perform seat_paid_to_credits(v_p.id);
    if v_p.amount_sek = 0 then
      update payments set status = 'refunded', refunded_at = now() where id = v_p.id;   -- nothing was paid with Swish
    end if;
  end if;
  return waitlist_fill(v_b.slot_id, v_b.date);
end $$;

