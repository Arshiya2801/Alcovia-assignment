// FAQ search: rank the FAQ entries a caller may read by weighted word overlap with a free-text query.
// Plain keyword matching, chosen so the result is explainable: no entry is returned unless the query's main words
// are found in it, so a topic the FAQ never covers yields [] instead of the nearest-looking entry.

const byString = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const STOP_WORDS = new Set(("a an the is are am be been how what when where which who whom why can could i im me my we our " +
  "you your do does did to of in on for at and or it its there any about please much many get got need want tell know " +
  "have has had will would should shall may might if this that these those with from by as so new let us happen between next day").split(" "));
const SYNONYMS = new Map([
  ["move", "reschedule"], ["shift", "reschedule"], ["postpone", "reschedule"], ["rebook", "reschedule"],
  ["cost", "fee"], ["price", "fee"], ["class", "session"], ["classe", "session"], ["meeting", "session"],
  ["holiday", "break"], ["vacation", "break"], ["program", "programme"],
  ["switch", "change"], ["swap", "change"], ["replace", "change"], ["college", "university"], ["pay", "payment"],
  ["safe", "protect"], ["secure", "protect"], ["privacy", "protect"], ["private", "protect"], ["see", "visible"], ["view", "visible"],
  ["christmas", "break"], ["talk", "contact"], ["speak", "contact"], ["reach", "contact"], ["message", "contact"],
  ["different", "change"], ["length", "long"], ["duration", "long"],
]);
const PHRASES = [[/\btake a break\b/g, "pause"], [/\bmoney back\b/g, "refund"], [/\bnew year\b/g, "break"]];

function normaliseWord(word) {
  let w = SYNONYMS.get(word) ?? word;
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) w = w.slice(0, -1);
  if (w.length > 5 && w.endsWith("ing")) w = w.slice(0, -3);
  return SYNONYMS.get(w) ?? w;
}

function tokenise(text) {
  const lower = PHRASES.reduce((t, [re, word]) => t.replace(re, word), String(text).toLowerCase());
  const words = lower.match(/[a-z0-9]+/g) ?? [];
  return [...new Set(words.filter((w) => w.length > 1 && !STOP_WORDS.has(w)).map(normaliseWord))];
}

function commonPrefix(a, b) {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

/** Same word, one a prefix of the other (paused/pause), or the same stem (rescheduling/reschedule). */
function wordsMatch(a, b) {
  if (a === b) return true;
  if (a.length < 4 || b.length < 4) return false;
  const shared = commonPrefix(a, b);
  return shared === Math.min(a.length, b.length) || (shared >= 6 && shared >= Math.min(a.length, b.length) - 2);
}
const hits = (words, tokens) => words.filter((w) => tokens.some((t) => wordsMatch(w, t)));
const sum = (words, weight) => words.reduce((total, w) => total + weight.get(w), 0);

/**
 * Rarer words count more: a word found in few FAQs says more about the question than "session" does.
 * A word found in no FAQ gets an average weight, so one unusual word ("limit", "timings") does not sink a good
 * match, while a query whose main subject is absent (fees, scholarships) still falls below the threshold.
 */
function wordWeights(words, docs) {
  const n = docs.length;
  return new Map(words.map((w) => {
    const df = docs.filter((d) => hits([w], d.question).length || hits([w], d.answer).length).length;
    return [w, Math.log(1 + n / (df === 0 ? 4 : 1 + df))];
  }));
}

function scoreFaq(doc, words, weight, total) {
  const inQuestion = hits(words, doc.question);
  const inAnswer = hits(words.filter((w) => !inQuestion.includes(w)), doc.answer);
  const questionWeight = sum(doc.question, weight);
  return {
    faq: doc.faq,
    matchesQuestion: inQuestion.length > 0,
    coverage: (sum(inQuestion, weight) + sum(inAnswer, weight)) / total,
    score: 2 * sum(inQuestion, weight) + sum(inAnswer, weight),
    precision: questionWeight ? sum(hits(doc.question, inQuestion), weight) / questionWeight : 0,
  };
}

/**
 * Rank current, role-visible FAQs by weighted word overlap with the query; [] when nothing passes.
 * An entry is kept only if its question shares a word with the query and the matched words carry at least half
 * of the query's weight, so a query whose key word appears nowhere (e.g. a topic the FAQ never covers) gets [].
 */
export function rankFaqs(faqs, query) {
  const words = tokenise(query);
  if (!words.length) return [];
  const docs = faqs.map((faq) => ({ faq, question: tokenise(faq.question), answer: tokenise(faq.answer) }));
  const weight = wordWeights([...new Set([...words, ...docs.flatMap((d) => d.question)])], docs);
  const total = sum(words, weight);
  const scored = docs.map((d) => scoreFaq(d, words, weight, total)).filter((s) => s.matchesQuestion && s.coverage >= 0.5);
  const top = Math.max(0, ...scored.map((s) => s.score));
  return scored
    .filter((s) => s.score > top / 2)
    .sort((a, b) => b.score - a.score || b.precision - a.precision ||
      byString(b.faq.updated_at, a.faq.updated_at) || byString(a.faq.faq_id, b.faq.faq_id))
    .map((s) => s.faq);
}
