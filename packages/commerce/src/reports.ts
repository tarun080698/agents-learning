import type { CommissionImportResult, CommissionImportRow, ReportPartner } from "@trip/protocol";
import { partnerIds, type Env } from "./config";
import { recordCommission, type CommissionStatus } from "./commissions";
import { CommerceError, type Db } from "./db";
import { toMinor } from "./money";
import { REPORT_COLUMNS, type ReportColumns, type ReportField } from "./report-columns";

/*
 * Partner commission reports (admin). A CSV export from GetYourGuide, Viator or Awin is read with the column map in
 * report-columns.ts. A dry run (the default) returns what each row would do; applying records each row with
 * recordCommission, once per (partner, external id), so importing the same file twice changes nothing the second time.
 */

export const MAX_REPORT_ROWS = 5_000;

/** Splits CSV text into rows of fields: quoted fields, doubled quotes, CRLF, a byte-order mark, and , ; or tab. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, "");
  const firstLine = src.split(/\r?\n/, 1)[0] ?? "";
  const count = (ch: string): number => {
    let n = 0;
    let quoted = false;
    for (const c of firstLine) {
      if (c === '"') quoted = !quoted;
      else if (c === ch && !quoted) n += 1;
    }
    return n;
  };
  const delim = [",", ";", "\t"].reduce((best, d) => (count(d) > count(best) ? d : best), ",");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i]!;
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { field += '"'; i += 1; }
      else if (c === '"') quoted = false;
      else field += c;
      continue;
    }
    if (c === '"' && field === "") quoted = true;
    else if (c === delim) { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i += 1;
      row.push(field);
      field = "";
      if (row.some((f) => f.trim() !== "")) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== "")) rows.push(row);
  return rows;
}

const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** "€1,234.56", "1.234,56", "12.30 EUR", "(4.50)", "-": the number, or null. */
export function parseAmount(raw: string | undefined): number | null {
  if (raw == null) return null;
  let s = raw.trim();
  if (!s || s === "-") return null;
  const negative = /^\(.*\)$/.test(s) || /^-/.test(s.replace(/[^\d.,()-]/g, ""));
  s = s.replace(/[^\d.,]/g, "");
  if (!/\d/.test(s)) return null;
  const lastDot = s.lastIndexOf(".");
  const lastComma = s.lastIndexOf(",");
  if (lastDot >= 0 && lastComma >= 0) {
    const dec = lastDot > lastComma ? "." : ",";
    s = s.replace(dec === "." ? /,/g : /\./g, "").replace(",", ".");
  } else if (lastComma >= 0) {
    // "12,50" is a decimal comma; "1,250" (three digits after) is a thousands separator.
    s = /,\d{1,2}$/.test(s) && s.split(",").length === 2 ? s.replace(",", ".") : s.replace(/,/g, "");
  } else if (lastDot >= 0 && s.split(".").length > 2) {
    s = s.replace(/\./g, "");
  }
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return negative ? -n : n;
}

/** ISO dates, or day/month/year in the partner's order (03/04/2027, 03.04.2027). */
export function parseReportDate(raw: string | undefined, order: "dmy" | "mdy"): Date | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    const d = new Date(s.length === 10 ? `${s}T12:00:00Z` : s.replace(" ", "T"));
    return Number.isFinite(d.getTime()) ? d : null;
  }
  const m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})(?:[ T](\d{1,2}):(\d{2}))?/);
  if (!m) return null;
  const [a, b] = [Number(m[1]), Number(m[2])];
  const [day, month] = order === "dmy" ? [a, b] : [b, a];
  const year = Number(m[3]!.length === 2 ? `20${m[3]}` : m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(Date.UTC(year, month - 1, day, m[4] ? Number(m[4]) : 12, m[5] ? Number(m[5]) : 0));
  return Number.isFinite(d.getTime()) ? d : null;
}

/** Which header each field was read from (null when the file has no such column). */
export function mapColumns(header: readonly string[], map: ReportColumns): Record<ReportField, number | null> {
  const index = new Map(header.map((h, i) => [norm(h), i] as const));
  const out = {} as Record<ReportField, number | null>;
  for (const [field, aliases] of Object.entries(map.columns) as [ReportField, readonly string[]][]) {
    const hit = aliases.map(norm).find((a) => index.has(a));
    out[field] = hit != null ? index.get(hit)! : null;
  }
  return out;
}

interface Normalized { line: number; externalId: string | null; status: CommissionStatus | null; commissionMinor: number | null; bookingMinor: number | null; currency: string | null; clickRef: string | null; occurredAt: Date | null; error: string | null }

