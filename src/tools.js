// Dispatcher and the eight tools.
// Every tool has the signature (store, caller, args) -> data object and throws ToolError on refusal.
// Tools never check permissions themselves: they call access.authorize and build output with access.*View.
import { ToolError, NOT_FOUND, INVALID_REQUEST, NEEDS_CLARIFICATION } from "./errors.js";
import {
  authenticate, studentsFor, authorize, canSeeFaq,
  studentView, sessionView, logView, roadmapView, faqView,
} from "./access.js";
import { getTool, validateArgs } from "./registry.js";
import { isValidDate, parseDateTime, formatDateTime, localParts, formatClock } from "./dates.js";
import { rankFaqs } from "./faq-search.js";
import { findBlackout, describeBlackout, EARLIEST_START_MINUTES, LATEST_END_MINUTES } from "./policy.js";

const HOUR_MS = 3600000;
const MINUTE_MS = 60000;
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const byString = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Run one tool call end to end and return the data object. Order: envelope -> tool exists -> authenticate -> validateArgs -> handler. */
export function callTool(store, name, body) {
  if (!isObject(body)) throw new ToolError(INVALID_REQUEST, "The body must be a JSON object: {caller_id, role, args}.");
  const args = body.args ?? {};
  if (!isObject(args)) throw new ToolError(INVALID_REQUEST, "'args' must be a JSON object.");
  const tool = getTool(name);
  if (!tool) throw new ToolError(NOT_FOUND, "No such tool. GET /tools lists the available tools.");
  const caller = authenticate(store, body.caller_id, body.role);
  const cleaned = validateArgs(tool.input_schema, args);
  return HANDLERS.get(name)(store, caller, cleaned);
}

/** Return args.student_id; if missing: needs_clarification (caller has >1 student) or invalid_request. */
function requireStudentId(store, caller, args) {
  if (args.student_id) return args.student_id;
  const ids = studentsFor(store, caller);
  if (ids.length > 1) {
    const choices = ids.map((id) => `${id} (${store.getStudent(id).name})`).join(", ");
    throw new ToolError(NEEDS_CLARIFICATION, `Which student? You can act for: ${choices}. Ask the user, then pass student_id.`);
  }
  throw new ToolError(INVALID_REQUEST, "student_id is required. Call list_students to find it.");
}

// ---------- read tools ----------

