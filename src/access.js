// ALL permission and privacy rules.
// Nothing outside this file decides who may see or do something, and nothing outside this file
// chooses which fields of a record leave the service. Views use explicit field lists (allow-lists).
import { ToolError, FORBIDDEN, NOT_FOUND, INVALID_REQUEST } from "./errors.js";
import { formatDateTime } from "./dates.js";

const ROLES = ["teen", "parent", "coach"];

const STUDENT_FIELDS = ["student_id", "name", "grade", "coach_id", "status"];
const SESSION_FIELDS = ["session_id", "student_id", "type", "mentor_name", "start", "duration_min", "status", "summary"];
const LOG_FIELDS = ["log_id", "student_id", "date", "text"];
const FAQ_FIELDS = ["faq_id", "question", "answer", "updated_at"];
const MILESTONE_FIELDS = ["milestone_id", "title", "status", "due_date"];

const LOOKUP = { teen: "getStudent", parent: "getParent", coach: "getCoach" };
const ID_FIELD = { teen: "student_id", parent: "parent_id", coach: "coach_id" };

/** Copy only the listed fields, in that order (missing ones become null). */
function pick(record, fields) {
  return Object.fromEntries(fields.map((f) => [f, record[f] ?? null]));
}

/** Validate caller_id/role (invalid_request) and check the id is in that role's table (forbidden). @returns {{id: string, role: string}} */
export function authenticate(store, callerId, role) {
  if (typeof callerId !== "string" || !callerId.trim()) {
    throw new ToolError(INVALID_REQUEST, "caller_id is required and must be a non-empty string.");
  }
  const r = typeof role === "string" ? role.trim().toLowerCase() : "";
  if (!ROLES.includes(r)) {
    throw new ToolError(INVALID_REQUEST, `role is required and must be one of: ${ROLES.join(", ")}.`);
  }
  const record = store[LOOKUP[r]](callerId);
  if (!record) throw new ToolError(FORBIDDEN, `caller_id is not a known ${r}.`);
  return Object.freeze({ id: record[ID_FIELD[r]], role: r });
}

/** Canonical ids of the students the caller can act for; both link directions must agree. @returns {string[]} */
export function studentsFor(store, caller) {
  if (caller.role === "teen") return [caller.id];
  if (caller.role === "parent") {
    const parent = store.getParent(caller.id);
    return store.allStudents()
      .filter((s) => s.parent_ids.includes(parent.parent_id) && parent.student_ids.includes(s.student_id))
      .map((s) => s.student_id);
  }
  const coach = store.getCoach(caller.id);
  return store.allStudents()
    .filter((s) => s.coach_id === coach.coach_id && coach.student_ids.includes(s.student_id))
    .map((s) => s.student_id);
}

/** THE gate. Unknown id -> not_found; not the caller's -> forbidden; else the student record. @returns {object} */
export function authorize(store, caller, studentId) {
  const student = store.getStudent(studentId);
  if (!student) {
    throw new ToolError(NOT_FOUND, "No student exists with that student_id. Use list_students to see the students you can act for.");
  }
  if (!studentsFor(store, caller).includes(student.student_id)) {
    throw new ToolError(FORBIDDEN, "You are not allowed to access this student.");
  }
  return student;
}

/** audience "all" -> everyone; any other audience -> coach only. @returns {boolean} */
export function canSeeFaq(caller, faq) {
  const audience = typeof faq.audience === "string" ? faq.audience.trim().toLowerCase() : "";
  return audience === "all" || caller.role === "coach";
}

/** STUDENT_FIELDS only. */
export function studentView(student) {
  return pick(student, STUDENT_FIELDS);
}

/** SESSION_FIELDS only; start formatted in the local offset; summary = family summary or null. Never internal_note. */
export function sessionView(session, offsetMinutes) {
  const summary = typeof session.summary_for_family === "string" ? session.summary_for_family.trim() : "";
  const start = session.startMs === null ? session.start : formatDateTime(session.startMs, offsetMinutes);
  return pick({ ...pick(session, SESSION_FIELDS), start, summary: summary || null }, SESSION_FIELDS);
}

/** LOG_FIELDS only; date as YYYY-MM-DD. */
export function logView(entry) {
  return pick({ ...entry, date: entry.date ?? entry.rawDate }, LOG_FIELDS);
}

/** student_id, updated_at, goals[goal_id, title, milestones[MILESTONE_FIELDS]]. */
export function roadmapView(roadmap) {
  const goals = (Array.isArray(roadmap.goals) ? roadmap.goals : []).map((g) => ({
    goal_id: g.goal_id ?? null,
    title: g.title ?? null,
    milestones: (Array.isArray(g.milestones) ? g.milestones : []).map((m) => pick(m, MILESTONE_FIELDS)),
  }));
  return { student_id: roadmap.student_id, updated_at: roadmap.updated_at ?? null, goals };
}

/** FAQ_FIELDS only. */
export function faqView(faq) {
  return pick(faq, FAQ_FIELDS);
}
