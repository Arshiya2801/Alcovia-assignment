// In-memory data store.
//
// - Reads EVERY file (students, parents, coaches, roadmaps, sessions, progress_logs, faqs, meta) from the
//   DATA_DIR env var (default ./data). `now` comes from meta.json, never from the system clock.
// - Must work unchanged on another dataset (different IDs, names, dates). No ID/name/date literals here.
// - Normalises once at load: de-duplicate by primary key, case-insensitive ID lookup (Map), trimmed names,
//   lower-cased statuses, session starts as epoch ms (startMs), log dates as YYYY-MM-DD (or null),
//   current FAQ set (newest updated_at per question), policy (src/policy.js).
// - Keeps an untouched original; reset() restores a structuredClone of it.
// - Owns actions_log.jsonl (path from ACTIONS_LOG env var, default ./actions_log.jsonl).
import fs from "node:fs";
import path from "node:path";
import { parseDateTime, offsetMinutesOf, parseLogDate, localParts } from "./dates.js";
import { policyFromFaqs } from "./policy.js";

/** Lookup key for any id: trimmed, upper-case. Non-strings have no key. */
function idKey(id) {
  return typeof id === "string" || typeof id === "number" ? String(id).trim().toUpperCase() : "";
}

const cleanName = (s) => (typeof s === "string" ? s.replace(/\s+/g, " ").trim() : s);
const cleanStatus = (s) => (typeof s === "string" ? s.trim().toLowerCase() : s);
const asList = (v) => (Array.isArray(v) ? v : []);

function readJson(dir, file) {
  return JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
}

/** Map keyed by idKey(row[field]); the first occurrence of a key wins (de-duplication). */
function indexBy(rows, field) {
  const map = new Map();
  for (const row of asList(rows)) {
    const k = idKey(row?.[field]);
    if (k && !map.has(k)) map.set(k, row);
  }
  return map;
}

/** Canonical spelling of a foreign key from the owning table, else the trimmed value. */
function canonical(map, field, id) {
  const row = map.get(idKey(id));
  return row ? row[field] : typeof id === "string" ? id.trim() : id;
}

function normalisePeople(raw) {
  const students = indexBy(raw.students, "student_id");
  const parents = indexBy(raw.parents, "parent_id");
  const coaches = indexBy(raw.coaches, "coach_id");
  for (const s of students.values()) s.student_id = String(s.student_id).trim();
  for (const p of parents.values()) p.parent_id = String(p.parent_id).trim();
  for (const c of coaches.values()) c.coach_id = String(c.coach_id).trim();
  for (const s of students.values()) {
    Object.assign(s, { name: cleanName(s.name), status: cleanStatus(s.status) });
    s.coach_id = canonical(coaches, "coach_id", s.coach_id);
    s.parent_ids = asList(s.parent_ids).map((id) => canonical(parents, "parent_id", id));
  }
  for (const p of parents.values()) p.student_ids = asList(p.student_ids).map((id) => canonical(students, "student_id", id));
  for (const c of coaches.values()) c.student_ids = asList(c.student_ids).map((id) => canonical(students, "student_id", id));
  return { students, parents, coaches };
}

function normaliseSessions(rawSessions, students, offsetMinutes) {
  const sessions = indexBy(rawSessions, "session_id");
  for (const s of sessions.values()) {
    s.session_id = String(s.session_id).trim();
    s.student_id = canonical(students, "student_id", s.student_id);
    s.status = cleanStatus(s.status);
    s.mentorKey = idKey(s.mentor_id);
    try {
      s.startMs = parseDateTime(s.start, offsetMinutes);
    } catch {
      s.startMs = null;
    }
  }
  return sessions;
}

function normaliseLogs(rawLogs, students) {
  const logs = indexBy(rawLogs, "log_id");
  for (const l of logs.values()) {
    l.log_id = String(l.log_id).trim();
    l.student_id = canonical(students, "student_id", l.student_id);
    l.rawDate = l.date;
    l.date = parseLogDate(l.date);
  }
  return logs;
}

function normaliseRoadmaps(rawRoadmaps, students) {
  const roadmaps = indexBy(rawRoadmaps, "student_id");
  for (const r of roadmaps.values()) {
    r.student_id = canonical(students, "student_id", r.student_id);
    for (const g of asList(r.goals)) for (const m of asList(g.milestones)) m.status = cleanStatus(m.status);
  }
  return roadmaps;
}

