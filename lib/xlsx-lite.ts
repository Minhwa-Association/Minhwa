import { inflateRawSync } from "node:zlib";

/**
 * A small reader for Excel workbooks (.xlsx) — just enough to turn a bank statement kept in a sheet into
 * tab-separated lines for the statement parser. No formulas are evaluated (the saved value is read),
 * no formatting is kept; dates come out as YYYY-MM-DD and numbers with a point. Server only (node:zlib).
 */

/** .xlsx is a zip archive: it starts with "PK\x03\x04". */
export function isXlsx(bytes: ArrayBuffer | Uint8Array): boolean {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
}

/** The old binary .xls format (and anything else Office wrote before 2007) starts with D0 CF 11 E0. */
export function isOldXls(bytes: ArrayBuffer | Uint8Array): boolean {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return b.length > 4 && b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0;
}

/** Read the files inside a zip archive (stored or deflated entries; no ZIP64, no encryption). */
function unzip(buf: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("Not a workbook this app can read");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (!/\.(xml|rels)$/i.test(name)) continue;                       // pictures and the rest are of no use here
    if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) continue;
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + compSize);
    if (method === 0) files.set(name, Buffer.from(data));
    else if (method === 8) files.set(name, inflateRawSync(data, { maxOutputLength: 64 * 1024 * 1024 }));
  }
  return files;
}

function unescapeXml(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, e: string) => {
    if (e === "amp") return "&";
    if (e === "lt") return "<";
    if (e === "gt") return ">";
    if (e === "quot") return '"';
    if (e === "apos") return "'";
    const code = e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(code) ? String.fromCodePoint(code) : "";
  });
}

/** All the <t> text inside one string item, without the phonetic runs. */
function textOf(xml: string): string {
  const clean = xml.replace(/<rPh[\s\S]*?<\/rPh>/g, "");
  let out = "";
  for (const m of clean.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) out += unescapeXml(m[1]);
  return out;
}

const BUILTIN_DATE = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);

/** A custom number format is a date/time format when, outside "quoted text" and [brackets], it uses y, d, m, h or s. */
function isDateCode(code: string): boolean {
  const bare = code.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "").replace(/\\./g, "");
  return /[ydmhs]/i.test(bare) && !/^[#0?,.\s%Ee+\-]*$/.test(bare);
}

function colIndex(ref: string): number {
  let n = 0;
  for (const ch of ref) {
    const c = ch.charCodeAt(0);
    if (c >= 65 && c <= 90) n = n * 26 + (c - 64);
    else if (c >= 97 && c <= 122) n = n * 26 + (c - 96);
    else break;
  }
  return n - 1;
}

function serialToIso(serial: number, date1904: boolean): string | null {
  if (!Number.isFinite(serial) || serial < 1 || serial > 200000) return null;
  const base = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const d = new Date(base + Math.floor(serial) * 86400000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

function numberText(v: string): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return v;
  if (Number.isInteger(n)) return String(n);
  return String(Math.round(n * 100) / 100);                             // 299.99999999 → 300, 4924.6 stays
}

export type XlsxSheet = { rows: string[][]; name: string };

/** Every worksheet as rows of cell texts. */
export function readXlsx(bytes: ArrayBuffer | Uint8Array): XlsxSheet[] {
  const buf = Buffer.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  const files = unzip(buf);
  const xml = (name: string) => files.get(name)?.toString("utf8") ?? "";

  const shared: string[] = [];
  for (const m of xml("xl/sharedStrings.xml").matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)) shared.push(m[1] ? textOf(m[1]) : "");

  // which cell styles show a date
  const styles = xml("xl/styles.xml");
  const custom = new Map<number, string>();
  for (const m of styles.matchAll(/<numFmt\s+[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g)) custom.set(+m[1], unescapeXml(m[2]));
  const xfs = /<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles)?.[1] ?? "";
  const dateStyle: boolean[] = [];
  for (const m of xfs.matchAll(/<xf\s+([^>]*?)\/?>/g)) {
    const id = +(/numFmtId="(\d+)"/.exec(m[1])?.[1] ?? "0");
    dateStyle.push(BUILTIN_DATE.has(id) || (custom.has(id) && isDateCode(custom.get(id) as string)));
  }
  const date1904 = /<workbookPr[^>]*date1904="(1|true)"/.test(xml("xl/workbook.xml"));

  const sheets: XlsxSheet[] = [];
  const names = [...files.keys()].filter((n) => /^xl\/worksheets\/[^/]+\.xml$/.test(n)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  for (const name of names) {
    const rows: string[][] = [];
    for (const r of xml(name).matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells: string[] = [];
      let next = 0;
      for (const c of r[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = c[1];
        const ref = /\br="([A-Za-z]+)\d+"/.exec(attrs)?.[1];
        const col = ref ? colIndex(ref) : next;
        next = col + 1;
        const type = /\bt="([^"]+)"/.exec(attrs)?.[1] ?? "n";
        const style = +(/\bs="(\d+)"/.exec(attrs)?.[1] ?? "0");
        const body = c[2] ?? "";
        const v = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(body)?.[1];
        let text = "";
        if (type === "s") text = v !== undefined ? (shared[+v] ?? "") : "";
        else if (type === "inlineStr") text = textOf(body);
        else if (type === "str") text = v !== undefined ? unescapeXml(v) : "";
        else if (type === "b") text = v === "1" ? "TRUE" : "FALSE";
        else if (type === "e") text = "";
        else if (type === "d") text = (v ?? "").slice(0, 10);
        else if (v !== undefined) text = dateStyle[style] ? (serialToIso(Number(v), date1904) ?? numberText(v)) : numberText(v);
        while (cells.length < col) cells.push("");
        cells[col] = text.replace(/[\t\r\n]+/g, " ").trim();
      }
      if (cells.some(Boolean)) rows.push(cells);
    }
    sheets.push({ rows, name });
  }
  return sheets;
}

/**
 * The workbook as statement text: the sheet with the most rows, one line per row, cells split by tabs
 * (every row padded to the same width, so empty cells keep their place).
 */
export function xlsxToStatementText(bytes: ArrayBuffer | Uint8Array): string {
  const sheets = readXlsx(bytes).filter((s) => s.rows.length > 0);
  if (sheets.length === 0) return "";
  const sheet = sheets.reduce((a, b) => (b.rows.length > a.rows.length ? b : a));
  const width = sheet.rows.reduce((w, r) => Math.max(w, r.length), 0);
  return sheet.rows.map((r) => { const c = r.slice(); while (c.length < width) c.push(""); return c.join("\t"); }).join("\n");
}
