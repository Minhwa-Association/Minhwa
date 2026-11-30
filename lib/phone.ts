/**
 * Normalise a Swedish phone number to E.164. "070-123 45 67" → "+46701234567".
 * A leading 0 written after the country code ("+46 070…", "0046 070…") is dropped,
 * so the same phone always becomes the same login (it made a second member row for
 * one member before, v23.1).
 */
export function normalisePhone(raw: string): string {
  let s = raw.replace(/[\s\-().]/g, "");
  if (s.startsWith("00")) s = "+" + s.slice(2);
  if (s.startsWith("0")) s = "+46" + s.slice(1);
  if (/^7\d{8}$/.test(s)) s = "+46" + s;
  if (!s.startsWith("+")) s = "+" + s;
  if (s.startsWith("+460")) s = "+46" + s.slice(4);
  return s;
}
