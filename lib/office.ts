/** Office (v20) — types and the reader for the member list pasted from minhwa.org. No database calls here. */

export type OfficeMember = {
  id: string; name: string; phone: string | null; email: string | null; roles: string[] | null; active: boolean; logged_in: boolean;
  member_type: "full" | "supporting"; applied_on: string | null; joined_on: string | null; language: string | null; board: boolean;
  left_on: string | null; web_email: string | null; web_status: string | null; note: string | null; in_register: boolean; full_name: string | null; register_status: "member" | "pending";
  period_start: string | null; period_end: string | null;
  period_state: "none" | "expired" | "ending" | "active";
  id_state: "ok" | "none" | "missing" | "century" | "checksum" | "duplicate";
};

export type ImportRow = {
  id: string; line: number; member_type: "full" | "supporting"; name: string; email: string | null; phone: string | null; has_id: boolean;
  web_status: string | null; applied_on: string | null; approved_on: string | null; suggested_member_id: string | null;
  match_reason: "phone" | "email" | "name" | null; flags: string[]; decision: "pending" | "link" | "create" | "skip";
  member_id: string | null; result: string | null; applied_at: string | null;
};

export type PeriodSuggestion = {
  member_id: string; member_name: string; member_type: string; tx_id: string; booked_on: string; amount_sek: number;
  counterparty: string | null; own_notes: string | null; strength: "note" | "amount";
};

export const PERIOD_LABEL: Record<OfficeMember["period_state"], string> = { none: "No period", expired: "Expired", ending: "Ending soon", active: "Active" };
export const PERIOD_CLASS: Record<OfficeMember["period_state"], string> = { none: "", expired: "bad", ending: "warn", active: "good" };

/** How the identity number stands — words only, never the number. */
export const ID_LABEL: Record<OfficeMember["id_state"], string> = {
  ok: "ID ok", none: "No ID on file", missing: "ID missing", century: "ID: century?", checksum: "ID: check digits", duplicate: "ID: same as another member",
};
export const idNeedsCheck = (s: OfficeMember["id_state"]) => s !== "ok" && s !== "none";

export const FLAG_LABEL: Record<string, string> = {
  no_phone: "No phone", id_missing: "ID missing", id_century: "ID: century?", id_checksum: "ID: check digits", id_duplicate: "Same ID on another row",
  email_shared: "E-mail used twice", rejected: "Rejected on the website", name_only: "Matched by name only",
};

export const FILTERS = [
  { key: "all", label: "All" }, { key: "active", label: "Active" }, { key: "ending", label: "Ending soon" }, { key: "expired", label: "Expired" },
  { key: "none", label: "No period" }, { key: "pending", label: "Pending" }, { key: "supporting", label: "Supporting" }, { key: "check", label: "Needs check" },
  { key: "nophone", label: "No phone" }, { key: "outside", label: "Not in register" },
] as const;
export type FilterKey = (typeof FILTERS)[number]["key"];

/** In the register as a member — not a pending application. */
export const isMember = (m: OfficeMember) => m.in_register && m.register_status !== "pending";

export function matchesFilter(m: OfficeMember, f: FilterKey): boolean {
  switch (f) {
    case "active": return isMember(m) && m.period_state === "active";
    case "ending": return isMember(m) && m.period_state === "ending";
    case "expired": return isMember(m) && m.period_state === "expired";
    case "none": return isMember(m) && m.period_state === "none";
    case "pending": return m.register_status === "pending";
    case "supporting": return m.member_type === "supporting";
    case "check": return idNeedsCheck(m.id_state);
    case "nophone": return !m.phone;
    case "outside": return !m.in_register;
    default: return true;
  }
}

/* ───────── the pasted list ───────── */

export type PastedRow = { name: string; email: string; phone: string; personnummer: string; status: string; applied_on: string | null; approved_on: string | null };

const STATUSES = new Set(["active", "pending", "rejected", "imported", "invited", "renewal pending", "none"]);
const BADGES = new Set(["admin", "super admin", "instructor"]);
const ACTIONS = new Set(["make instructor", "remove instructor"]);
const HEADERS = new Set(["first name / last name", "email", "phone", "personnummer", "birthday", "status", "admin.applied", "applied", "applied date", "approved date", "actions", "donations"]);
const DASH = /^[—–-]$/;
const isDmy = (t: string) => /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(t);
const dmyToIso = (t: string | undefined): string | null => {
  if (!t || !isDmy(t)) return null;
  const [d, m, y] = t.split("/").map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
};

/** "AngelaChong" → "Angela Chong" · "Ji-SunLundbom" → "Ji-Sun Lundbom". Names already spaced stay as they are. */
export function spaceName(raw: string): string {
  return raw.replace(/([a-zà-öø-ÿ])([A-ZÀ-ÖØ-Þ])/g, "$1 $2").replace(/\s+/g, " ").trim();
}

