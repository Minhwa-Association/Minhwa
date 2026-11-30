-- v23.1 — one phone, one member row
--
-- "+46 0762 46 99 57" (country code AND the leading 0) was kept as +460762469957,
-- a different number from +46762469957, so logging in that way made a second
-- member row (Hajin, 2026-10-28). norm_phone now drops a 0 right after +46,
-- the same as lib/phone.ts. Run this in Supabase before the code goes live.

create or replace function norm_phone(p text) returns text
language sql immutable as $$
  select case when n like '+460%' then '+46' || substr(n, 5) else n end
  from (
    select case
      when p is null then null
      when d like '00%' then '+' || substr(d, 3)
      when d like '0%'  then '+46' || substr(d, 2)
      when d like '+%'  then d
      when length(d) = 9 and d like '7%' then '+46' || d
      else '+' || d end as n
    from (select regexp_replace(p, '[^0-9+]', '', 'g') as d) x
  ) y;
$$;
