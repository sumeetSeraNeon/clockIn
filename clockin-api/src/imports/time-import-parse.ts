/**
 * Timesheet Excel helpers: dates, clock times, and duration columns.
 */

export type ParsedTimeImportSchedule =
  | {
      ok: true;
      entryDate: string;
      durationMinutes: number;
      startTimeIso: string | null;
      endTimeIso: string | null;
    }
  | { ok: false; reason: string };

/** Parse YYYY-MM-DD, dd/mm/yyyy, or Excel serial day number → YYYY-MM-DD. */
export function parseImportDate(
  raw: string | null | undefined,
): string | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;

  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) {
    const y = Number(iso[1]);
    const m = Number(iso[2]);
    const d = Number(iso[3]);
    if (!isValidYmd(y, m, d)) return null;
    return `${iso[1]}-${iso[2]}-${iso[3]}`;
  }

  const uk = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (uk) {
    let year = Number(uk[3]);
    if (year < 100) year += 2000;
    const month = Number(uk[2]);
    const day = Number(uk[1]);
    if (!isValidYmd(year, month, day)) return null;
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  // Excel serial date (days since 1899-12-30)
  if (/^\d+(\.\d+)?$/.test(s)) {
    const serial = Number(s);
    if (!Number.isFinite(serial) || serial < 1) return null;
    const whole = Math.floor(serial);
    const utc = new Date(Date.UTC(1899, 11, 30) + whole * 86400000);
    const y = utc.getUTCFullYear();
    const m = utc.getUTCMonth() + 1;
    const d = utc.getUTCDate();
    return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }

  return null;
}

/** Parse HH:mm or HH:mm:ss → { h, m }. */
export function parseImportClock(
  raw: string | null | undefined,
): { h: number; m: number } | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;

  // Excel fraction of day (0.5 = noon)
  if (/^0?\.\d+$/.test(s) || (/^\d+\.\d+$/.test(s) && Number(s) < 1)) {
    const frac = Number(s);
    if (!Number.isFinite(frac) || frac < 0 || frac >= 1) return null;
    const totalMins = Math.round(frac * 24 * 60);
    return { h: Math.floor(totalMins / 60) % 24, m: totalMins % 60 };
  }

  const m = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return { h, m: min };
}

/** Parse duration decimal hours (e.g. 8.5) → minutes. */
export function parseDurationDecimalMinutes(
  raw: string | null | undefined,
): number | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const n = Number(s.replace(',', '.'));
  if (!Number.isFinite(n) || n <= 0) return null;
  const mins = Math.round(n * 60);
  return mins >= 1 ? mins : null;
}

/**
 * Parse duration-h column: `8`, `8h`, `8:30`, `8h 30m`, `8.5`, or Clockify `02:00:00`.
 */
export function parseDurationHMinutes(
  raw: string | null | undefined,
): number | null {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s) return null;

  const hm = s.match(/^(\d+)\s*h(?:ours?)?\s*(?:(\d+)\s*m(?:in(?:utes?)?)?)?$/);
  if (hm) {
    const hours = Number(hm[1]);
    const mins = Number(hm[2] ?? 0);
    const total = hours * 60 + mins;
    return total >= 1 ? total : null;
  }

  // Clockify Duration (h): HH:MM:SS or H:MM:SS
  const hms = s.match(/^(\d+):([0-5]\d):([0-5]\d)$/);
  if (hms) {
    const fromParts = Number(hms[1]) * 60 + Number(hms[2]);
    const withSeconds = fromParts + (Number(hms[3]) >= 30 ? 1 : 0);
    return withSeconds >= 1 ? withSeconds : null;
  }

  const colon = s.match(/^(\d+):([0-5]\d)$/);
  if (colon) {
    const total = Number(colon[1]) * 60 + Number(colon[2]);
    return total >= 1 ? total : null;
  }

  if (/^\d+([.,]\d+)?$/.test(s)) {
    return parseDurationDecimalMinutes(s);
  }

  return null;
}

function isValidYmd(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function wallIso(dateYmd: string, clock: { h: number; m: number }): string {
  const hh = String(clock.h).padStart(2, '0');
  const mm = String(clock.m).padStart(2, '0');
  // Local wall clock as Z — same convention as manual entry date+time composition.
  return `${dateYmd}T${hh}:${mm}:00.000Z`;
}

function addDaysYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + days));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

/**
 * Duration precedence: start+end times → duration decimal → duration h.
 */
export function parseTimeImportSchedule(input: {
  startDate: string;
  endDate?: string;
  startTime?: string;
  endTime?: string;
  durationDecimal?: string;
  durationH?: string;
}): ParsedTimeImportSchedule {
  const startDate = parseImportDate(input.startDate);
  if (!startDate) {
    return { ok: false, reason: 'Invalid or missing start date' };
  }

  const endDateRaw = String(input.endDate ?? '').trim();
  const endDate = endDateRaw ? parseImportDate(endDateRaw) : startDate;
  if (endDateRaw && !endDate) {
    return { ok: false, reason: 'Invalid end date' };
  }

  const startClock = parseImportClock(input.startTime);
  const endClock = parseImportClock(input.endTime);

  if (startClock && endClock) {
    let endYmd = endDate ?? startDate;
    const startIso = wallIso(startDate, startClock);
    let endIso = wallIso(endYmd, endClock);
    let startMs = new Date(startIso).getTime();
    let endMs = new Date(endIso).getTime();

    // Same calendar day but end before start → overnight into next day
    if (endYmd === startDate && endMs <= startMs) {
      endYmd = addDaysYmd(startDate, 1);
      endIso = wallIso(endYmd, endClock);
      endMs = new Date(endIso).getTime();
    }

    if (endMs <= startMs) {
      return { ok: false, reason: 'End time must be after start time' };
    }

    // Multi-day without overnight (more than one calendar day span) not supported
    const daySpan =
      (new Date(`${endYmd}T00:00:00.000Z`).getTime() -
        new Date(`${startDate}T00:00:00.000Z`).getTime()) /
      86400000;
    if (daySpan > 1) {
      return {
        ok: false,
        reason: 'Multi-day spans are not supported — one row must be one entry',
      };
    }

    const durationMinutes = Math.round((endMs - startMs) / 60000);
    if (durationMinutes < 1) {
      return { ok: false, reason: 'Duration must be at least 1 minute' };
    }

    return {
      ok: true,
      entryDate: startDate,
      durationMinutes,
      startTimeIso: startIso,
      endTimeIso: endIso,
    };
  }

  if (endDate && endDate !== startDate && !startClock && !endClock) {
    return {
      ok: false,
      reason: 'Multi-day spans are not supported — one row must be one entry',
    };
  }

  const fromDecimal = parseDurationDecimalMinutes(input.durationDecimal);
  if (fromDecimal != null) {
    return {
      ok: true,
      entryDate: startDate,
      durationMinutes: fromDecimal,
      startTimeIso: null,
      endTimeIso: null,
    };
  }

  const fromH = parseDurationHMinutes(input.durationH);
  if (fromH != null) {
    return {
      ok: true,
      entryDate: startDate,
      durationMinutes: fromH,
      startTimeIso: null,
      endTimeIso: null,
    };
  }

  if (startClock || endClock) {
    return {
      ok: false,
      reason: 'Provide both start time and end time, or a duration',
    };
  }

  return {
    ok: false,
    reason: 'Provide start/end time or a duration',
  };
}