/**
 * Read the Members List copied from minhwa.org (Admin Tools → Members List → select the table → copy).
 * The copy comes as cells split by tabs and line breaks, with a name's badges on lines of their own, so this
 * reads it as one stream of cells: a row is found by its status cell followed by the "applied" date; the four
 * cells before the status are e-mail · phone · identity number · birthday (an empty cell is "—"); whatever
 * stands between the previous row and those four is the name.
 */
export function parseMembersPaste(text: string): PastedRow[] {
  const cells = text.split(/[\t\r\n]+/).map((c) => c.trim()).filter(Boolean);
  const rows: PastedRow[] = [];
  let from = 0;
  for (let i = 0; i < cells.length; i++) {
    if (!STATUSES.has(cells[i].toLowerCase()) || !isDmy(cells[i + 1] ?? "")) continue;
    if (i - from < 5) { from = i + 2; continue; }
    const cell = (k: number) => (DASH.test(cells[k]) ? "" : cells[k]);
    const [email, phone, pn] = [cell(i - 4), cell(i - 3), cell(i - 2)];
    // the name stands after the last cell that is page furniture (a column heading, a "Pending (3)" pill, the previous row's button)
    let start = from;
    for (let k = from; k < i - 4; k++) {
      const l = cells[k].toLowerCase();
      if (HEADERS.has(l) || ACTIONS.has(l) || /\(\d+\)$/.test(cells[k])) start = k + 1;
    }
    const nameCells = cells.slice(start, i - 4).filter((c) => !BADGES.has(c.toLowerCase()) && !DASH.test(c));
    const approved = isDmy(cells[i + 2] ?? "") ? cells[i + 2] : undefined;
    from = i + (approved ? 3 : 2);
    const name = spaceName(nameCells.join(" ").replace(/(\s+(super admin|admin|instructor))+$/i, ""));
    // the four cells must look like what they are — otherwise the copy lost a column and the row is not trusted
    const okEmail = email === "" || /@/.test(email);
    const okPhone = phone === "" || /^[+\d][\d\s-]{5,}$/.test(phone);
    const okPn = pn === "" || /^\d{6,8}-?\d{4}$/.test(pn);
    if (!name || !okEmail || !okPhone || !okPn) continue;
    rows.push({ name, email, phone, personnummer: pn, status: cells[i], applied_on: dmyToIso(cells[i + 1]), approved_on: dmyToIso(approved) });
  }
  return rows;
}

/* ───────── a pasted list of fee dates (v20.1) ───────── */

export type PastedPeriod = { line: number; name: string; date: string | null; fee: number | null; note: string | null; status: string | null };
export type PeriodPreviewRow = PastedPeriod & {
  member_id: string | null; member_name: string | null; matches: number; latest_start: string | null; latest_end: string | null;
};

/** "2026-02-22" · "2026/02/22" · "22/02/2026" · "22.02.2026" → "2026-02-22"; anything else → null. */
export function toIsoDate(raw: string): string | null {
  const t = raw.trim();
  let y: number, m: number, d: number;
  let x = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(t);
  if (x) { y = +x[1]; m = +x[2]; d = +x[3]; }
  else if ((x = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/.exec(t))) { d = +x[1]; m = +x[2]; y = +x[3]; }
  else return null;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/**
 * Read rows copied from a sheet: the first column is the member's name, the second the day the fee was paid.
 * A heading row (its second cell is not a date) is used to find the optional columns: note (메모 / note),
 * amount (금액 / amount / fee / kr) and status (상태 / status). Without a heading only name and date are read.
 * A row without a date is kept (date null) so the preview can say so.
 */
export function parsePeriodPaste(text: string): PastedPeriod[] {
  const lines = text.split(/\r?\n/).map((l) => l.split("\t").map((c) => c.trim())).filter((c) => c.some(Boolean));
  if (lines.length === 0) return [];
  let noteCol = -1, feeCol = -1, statusCol = -1, startAt = 0;
  const head = lines[0];
  if (head.length >= 2 && head[1] !== "" && !toIsoDate(head[1])) {
    head.forEach((h, i) => {
      if (i < 2) return;
      if (noteCol < 0 && /메모|note|comment/i.test(h)) noteCol = i;
      else if (feeCol < 0 && /금액|amount|fee|\bkr\b|belopp/i.test(h)) feeCol = i;
      else if (statusCol < 0 && /상태|status/i.test(h)) statusCol = i;
    });
    startAt = 1;
  }
  const out: PastedPeriod[] = [];
  for (let i = startAt; i < lines.length; i++) {
    const c = lines[i];
    const name = (c[0] ?? "").replace(/\s+/g, " ").trim();
    if (!name) continue;
    const feeRaw = feeCol >= 0 ? (c[feeCol] ?? "").replace(/[^\d]/g, "") : "";
    out.push({
      line: i + 1, name, date: toIsoDate(c[1] ?? ""),
      fee: feeRaw && +feeRaw > 0 && +feeRaw <= 100000 ? +feeRaw : null,
      note: noteCol >= 0 && c[noteCol] ? c[noteCol].slice(0, 200) : null,
      status: statusCol >= 0 && c[statusCol] ? c[statusCol].slice(0, 40) : null,
    });
  }
  return out;
}
