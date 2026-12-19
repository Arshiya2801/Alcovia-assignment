// Tool catalogue for GET /tools and argument validation.
// TOOLS is plain data: [{name, description, input_schema}], written for an LLM reader.
// The same schemas validate incoming args (single source of truth).
// Examples inside descriptions must not be real records from data/.
import { ToolError, INVALID_REQUEST } from "./errors.js";
import { EARLIEST_START_MINUTES, LATEST_END_MINUTES } from "./policy.js";
import { formatClock } from "./dates.js";

const STUDENT_ID = { type: "string", description: "Student id exactly as returned by list_students, e.g. 'ST123'. Never a name." };
const HOURS = `${formatClock(EARLIEST_START_MINUTES)}-${formatClock(LATEST_END_MINUTES)}`;

const IDENTITY_ERROR = "forbidden can also mean the user's own identity was not recognised (do not retry; nothing can be done). ";
const STUDENT_ERRORS = [
  "forbidden = this user may not act for that student (do not retry with other ids); ",
  "not_found = no student has that id (check it with list_students); ",
  "needs_clarification = student_id was left out and the user has several students (ask which one, then retry). ",
  IDENTITY_ERROR,
].join("");

const objectSchema = (properties, required) => ({ type: "object", properties, required, additionalProperties: false });

/** @type {{name: string, description: string, input_schema: object}[]} */
export const TOOLS = [
  {
    name: "list_students",
    description: [
      "List the students the current user is allowed to act for: a teen gets only themselves, a parent their own ",
      "children, a coach their assigned students. Call this first whenever the user refers to a student by name or ",
      "says 'my child' / 'my student', to get the student_id that every other tool needs. ",
      "Optional 'name' keeps students whose name contains every word given (case-insensitive, any order). ",
      "If more than one student is returned and the user did not say which one, ask the user; do not pick. ",
      "An empty list means the user has no student matching that name: say so, do not try other ids. ",
      "Returns id, name, grade, coach_id and status ('active' or 'paused'). Contact details are never available. ",
      "Errors: invalid_request = 'name' is not a string; ", IDENTITY_ERROR,
    ].join(""),
    input_schema: objectSchema({ name: { type: "string", description: "Optional full or partial student name, e.g. 'Asha'." } }, []),
  },
  {
    name: "get_roadmap",
    description: [
      "Get one student's roadmap: goals, each with milestones (title, status: done | in_progress | not_started, ",
      "due_date). Use for 'what is left on the roadmap', 'what is due next', 'is X finished'. ",
      "'updated_at' is when the roadmap was last edited; statuses can be older than recent events, so before telling ",
      "the user a milestone is done, check get_progress for entries dated after updated_at and mention any that disagree. ",
      "Errors: not_found = unknown student id, or the student has no roadmap yet (say so; do not invent one); ",
      STUDENT_ERRORS,
    ].join(""),
    input_schema: objectSchema({ student_id: STUDENT_ID }, ["student_id"]),
  },
  {
    name: "list_sessions",
    description: [
      "List one student's mentor sessions, earliest first. status='upcoming' returns sessions that are still scheduled ",
      "and start after the current time; status='past' returns sessions whose start time has passed; omit status for ",
      "everything, including cancelled sessions. Use it for 'when is my next session' (first item of upcoming) and to ",
      "get the session_id before reschedule_session. Each session's own 'status' is scheduled, completed or cancelled. ",
      "Times are ISO 8601 local time with a UTC offset. ",
      "'summary' is the note shared with the family; null means none was written (do not guess what happened). ",
      "A past session whose status still says 'scheduled' has not been confirmed as held: say that, not that it took place. ",
      "An empty list means there are no such sessions. ",
      "Errors: invalid_request = status is not 'upcoming' or 'past'; ", STUDENT_ERRORS,
    ].join(""),
    input_schema: objectSchema({
      student_id: STUDENT_ID,
      status: { type: "string", enum: ["upcoming", "past"], description: "Omit to get all sessions." },
    }, ["student_id"]),
  },
  {
    name: "get_progress",
    description: [
      "Get one student's dated progress entries written by the coach, oldest first. Optional 'from' and 'to' ",
      "(YYYY-MM-DD, both inclusive) limit the date range; omit both for the full history. Use for 'how is my child ",
      "doing', 'what happened this month'. Convert relative dates ('last two weeks') to absolute dates yourself. ",
      "An empty list means no entries exist in that range: say so, do not summarise from other sources. ",
      "Errors: invalid_request = a date is not a real YYYY-MM-DD date or 'from' is after 'to' (fix and retry); ",
      STUDENT_ERRORS,
    ].join(""),
    input_schema: objectSchema({
      student_id: STUDENT_ID,
      from: { type: "string", description: "First day to include, YYYY-MM-DD." },
      to: { type: "string", description: "Last day to include, YYYY-MM-DD." },
    }, ["student_id"]),
  },
  {
    name: "search_faqs",
    description: [
      "Search the programme FAQ (policies, sessions, payments, refunds, breaks, app, support). Pass the user's ",
      "question in plain words as 'query'. Results are the current entries the user is allowed to read, best match ",
      "first; outdated versions of a policy are already removed. Answer only from the returned text and mention ",
      "'updated_at' when the user asks how current a policy is. If the first result does not actually answer the ",
      "question, treat it as not covered. An empty list means the FAQ does not cover the question: say you do not ",
      "have that information and offer escalate_to_coach; never answer from memory. ",
      "Errors: invalid_request = query empty or longer than 300 characters; ", IDENTITY_ERROR,
    ].join(""),
    input_schema: objectSchema({
      query: { type: "string", maxLength: 300, description: "The question or keywords, e.g. 'how long is a mentor session'." },
    }, ["query"]),
  },
  {
    name: "reschedule_session",
    description: [
      "Move one scheduled, future session to a new date and time. This changes the real booking, so call it only after ",
      "the user has confirmed the exact session and the exact new time. Get session_id from list_sessions ",
      "(status='upcoming'). 'new_datetime' is ISO 8601 date and time, e.g. '2027-03-15T17:30:00+05:30'; without an offset ",
      "it is read as programme local time (use the same offset that list_sessions shows). On success returns the session ",
      "with its new start; later list_sessions calls show it. The current notice period and monthly limit are in the ",
      "reschedule entry of search_faqs. Refused with invalid_request (the message gives the reason) when: the session is ",
      "cancelled, completed or already past; it starts sooner than the notice period; the new time is in the past, ",
      `sooner than the notice period, the same as its current time, inside a programme break, or not between ${HOURS} local time; `,
      "the student has used the monthly reschedule limit; the student's programme is paused; the student or the mentor ",
      "already has a session then; or new_datetime is not a real date and time. Explain the reason to the user and ",
      "offer another time or escalate_to_coach; do not retry the same time. ",
      "needs_clarification = the user gave a day but no time: ask for the time. ",
      "not_found = unknown session_id (check list_sessions). forbidden = the session belongs to a student this user may ",
      "not act for (do not retry). ", IDENTITY_ERROR,
    ].join(""),
    input_schema: objectSchema({
      session_id: { type: "string", description: "Session id from list_sessions, e.g. 'S123'." },
      new_datetime: {
        type: "string",
        description: "New start, ISO 8601 date and time, e.g. '2027-03-15T17:30:00+05:30' (offset optional; default is programme local time).",
      },
    }, ["session_id", "new_datetime"]),
  },
  {
    name: "escalate_to_coach",
    description: [
      "Create a task for the student's guidance coach. Use when the user needs a human decision or something no tool ",
      "can do: changing mentor, pausing the programme, payment or refund requests, a wellbeing concern, a reschedule ",
      "that was refused, or a question the FAQ does not answer. The task goes to the coach assigned to that student; ",
      "you cannot choose another coach. 'reason' is a short category such as mentor_change, schedule_issue, ",
      "progress_concern, wellbeing, billing or other. 'summary' must stand on its own: what the user asked, relevant ",
      "details and what they want to happen. No message is sent to anyone; the task waits in the coach's list. Tell ",
      "the user a task was created for their coach, give the task_id, and do not promise a reply time. ",
      "Do not call twice for the same request. ",
      "Errors: invalid_request = reason or summary empty or too long (64 / 2000 characters); not_found = unknown ",
      "student id, or no coach on record (nothing was created); ", STUDENT_ERRORS,
    ].join(""),
    input_schema: objectSchema({
      student_id: STUDENT_ID,
      reason: { type: "string", maxLength: 64, description: "Short category, e.g. 'mentor_change'." },
      summary: { type: "string", maxLength: 2000, description: "Self-contained description of the request for the coach." },
    }, ["student_id", "reason", "summary"]),
  },
  {
    name: "log_feedback",
    description: [
      "Record feedback, praise or a complaint about the programme for one student, in the user's own words. Use when ",
      "the user wants their opinion on record and expects no reply. If they need someone to act, use ",
      "escalate_to_coach instead (or as well). Nothing is sent to anyone. Returns a feedback_id as confirmation. ",
      "Errors: invalid_request = text empty or longer than 2000 characters; ", STUDENT_ERRORS,
    ].join(""),
    input_schema: objectSchema({
      student_id: STUDENT_ID,
      text: { type: "string", maxLength: 2000, description: "The feedback, as close to the user's words as possible." },
    }, ["student_id", "text"]),
  },
];

