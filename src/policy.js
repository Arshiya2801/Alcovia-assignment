// Reschedule policy, read from the current FAQ text.
// Numbers and dates are parsed from the newest FAQ entries so nothing from the dataset is typed into code.
// Defaults apply only when the text cannot be parsed.
// The 07:00-22:00 window is an assumption: the data states no session hours.

const DEFAULT_NOTICE_HOURS = 12;
const DEFAULT_MONTHLY_LIMIT = 3;
export const EARLIEST_START_MINUTES = 7 * 60;
export const LATEST_END_MINUTES = 22 * 60;

const MONTHS = ["january", "february", "march", "april", "may", "june", "july",
  "august", "september", "october", "november", "december"];
const NOTICE_RE = /(\d+)\s*hours?/i;
const LIMIT_RES = [/up to (\d+)/i, /(\d+)\s+sessions?\s+(?:a|per)\s+month/i];
const BLACKOUT_RE = /no sessions from (\d{1,2}) ([a-z]+) to (\d{1,2}) ([a-z]+)/gi;

function firstNumber(text, regexes, fallback) {
  for (const re of regexes) {
    const m = re.exec(text);
    if (m) return Number(m[1]);
  }
  return fallback;
}

/** Newest current FAQ whose question is about rescheduling, or null. */
function rescheduleFaq(currentFaqs) {
  const matches = currentFaqs.filter((f) => /reschedul/i.test(f.question));
  matches.sort((a, b) => (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0));
  return matches[0] ?? null;
}

function blackoutsIn(text) {
  const ranges = [];
  for (const m of text.matchAll(BLACKOUT_RE)) {
    const fromMonth = MONTHS.indexOf(m[2].toLowerCase()) + 1;
    const toMonth = MONTHS.indexOf(m[4].toLowerCase()) + 1;
    if (fromMonth > 0 && toMonth > 0) {
      ranges.push({ from: { month: fromMonth, day: Number(m[1]) }, to: { month: toMonth, day: Number(m[3]) } });
    }
  }
  return ranges;
}

/**
 * Extract the policy from the current FAQs: notice hours and monthly limit from the newest reschedule FAQ, blackout ranges from any FAQ.
 * @param {object[]} currentFaqs
 * @returns {{noticeHours: number, monthlyLimit: number, blackouts: {from: {month: number, day: number}, to: {month: number, day: number}}[]}}
 */
export function policyFromFaqs(currentFaqs) {
  const faq = rescheduleFaq(currentFaqs);
  const text = faq ? faq.answer : "";
  return {
    noticeHours: firstNumber(text, [NOTICE_RE], DEFAULT_NOTICE_HOURS),
    monthlyLimit: firstNumber(text, LIMIT_RES, DEFAULT_MONTHLY_LIMIT),
    blackouts: currentFaqs.flatMap((f) => blackoutsIn(f.answer)),
  };
}

/** Return the blackout range containing the local month/day (ranges may wrap over New Year), else null. */
export function findBlackout(policy, month, day) {
  const key = month * 100 + day;
  for (const range of policy.blackouts) {
    const from = range.from.month * 100 + range.from.day;
    const to = range.to.month * 100 + range.to.day;
    const inside = from <= to ? key >= from && key <= to : key >= from || key <= to;
    if (inside) return range;
  }
  return null;
}

/** "30 December to 3 January" for messages. */
export function describeBlackout(range) {
  const name = (p) => `${p.day} ${MONTHS[p.month - 1][0].toUpperCase()}${MONTHS[p.month - 1].slice(1)}`;
  return `${name(range.from)} to ${name(range.to)}`;
}