/** For each question (lower-case, alphanumerics only) keep the entry with the newest updated_at. */
function currentFaqSet(rawFaqs) {
  const newest = new Map();
  for (const f of indexBy(rawFaqs, "faq_id").values()) {
    const q = String(f.question ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
    const seen = newest.get(q);
    if (!seen || String(f.updated_at) > String(seen.updated_at)) newest.set(q, f);
  }
  return [...newest.values()];
}

/** All state: nowMs, nowString, offsetMinutes, students, parents, coaches, roadmaps, sessions, logs, faqs, policy, tasks, feedback, counters. */
export class Store {
  /** Load and normalise the dataset, then reset(). @param {{dataDir?: string, logPath?: string}} [options] */
  constructor(options = {}) {
    const dir = path.resolve(options.dataDir ?? process.env.DATA_DIR ?? "data");
    this.logPath = path.resolve(options.logPath ?? process.env.ACTIONS_LOG ?? "actions_log.jsonl");
    const read = (name) => readJson(dir, `${name}.json`);
    this.nowString = String(read("meta").now).trim();
    this.offsetMinutes = offsetMinutesOf(this.nowString);
    this.nowMs = parseDateTime(this.nowString, this.offsetMinutes);
    const people = normalisePeople({ students: read("students"), parents: read("parents"), coaches: read("coaches") });
    const faqs = currentFaqSet(read("faqs"));
    this.original = {
      ...people,
      sessions: normaliseSessions(read("sessions"), people.students, this.offsetMinutes),
      logs: normaliseLogs(read("progress_logs"), people.students),
      roadmaps: normaliseRoadmaps(read("roadmaps"), people.students),
      faqs,
    };
    this.policy = policyFromFaqs(faqs);
    this.reset();
  }

  /** Restore working state from the original, zero id and reschedule counters, truncate the action log. */
  reset() {
    this.state = structuredClone(this.original);
    this.tasks = [];
    this.feedback = [];
    this.reschedules = new Map();
    fs.writeFileSync(this.logPath, "");
  }

  /** Case-insensitive lookup. @param {string} id @returns {object|null} */
  getStudent(id) {
    return this.state.students.get(idKey(id)) ?? null;
  }

  /** Case-insensitive lookup. @param {string} id @returns {object|null} */
  getParent(id) {
    return this.state.parents.get(idKey(id)) ?? null;
  }

  /** Case-insensitive lookup. @param {string} id @returns {object|null} */
  getCoach(id) {
    return this.state.coaches.get(idKey(id)) ?? null;
  }

  /** Case-insensitive lookup. @param {string} id @returns {object|null} */
  getSession(id) {
    return this.state.sessions.get(idKey(id)) ?? null;
  }

  /** Roadmap of a canonical student id, or null if the student has none. @param {string} studentId @returns {object|null} */
  getRoadmap(studentId) {
    return this.state.roadmaps.get(idKey(studentId)) ?? null;
  }

  /** All students, in stored order. @returns {object[]} */
  allStudents() {
    return [...this.state.students.values()];
  }

  /** All (de-duplicated) sessions of one student. @param {string} studentId @returns {object[]} */
  sessionsOfStudent(studentId) {
    return [...this.state.sessions.values()].filter((s) => s.student_id === studentId);
  }

  /** All sessions of one mentor; used only for conflict checks. @param {string} mentorId @returns {object[]} */
  sessionsOfMentor(mentorId) {
    const k = idKey(mentorId);
    return k ? [...this.state.sessions.values()].filter((s) => s.mentorKey === k) : [];
  }

  /** Progress entries of one student, each with a normalised `date` (or null). @param {string} studentId @returns {object[]} */
  logsOfStudent(studentId) {
    return [...this.state.logs.values()].filter((l) => l.student_id === studentId);
  }

  /** FAQs with superseded versions removed (all audiences; filtering is access.js's job). @returns {object[]} */
  currentFaqs() {
    return this.state.faqs;
  }

  /** Move a session to a new instant. */
  moveSession(sessionId, newStartMs) {
    const session = this.getSession(sessionId);
    session.startMs = newStartMs;
    return session;
  }

  /** Key of the calendar month of `now` for one student. */
  monthKey(studentId) {
    return `${studentId}|${localParts(this.nowMs, this.offsetMinutes).date.slice(0, 7)}`;
  }

  /** Successful reschedules for this student in the calendar month of `now`. @param {string} studentId @returns {number} */
  reschedulesThisMonth(studentId) {
    return this.reschedules.get(this.monthKey(studentId)) ?? 0;
  }

  /** Count one successful reschedule for the student. @param {string} studentId */
  recordReschedule(studentId) {
    this.reschedules.set(this.monthKey(studentId), this.reschedulesThisMonth(studentId) + 1);
  }

  /** T-0001, T-0002, ... (restarts after reset). @returns {string} */
  nextTaskId() {
    return "T-" + String(this.tasks.length + 1).padStart(4, "0");
  }

  /** FB-0001, FB-0002, ... (restarts after reset). @returns {string} */
  nextFeedbackId() {
    return "FB-" + String(this.feedback.length + 1).padStart(4, "0");
  }

  /** Append one JSON line {ts, tool, caller_id, role, args, result} to the action log; ts = now. */
  appendAction(tool, callerId, role, args, result) {
    const line = { ts: this.nowString, tool, caller_id: callerId, role, args, result };
    fs.appendFileSync(this.logPath, JSON.stringify(line) + "\n");
  }
}