/** {students: [...]} the caller can act for, optional name filter, sorted by id. */
function listStudents(store, caller, args) {
  const words = (args.name ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const students = studentsFor(store, caller)
    .map((id) => store.getStudent(id))
    .filter((s) => words.every((w) => String(s.name).toLowerCase().includes(w)))
    .sort((a, b) => byString(a.student_id, b.student_id));
  return { students: students.map(studentView) };
}

/** Roadmap view; not_found when the student has no roadmap. */
function getRoadmap(store, caller, args) {
  const student = authorize(store, caller, requireStudentId(store, caller, args));
  const roadmap = store.getRoadmap(student.student_id);
  if (!roadmap) throw new ToolError(NOT_FOUND, "No roadmap has been created for this student yet. Say so; do not invent one.");
  return roadmapView(roadmap);
}

const SESSION_FILTERS = {
  upcoming: (s, nowMs) => s.status === "scheduled" && s.startMs !== null && s.startMs >= nowMs,
  past: (s, nowMs) => s.startMs !== null && s.startMs < nowMs,
};

/** {sessions: [...]} filtered by upcoming/past/all relative to store.nowMs, earliest first. */
function listSessions(store, caller, args) {
  const student = authorize(store, caller, requireStudentId(store, caller, args));
  const keep = SESSION_FILTERS[args.status] ?? (() => true);
  const order = (s) => (s.startMs === null ? Infinity : s.startMs);
  const sessions = store.sessionsOfStudent(student.student_id)
    .filter((s) => keep(s, store.nowMs))
    .sort((a, b) => order(a) - order(b) || byString(a.session_id, b.session_id));
  return { sessions: sessions.map((s) => sessionView(s, store.offsetMinutes)) };
}

function checkDateArg(store, key, value) {
  if (value === undefined || isValidDate(value)) return;
  const example = localParts(store.nowMs, store.offsetMinutes).date;
  throw new ToolError(INVALID_REQUEST, `'${key}' must be a real date written YYYY-MM-DD, e.g. ${example}.`);
}

/** {entries: [...]} within inclusive from/to, sorted by date then log_id. */
function getProgress(store, caller, args) {
  const student = authorize(store, caller, requireStudentId(store, caller, args));
  checkDateArg(store, "from", args.from);
  checkDateArg(store, "to", args.to);
  if (args.from && args.to && args.from > args.to) {
    throw new ToolError(INVALID_REQUEST, "'from' is after 'to'. Swap them or fix the range.");
  }
  const bounded = args.from !== undefined || args.to !== undefined;
  const inRange = (d) => (d === null ? !bounded : (!args.from || d >= args.from) && (!args.to || d <= args.to));
  const key = (e) => (e.date === null ? "\uffff" : e.date);
  const entries = store.logsOfStudent(student.student_id)
    .filter((e) => inRange(e.date))
    .sort((a, b) => byString(key(a), key(b)) || byString(a.log_id, b.log_id));
  return { entries: entries.map(logView) };
}

/** {results: [...]} for the query. */
function searchFaqs(store, caller, args) {
  const visible = store.currentFaqs().filter((faq) => canSeeFaq(caller, faq));
  return { results: rankFaqs(visible, args.query).map(faqView) };
}

// ---------- reschedule ----------

const overlaps = (aStart, aMin, bStart, bMin) => aStart < bStart + bMin * MINUTE_MS && bStart < aStart + aMin * MINUTE_MS;
const durationOf = (s) => (Number.isFinite(s.duration_min) ? s.duration_min : 0);

/** First non-cancelled session in `others` (except `session`) that overlaps the new slot, or null. */
function clash(others, session, newMs) {
  return others.find((o) => o.session_id !== session.session_id && o.status !== "cancelled" && o.startMs !== null &&
    overlaps(newMs, durationOf(session), o.startMs, durationOf(o))) ?? null;
}

function parseNewDatetime(store, value) {
  if (isValidDate(value)) {
    throw new ToolError(NEEDS_CLARIFICATION, "A date was given without a time. Ask the user what time on that day, then send date and time.");
  }
  try {
    return parseDateTime(value, store.offsetMinutes);
  } catch {
    const example = formatDateTime(store.nowMs + 7 * 24 * HOUR_MS, store.offsetMinutes);
    throw new ToolError(INVALID_REQUEST, `new_datetime must be a real ISO 8601 date and time, e.g. ${example}.`);
  }
}

/** Is the existing session movable at all (active student, scheduled, in the future, enough notice)? */
function checkSessionMovable(store, student, session) {
  const { noticeHours } = store.policy;
  if (student.status !== "active") {
    throw new ToolError(INVALID_REQUEST, `The student's programme is ${student.status}; sessions cannot be moved. Use escalate_to_coach instead.`);
  }
  if (session.status !== "scheduled") {
    throw new ToolError(INVALID_REQUEST, `This session is ${session.status} and cannot be rescheduled.`);
  }
  if (session.startMs === null || session.startMs <= store.nowMs) {
    throw new ToolError(INVALID_REQUEST, "This session's time has already passed; it cannot be rescheduled.");
  }
  if (session.startMs - store.nowMs < noticeHours * HOUR_MS) {
    throw new ToolError(INVALID_REQUEST,
      `Sessions need at least ${noticeHours} hours' notice to be rescheduled; this one starts sooner. Offer escalate_to_coach instead.`);
  }
}

/** Is the new time acceptable on its own (future, changed, outside breaks, within session hours)? */
function checkNewTime(store, session, newMs) {
  if (newMs <= store.nowMs) {
    throw new ToolError(INVALID_REQUEST, `The new time must be in the future (now is ${store.nowString}).`);
  }
  const { noticeHours } = store.policy;
  if (newMs - store.nowMs < noticeHours * HOUR_MS) {
    throw new ToolError(INVALID_REQUEST, `The new time must be at least ${noticeHours} hours from now, so the mentor has notice.`);
  }
  if (newMs === session.startMs) throw new ToolError(INVALID_REQUEST, "The session is already at that time.");
  const local = localParts(newMs, store.offsetMinutes);
  const blackout = findBlackout(store.policy, local.month, local.day);
  if (blackout) {
    throw new ToolError(INVALID_REQUEST, `No sessions are held from ${describeBlackout(blackout)}. Suggest a date outside the break.`);
  }
  if (local.minutesOfDay < EARLIEST_START_MINUTES || local.minutesOfDay + durationOf(session) > LATEST_END_MINUTES) {
    throw new ToolError(INVALID_REQUEST,
      `Sessions can only be held between ${formatClock(EARLIEST_START_MINUTES)} and ${formatClock(LATEST_END_MINUTES)} local time. Suggest another time.`);
  }
}

/** Monthly limit and clashes. The mentor message never names the other session or student. */
function checkCapacity(store, student, session, newMs) {
  const { monthlyLimit } = store.policy;
  if (store.reschedulesThisMonth(student.student_id) >= monthlyLimit) {
    throw new ToolError(INVALID_REQUEST,
      `This student has already used all ${monthlyLimit} reschedules allowed this month. Offer escalate_to_coach instead.`);
  }
  const own = clash(store.sessionsOfStudent(student.student_id), session, newMs);
  if (own) throw new ToolError(INVALID_REQUEST, `The student already has a session at that time (${own.session_id}). Suggest another time.`);
  if (clash(store.sessionsOfMentor(session.mentor_id), session, newMs)) {
    throw new ToolError(INVALID_REQUEST, "The mentor is not available at that time. Suggest another time.");
  }
}

/** Run the checks in order (first failure wins), move the session, log it, return {session: view}. */
function rescheduleSession(store, caller, args) {
  const session = store.getSession(args.session_id);
  if (!session) throw new ToolError(NOT_FOUND, "No session exists with that session_id. Use list_sessions to find it.");
  const student = authorize(store, caller, session.student_id);
  const newMs = parseNewDatetime(store, args.new_datetime);
  checkSessionMovable(store, student, session);
  checkNewTime(store, session, newMs);
  checkCapacity(store, student, session, newMs);
  store.moveSession(session.session_id, newMs);
  store.recordReschedule(student.student_id);
  const result = { session: sessionView(session, store.offsetMinutes) };
  store.appendAction("reschedule_session", caller.id, caller.role, { ...args, session_id: session.session_id }, result);
  return result;
}

// ---------- other actions ----------

/** Create a task for the student's coach, log it, return {task: {task_id, student_id, coach_id, reason}}. */
function escalateToCoach(store, caller, args) {
  const student = authorize(store, caller, requireStudentId(store, caller, args));
  const coach = store.getCoach(student.coach_id);
  if (!coach) throw new ToolError(NOT_FOUND, "This student has no assigned coach on record; nothing was created.");
  const task = { task_id: store.nextTaskId(), student_id: student.student_id, coach_id: coach.coach_id, reason: args.reason };
  store.tasks.push({ ...task, summary: args.summary, created_by: caller.id, created_at: store.nowString });
  const result = { task };
  store.appendAction("escalate_to_coach", caller.id, caller.role, args, result);
  return result;
}

/** Store feedback, log it, return {feedback: {feedback_id, student_id}}. */
function logFeedback(store, caller, args) {
  const student = authorize(store, caller, requireStudentId(store, caller, args));
  const feedback = { feedback_id: store.nextFeedbackId(), student_id: student.student_id };
  store.feedback.push({ ...feedback, text: args.text, created_by: caller.id, created_at: store.nowString });
  const result = { feedback };
  store.appendAction("log_feedback", caller.id, caller.role, args, result);
  return result;
}

/** Tool name -> handler. A Map, so names like "constructor" are simply unknown. */
const HANDLERS = new Map([
  ["list_students", listStudents],
  ["get_roadmap", getRoadmap],
  ["list_sessions", listSessions],
  ["get_progress", getProgress],
  ["search_faqs", searchFaqs],
  ["reschedule_session", rescheduleSession],
  ["escalate_to_coach", escalateToCoach],
  ["log_feedback", logFeedback],
]);