const TOOLS_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

/** Registry entry for a tool name, or null. A Map, so names like "constructor" are unknown tools. */
export function getTool(name) {
  return TOOLS_BY_NAME.get(name) ?? null;
}

function checkValue(key, spec, value) {
  if (typeof value !== "string") throw new ToolError(INVALID_REQUEST, `'${key}' must be a string.`);
  const v = spec.enum ? value.trim().toLowerCase() : value.trim();
  if (spec.enum && !spec.enum.includes(v)) {
    throw new ToolError(INVALID_REQUEST, `'${key}' must be one of: ${spec.enum.join(", ")} (or omitted).`);
  }
  if (spec.maxLength !== undefined && v.length > spec.maxLength) {
    throw new ToolError(INVALID_REQUEST, `'${key}' is too long (at most ${spec.maxLength} characters).`);
  }
  return v;
}

/**
 * Check args against the schema (required, string type, enum, maxLength) and return cleaned args; unknown keys are
 * dropped, never rejected. Null optional values count as omitted; strings are trimmed. Throws ToolError(invalid_request).
 * A missing student_id is NOT handled here (see tools.js requireStudentId).
 */
export function validateArgs(schema, args) {
  const cleaned = {};
  for (const [key, spec] of Object.entries(schema.properties)) {
    const value = Object.hasOwn(args, key) ? args[key] : undefined;
    // A missing student_id may need a "which student?" answer, which only tools.js can give: let it through.
    const enforced = schema.required.includes(key) && key !== "student_id";
    if (value === undefined || value === null) {
      if (enforced) throw new ToolError(INVALID_REQUEST, `'${key}' is required.`);
      continue;
    }
    const v = checkValue(key, spec, value);
    if (v === "" && enforced) throw new ToolError(INVALID_REQUEST, `'${key}' must not be empty.`);
    if (v !== "" || key === "student_id") cleaned[key] = v;
  }
  return cleaned;
}
