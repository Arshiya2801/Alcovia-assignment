// All date and time logic.
// Rules: never Date.now(), never the machine timezone, never Intl. Date.parse is not trusted:
// strict regex first, then a round-trip check so impossible dates (2026-02-30) are rejected.
// Instants are epoch milliseconds (numbers). Plain dates are validated "YYYY-MM-DD" strings compared as strings.

const DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const LOG_DMY_RE = /^(\d{2})\/(\d{2})\/(\d{4})$/;
const OFFSET_RE = /(Z|[+-]\d{2}:\d{2})$/;
const MINUTE_MS = 60000;

const pad = (n, width = 2) => String(n).padStart(width, "0");

function isRealDate(y, m, d) {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/** "Z" -> 0, "+05:30" -> 330; null if out of range. */
function parseOffset(suffix) {
  if (suffix === "Z") return 0;
  const hours = Number(suffix.slice(1, 3));
  const minutes = Number(suffix.slice(4, 6));
  if (hours > 14 || minutes > 59 || (hours === 14 && minutes > 0)) return null;
  return (suffix[0] === "-" ? -1 : 1) * (hours * 60 + minutes);
}

/** Parse a strict ISO 8601 datetime to epoch ms; a missing offset ("Z" / ±HH:MM) uses defaultOffsetMinutes; throw Error if invalid. @param {string} str @param {number} defaultOffsetMinutes @returns {number} */
export function parseDateTime(str, defaultOffsetMinutes) {
  const m = typeof str === "string" ? DATETIME_RE.exec(str.trim()) : null;
  if (!m) throw new Error("not an ISO 8601 date and time");
  const [y, mo, d, h, mi, s] = [1, 2, 3, 4, 5, 6].map((i) => Number(m[i] ?? 0));
  if (!isRealDate(y, mo, d) || h > 23 || mi > 59 || s > 59) throw new Error("not a real date and time");
  const offset = m[7] === undefined ? defaultOffsetMinutes : parseOffset(m[7]);
  if (offset === null) throw new Error("invalid UTC offset");
  return Date.UTC(y, mo - 1, d, h, mi, s) - offset * MINUTE_MS;
}

/** True if str is exactly YYYY-MM-DD and a real calendar date. @param {unknown} str @returns {boolean} */
export function isValidDate(str) {
  const m = typeof str === "string" ? DATE_RE.exec(str) : null;
  return m !== null && isRealDate(Number(m[1]), Number(m[2]), Number(m[3]));
}

/** Minutes east of UTC taken from the suffix of an ISO string ("Z" -> 0, "+05:30" -> 330). @param {string} isoString @returns {number} */
export function offsetMinutesOf(isoString) {
  const m = OFFSET_RE.exec(String(isoString).trim());
  const offset = m ? parseOffset(m[1]) : null;
  if (offset === null) throw new Error(`"now" must end in Z or ±HH:MM: ${isoString}`);
  return offset;
}

/** Format epoch ms as YYYY-MM-DDTHH:MM:SS±HH:MM in the given offset (shift ms, read UTC getters). @param {number} ms @param {number} offsetMinutes @returns {string} */
export function formatDateTime(ms, offsetMinutes) {
  const t = new Date(ms + offsetMinutes * MINUTE_MS);
  const date = `${pad(t.getUTCFullYear(), 4)}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
  const time = `${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}:${pad(t.getUTCSeconds())}`;
  const abs = Math.abs(offsetMinutes);
  const sign = offsetMinutes < 0 ? "-" : "+";
  return `${date}T${time}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** Local calendar parts of an instant: {date: "YYYY-MM-DD", month, day, minutesOfDay}. @param {number} ms @param {number} offsetMinutes */
export function localParts(ms, offsetMinutes) {
  const t = new Date(ms + offsetMinutes * MINUTE_MS);
  const month = t.getUTCMonth() + 1;
  const day = t.getUTCDate();
  return {
    date: `${pad(t.getUTCFullYear(), 4)}-${pad(month)}-${pad(day)}`,
    month,
    day,
    minutesOfDay: t.getUTCHours() * 60 + t.getUTCMinutes(),
  };
}

/** Normalise a progress-log date: YYYY-MM-DD as is, DD/MM/YYYY converted by hand, anything else null. @param {unknown} str @returns {string|null} */
export function parseLogDate(str) {
  if (typeof str !== "string") return null;
  const s = str.trim();
  if (isValidDate(s)) return s;
  const m = LOG_DMY_RE.exec(s);
  if (!m) return null;
  const iso = `${m[3]}-${m[2]}-${m[1]}`;
  return isValidDate(iso) ? iso : null;
}

/** Minutes after midnight as HH:MM, e.g. 420 -> "07:00". @param {number} minutes @returns {string} */
export function formatClock(minutes) {
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}