function normalize(cells: readonly string[], line: number, cols: Record<ReportField, number | null>, map: ReportColumns, o: { now: Date; advertiserId: string | null }): Normalized {
  const get = (f: ReportField): string => (cols[f] == null ? "" : (cells[cols[f]!] ?? "").trim());
  const base: Normalized = { line, externalId: get("externalId") || null, status: null, commissionMinor: null, bookingMinor: null, currency: null, clickRef: null, occurredAt: null, error: null };
  const bad = (error: string): Normalized => ({ ...base, error });
  if (!base.externalId) return bad("No booking or transaction id.");
  if (base.externalId.length > 120) return bad("The id is longer than 120 characters.");
  if (o.advertiserId && cols.advertiserId != null && get("advertiserId") && get("advertiserId") !== o.advertiserId) return bad(`Advertiser ${get("advertiserId")} is not the one our links use.`);
  const currency = (get("currency") || map.defaultCurrency || "").toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) return bad("No currency.");
  const commission = parseAmount(get("commission"));
  if (commission == null) return bad("No commission amount.");
  if (commission < 0) return bad("A negative commission: record the reversal as a status instead.");
  const booking = parseAmount(get("booking"));
  const statusRaw = norm(get("status"));
  const cls = map.statuses[statusRaw];
  if (!cls) return bad(statusRaw ? `Unknown status "${get("status")}".` : "No status.");
  const travel = parseReportDate(get("travelDate"), map.dateOrder);
  const status: CommissionStatus = cls === "cancelled" ? "reversed" : cls === "earned" || (map.bookedEarnsAfterTravel && travel != null && travel.getTime() < o.now.getTime()) ? "confirmed" : "pending";
  const click = get("clickRef");
  return {
    ...base, status, currency,
    commissionMinor: toMinor(commission, currency), bookingMinor: booking != null && booking >= 0 ? toMinor(booking, currency) : null,
    clickRef: /^[A-Za-z0-9_-]{8,40}$/.test(click) ? click : null,
    occurredAt: parseReportDate(get("occurredAt"), map.dateOrder),
  };
}

const RANK: Record<CommissionStatus, number> = { pending: 0, confirmed: 1, reversed: 2 };

/**
 * Reads a partner's CSV and returns what importing it does, row by row. With `apply`, records every new or changed
 * row. Refuses a file with no header match for the id, status or commission columns, or more than 5,000 rows.
 */
export async function importCommissionReport(db: Db, a: { partner: ReportPartner; csv: string; apply?: boolean; env?: Env; now?: Date }): Promise<CommissionImportResult> {
  const env = a.env ?? process.env;
  const now = a.now ?? new Date();
  const map = REPORT_COLUMNS[a.partner];
  const table = parseCsv(a.csv);
  const [header, ...data] = table;
  if (!header) throw new CommerceError("empty_report", "The file is empty.");
  if (data.length > MAX_REPORT_ROWS) throw new CommerceError("too_many_rows", `At most ${MAX_REPORT_ROWS} rows per import: split the file.`, 413);
  const cols = mapColumns(header, map);
  const missing = (["externalId", "status", "commission"] as const).filter((f) => cols[f] == null);
  if (missing.length > 0) throw new CommerceError("unknown_columns", `This does not look like a ${a.partner} export: no ${missing.join(", ")} column. Check the column names in report-columns.ts.`);
  const advertiserId = a.partner === "awin" ? partnerIds(env).awinBookingMid : null;

  const rows = data.map((cells, i) => normalize(cells, i + 2, cols, map, { now, advertiserId }));
  // The same id twice in one file: the later row wins (reports list amendments after the booking).
  const lastLine = new Map<string, number>();
  for (const r of rows) if (r.externalId && !r.error) lastLine.set(r.externalId, r.line);
  const ids = [...lastLine.keys()];
  const existing = new Map<string, { status: CommissionStatus; commission_minor: string; currency: string }>();
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const found = await db<{ external_id: string; status: CommissionStatus; commission_minor: string; currency: string }[]>`
      select external_id, status, commission_minor, currency from commissions where partner = ${map.partner} and external_id in ${db(chunk)}`;
    for (const f of found) existing.set(f.external_id, f);
  }

  const out: CommissionImportRow[] = [];
  for (const r of rows) {
    const prior = r.externalId ? existing.get(r.externalId) ?? null : null;
    let action: CommissionImportRow["action"] = "skip";
    let error = r.error;
    if (!error && r.externalId && lastLine.get(r.externalId) !== r.line) error = `Repeated later in the file (line ${lastLine.get(r.externalId)}).`;
    if (!error && r.status) {
      if (!prior) action = "new";
      else if (RANK[r.status] > RANK[prior.status]) action = "update";
      else if (r.status === "pending" && prior.status === "pending" && Number(prior.commission_minor) !== r.commissionMinor) action = "update";
      else action = "unchanged";
    }
    if (error) action = "skip";
    out.push({
      line: r.line, externalId: r.externalId, status: r.status,
      commission: r.commissionMinor != null && r.currency ? { minor: r.commissionMinor, currency: r.currency } : null,
      booking: r.bookingMinor != null && r.currency ? { minor: r.bookingMinor, currency: r.currency } : null,
      clickRef: r.clickRef, occurredAt: r.occurredAt?.toISOString() ?? null, action, existing: prior?.status ?? null, error,
    });
  }

  if (a.apply) {
    for (const row of out) {
      if (row.action !== "new" && row.action !== "update") continue;
      const r = rows.find((x) => x.line === row.line)!;
      try {
        await recordCommission(db, {
          partner: map.partner, externalId: r.externalId!, clickId: r.clickRef, status: r.status!, commissionMinor: r.commissionMinor!, bookingMinor: r.bookingMinor,
          currency: r.currency!, mode: "live", occurredAt: r.occurredAt, raw: { source: "csv_import", report: a.partner, line: r.line },
        }, { env });
      } catch (err) {
        row.action = "skip";
        row.error = err instanceof CommerceError ? err.message : "Could not be recorded.";
      }
    }
  }

  const count = (k: CommissionImportRow["action"]): number => out.filter((r) => r.action === k).length;
  const columns: Record<string, string | null> = {};
  for (const [field, idx] of Object.entries(cols)) columns[field] = idx == null ? null : header[idx] ?? null;
  return {
    partner: a.partner, applied: a.apply === true, columns, rows: out,
    summary: { rows: out.length, new: count("new"), update: count("update"), unchanged: count("unchanged"), skip: count("skip") },
  };
}
