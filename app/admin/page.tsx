import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient, currentMember } from "@/lib/supabase/server";
import { hasRole } from "@/lib/roles";
import { addDays, hm, isValidISODate, mondayOf, parseISODate, shortDate, toISODate, weekLabel, WEEK_LAST, WEEKDAYS, WEEKDAYS_LONG } from "@/lib/dates";
import { paymentClass } from "@/lib/payments";
import { removedText } from "@/lib/waitlist";
import { confirmPayment, cancelBooking, leaveWaitlist } from "@/app/actions";
import { Chevron, LoadError, Notice, TopNav } from "@/app/components";
import { ConfirmButton } from "@/app/ConfirmButton";
import { loadFailed } from "@/lib/loadError";

type Booking = { id: string; slot_id: string; date: string; member_id: string; created_at: string; promoted_at: string | null; pass_id: string | null; member: { name: string } | null; payment: { id: string; code: string | null; status: string } | null };
type Waiting = { id: string; slot_id: string; date: string; created_at: string; member: { name: string } | null };
type Slot = { id: string; weekday: number; session: "day" | "evening"; start_time: string; end_time: string; capacity: number; instructor: { name: string } | null };

/** "10:00 – 16:00" when every slot of the session has the same times, else "10:00 – 16:00 · Sat 14:00 – 17:00" (the odd ones named). */
function sessionTimes(slots: Slot[], session: "day" | "evening"): string {
  const groups = new Map<string, number[]>();
  for (const s of slots.filter((x) => x.session === session)) {
    const k = `${hm(s.start_time)} – ${hm(s.end_time)}`;
    groups.set(k, [...(groups.get(k) ?? []), s.weekday]);
  }
  const sorted = [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
  return sorted.map(([k, days], i) => (i === 0 ? k : `${days.map((w) => WEEKDAYS[w - 1]).join("/")} ${k}`)).join(" · ");
}

export default async function AdminPage({ searchParams }: { searchParams: Promise<{ week?: string; error?: string; ok?: string; to?: string; cr?: string; later?: string }> }) {
  const me = await currentMember();
  if (!me) redirect("/login");
  if (!hasRole(me, "admin")) redirect("/");
  const { week, error, ok, to, cr, later } = await searchParams;
  const monday = isValidISODate(week) ? mondayOf(parseISODate(week)) : mondayOf(new Date());
  const mondayISO = toISODate(monday);
  const fridayISO = toISODate(addDays(monday, WEEK_LAST));   // the board week ends on Saturday (v19.5)
  const back = `/admin?week=${mondayISO}`;

  const supabase = await createClient();
  const [{ data: slots, error: slotsErr }, { data: bookings, error: bookingsErr }, { data: waiting, error: waitErr }, { data: settings }, { data: closureRows }] = await Promise.all([
    supabase.from("slots").select("id, weekday, session, start_time, end_time, capacity, instructor:members!slots_instructor_id_fkey(name)").order("weekday").order("session"),
    supabase.from("bookings").select("id, slot_id, date, member_id, created_at, promoted_at, pass_id, member:members(name), payment:payments(id, code, status)")
      .eq("status", "booked").gte("date", mondayISO).lte("date", fridayISO).order("created_at"),
    supabase.from("waitlist").select("id, slot_id, date, created_at, member:members(name)")
      .eq("status", "waiting").gte("date", mondayISO).lte("date", fridayISO).order("created_at"),
    supabase.from("settings").select("seat_price_sek, swish_number").eq("id", 1).single(),
    // v19.2: holidays this week
    supabase.from("closures").select("date_from, date_to, session, reason").is("reopened_at", null).lte("date_from", fridayISO).gte("date_to", mondayISO).order("created_at"),
  ]);
  const holidays = (closureRows ?? []) as { date_from: string; date_to: string; session: string | null; reason: string }[];
  const failed = loadFailed("admin", { slots: slotsErr, bookings: bookingsErr, waitlist: waitErr });
  const S = (slots ?? []) as unknown as Slot[];
  const B = (bookings ?? []) as unknown as Booking[];
  const W = (waiting ?? []) as unknown as Waiting[];
  const noticeText = ok === "cancelled" ? removedText(to, cr, later) : undefined;

  const cell = (weekday: number, session: "day" | "evening") => {
    const slot = S.find((s) => s.weekday === weekday && s.session === session);
    if (!slot) return null;
    const date = toISODate(addDays(monday, weekday - 1));
    const list = B.filter((b) => b.slot_id === slot.id && b.date === date);
    const queue = W.filter((w) => w.slot_id === slot.id && w.date === date);
    const holiday = holidays.find((c) => c.date_from <= date && c.date_to >= date && (!c.session || c.session === session))?.reason ?? null;
    const closed = !slot.instructor || !!holiday;    // v16.1: no teacher = not open for booking (0/0) · v19.2: a holiday
    const cap = closed ? 0 : slot.capacity;
    const full = !closed && list.length >= slot.capacity;
    return (
      <div className={`acell ${full ? "full" : closed ? "closed" : ""}`} key={slot.id + date}>
        <div className="row between" style={{ alignItems: "baseline" }}>
          <span className="muted small">{holiday ? <b>Holiday · {holiday}</b> : slot.instructor?.name ? `Teacher ${slot.instructor.name}` : "No teacher"}</span>
          <span className="bold" style={{ fontSize: 14 }}>{list.length}/{cap}</span>
        </div>
        {list.map((b, i) => {
          const onPass = !!b.pass_id && !b.payment;
          const st = onPass ? "confirmed" : b.payment?.status ?? "pending";
          const extra = !closed && i >= slot.capacity;
          const cls = extra ? "extra" : paymentClass(st);
          const label = onPass ? "Pass" : st === "confirmed" ? "✓" : st === "claimed" ? "Claimed" : "Unpaid";
          return (
            <div key={b.id} className={`aperson ${cls}`} style={{ cursor: "default" }} title={[b.payment?.code, b.promoted_at ? "got the seat from the waiting list" : null].filter(Boolean).join(" · ") || undefined}>
              <span>{b.member?.name ?? "Member"}{b.promoted_at ? <small title="From the waiting list"> ↑list</small> : null}</span>
              <span className="row" style={{ gap: 6 }}>
                <small>{label}{extra ? " · extra" : ""}</small>
                {st !== "confirmed" && b.payment && (
                  <form action={confirmPayment}>
                    <input type="hidden" name="payment_id" value={b.payment.id} />
                    <input type="hidden" name="back" value={back} />
                    <button className="btn line sm" style={{ minHeight: 28, padding: "0 8px", fontSize: 12 }} title="Confirm the payment (same as in Payments)">Mark paid</button>
                  </form>
                )}
                <form action={cancelBooking}>
                  <input type="hidden" name="booking_id" value={b.id} />
                  <input type="hidden" name="back" value={back} />
                  <ConfirmButton className="btn quiet sm" style={{ minHeight: 28, padding: "0 6px", fontSize: 12 }} title="Remove from this session — the seat goes to the waiting list" ariaLabel="Remove booking"
                    message={`Cancel ${b.member?.name ?? "this member"}'s seat on ${shortDate(parseISODate(b.date))}?\n\nWhat they paid comes back as credits and the seat goes to the waiting list. This can't be undone.`}>×</ConfirmButton>
                </form>
              </span>
            </div>
          );
        })}
        {Array.from({ length: Math.max(0, cap - list.length) }).map((_, k) => (
          <div key={k} className="aperson empty"><span>Open seat</span></div>
        ))}
        {queue.length > 0 && (
          <div className="awaiting">
            <div className="muted small" style={{ fontWeight: 600 }}>Waiting list</div>
            {queue.map((w, i) => (
              <div key={w.id} className="aperson wait" style={{ cursor: "default" }}>
                <span>{i + 1}. {w.member?.name ?? "Member"}</span>
                <form action={leaveWaitlist}>
                  <input type="hidden" name="waitlist_id" value={w.id} />
                  <input type="hidden" name="back" value={back} />
                  <button className="btn quiet sm" style={{ minHeight: 28, padding: "0 6px", fontSize: 12 }} title="Take off the waiting list" aria-label="Remove from waiting list">×</button>
                </form>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <main className="page wide">
      <div className="topbar">
        <div><h1>Weekly board · Admin</h1><div className="muted small">Green = confirmed in the bank (see <Link href="/payments" style={{ fontWeight: 600 }}>Payments</Link>). &ldquo;Mark paid&rdquo; confirms a payment by hand. A full slot takes a waiting list — the first in line gets a freed seat automatically (× on a booking frees it).</div></div>
        <TopNav current="admin" me={me} />
      </div>
      <div className="stack" style={{ gap: 16 }}>
        <Notice error={error} ok={ok} text={noticeText} />
        <div className="row between" style={{ flexWrap: "wrap", gap: 12 }}>
          <div className="weeknav" style={{ width: "auto", gap: 4 }}>
            <Link className="iconbtn" href={`/admin?week=${toISODate(addDays(monday, -7))}`} aria-label="Previous week"><Chevron dir="left" /></Link>
            <div className="bold" style={{ padding: "0 12px", fontSize: 16 }}>{weekLabel(monday)}</div>
            <Link className="iconbtn" href={`/admin?week=${toISODate(addDays(monday, 7))}`} aria-label="Next week"><Chevron dir="right" /></Link>
          </div>
          <div className="row">
            <Link href="/admin/settings" className="pill">Settings & teachers</Link>
            <Link href="/admin/holidays" className="pill">Holidays</Link>
            <Link href="/payments" className="pill">Payments</Link>
            <Link href="/" className="pill">Member view</Link>
          </div>
        </div>

        {failed ? <LoadError what="the board" retry={back} /> : (
        <div className="admingrid">
          <div />
          {WEEKDAYS_LONG.map((d, i) => (
            <div className="adminhead" key={d}><b>{d}</b><span className="muted small">{shortDate(addDays(monday, i))}</span></div>
          ))}
          <div className="rowlabel"><div className="bold">Day</div><div className="muted small">{sessionTimes(S, "day")}</div></div>
          {WEEKDAYS.map((_, i) => cell(i + 1, "day") ?? <div key={`d${i}`} className="acell none" />)}
          <div className="rowlabel"><div className="bold">Evening</div><div className="muted small">{sessionTimes(S, "evening")}</div></div>
          {WEEKDAYS.map((_, i) => cell(i + 1, "evening") ?? <div key={`e${i}`} className="acell none" />)}
        </div>
        )}

        <div className="legend">
          <span><i className="swatch" style={{ background: "var(--green)", borderRadius: 4 }} />Paid (confirmed)</span>
          <span><i className="swatch" style={{ background: "var(--gold)", borderRadius: 4 }} />Awaiting confirmation</span>
          <span><i className="swatch" style={{ border: "1.5px dashed var(--dash)", borderRadius: 4 }} />Open seat</span>
          <span><i className="swatch" style={{ border: "1.5px dashed var(--ink)", borderRadius: 4 }} />Waiting list</span>
          <span>&ldquo;Pass&rdquo; = covered by a monthly pass (<Link href="/payments/passes" style={{ fontWeight: 600 }}>Passes</Link>)</span>
          <span style={{ marginLeft: "auto" }}>{settings?.seat_price_sek} kr per session · Swish {settings?.swish_number}</span>
        </div>
      </div>
    </main>
  );
}
