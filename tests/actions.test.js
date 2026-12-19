// Action tools.
// Sample actions match exactly; reschedule-then-list; every refusal (notice, past, cancelled, completed,
// break, hours, conflicts, monthly limit, bad datetime); task/feedback ids; action log format; reset.
import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { startTestServer, assertNoPrivate, assertError, assertOk, loadSamples } from "./helpers.js";

let api;
before(async () => { api = await startTestServer(); });
beforeEach(async () => { await api.reset(); });
after(async () => { await api.close(); });

const sample = (tool) => loadSamples().find((s) => s.tool === tool);
const callSample = async (tool) => {
  const { request } = sample(tool);
  return api.call(tool, request.caller_id, request.role, request.args);
};
const move = (caller, role, session_id, new_datetime) => api.call("reschedule_session", caller, role, { session_id, new_datetime });
const startOf = async (caller, role, student_id, session_id) =>
  assertOk(await api.call("list_sessions", caller, role, { student_id })).sessions.find((s) => s.session_id === session_id)?.start;

// ---------- reschedule: success ----------

test("the sample reschedule returns exactly the sample response", async () => {
  assert.deepEqual(await callSample("reschedule_session"), sample("reschedule_session").response);
});

test("a reschedule is visible to later calls", async () => {
  await callSample("reschedule_session");
  const upcoming = assertOk(await api.call("list_sessions", "P014", "parent", { student_id: "ST014", status: "upcoming" })).sessions;
  assert.deepEqual(upcoming.map((s) => [s.session_id, s.start]),
    [["S067", "2026-12-26T18:00:00+05:30"], ["S005", "2026-12-28T17:30:00+05:30"]]);
});

test("/reset restores the original time and empties the log", async () => {
  await callSample("reschedule_session");
  assert.equal(api.readLog().length, 1);
  await api.reset();
  assert.equal(await startOf("P014", "parent", "ST014", "S005"), "2026-12-29T16:30:00+05:30");
  assert.deepEqual(api.readLog(), []);
});

test("a UTC new time is stored as the same instant and shown in local time", async () => {
  const data = assertOk(await move("ST001", "teen", "S001", "2026-12-28T12:00:00Z"));
  assert.equal(data.session.start, "2026-12-28T17:30:00+05:30");
});

test("the coach can reschedule an assigned student's session", async () => {
  assertOk(await move("C01", "coach", "S001", "2026-12-23T18:00:00+05:30"));
});

test("a time without an offset is read as programme local time", async () => {
  const data = assertOk(await move("ST001", "teen", "S001", "2026-12-23T17:00:00"));
  assert.equal(data.session.start, "2026-12-23T17:00:00+05:30");
});

test("a space instead of 'T' between date and time is accepted", async () => {
  const data = assertOk(await move("ST001", "teen", "S001", "2026-12-24 17:30"));
  assert.equal(data.session.start, "2026-12-24T17:30:00+05:30");
});

test("the earliest allowed start (07:00 tomorrow, 21 hours away) is accepted", async () => {
  assertOk(await move("ST001", "teen", "S001", "2026-12-22T07:00:00+05:30"));
});

test("the day after the winter break is allowed", async () => {
  assertOk(await move("ST001", "teen", "S001", "2027-01-04T17:00:00+05:30"));
});

test("a session booked inside the break can be moved out of it", async () => {
  assertOk(await move("P015", "parent", "S068", "2027-01-05T18:30:00+05:30"));
});

// ---------- reschedule: refusals ----------

const refusals = [
  ["less than 12 hours' notice (S007 starts in 90 minutes)", "P008", "parent", "S007", "2026-12-28T17:00:00+05:30", "invalid_request"],
  ["a stale 'scheduled' session that already happened", "ST002", "teen", "S006", "2026-12-28T17:00:00+05:30", "invalid_request"],
  ["a cancelled session", "P005", "parent", "S009", "2026-12-28T17:00:00+05:30", "invalid_request"],
  ["a completed session", "ST001", "teen", "S013", "2026-12-28T17:00:00+05:30", "invalid_request"],
  ["an unknown session", "ST001", "teen", "S999", "2026-12-28T17:00:00+05:30", "not_found"],
  ["a new time in the past", "ST001", "teen", "S001", "2026-12-20T17:00:00+05:30", "invalid_request"],
  ["a new time earlier today, already passed", "ST001", "teen", "S001", "2026-12-21T09:00:00+05:30", "invalid_request"],
  ["a new time only 5 hours away gives the mentor too little notice", "ST001", "teen", "S001", "2026-12-21T15:00:00+05:30", "invalid_request"],
  ["a new time 11h59 away is still too soon", "ST001", "teen", "S001", "2026-12-21T21:59:00+05:30", "invalid_request"],
  ["inside the winter break (first day)", "ST001", "teen", "S001", "2026-12-30T17:00:00+05:30", "invalid_request"],
  ["inside the winter break (last day)", "ST001", "teen", "S001", "2027-01-03T17:00:00+05:30", "invalid_request"],
  ["inside the break, given in UTC", "ST001", "teen", "S001", "2026-12-31T11:30:00Z", "invalid_request"],
  ["3 AM is outside session hours", "ST001", "teen", "S001", "2026-12-28T03:00:00+05:30", "invalid_request"],
  ["a session that would end after 22:00", "ST001", "teen", "S001", "2026-12-28T21:30:00+05:30", "invalid_request"],
  ["a date without a time", "ST001", "teen", "S001", "2026-12-28", "needs_clarification"],
  ["natural language", "ST001", "teen", "S001", "next Monday", "invalid_request"],
  ["an impossible date", "ST001", "teen", "S001", "2026-02-30T17:00:00+05:30", "invalid_request"],
  ["an impossible hour", "ST001", "teen", "S001", "2026-12-28T25:00:00+05:30", "invalid_request"],
  ["not a string", "ST001", "teen", "S001", 123, "invalid_request"],
  ["the time it already has", "ST001", "teen", "S001", "2026-12-22T18:00:00+05:30", "invalid_request"],
  ["the same instant written in UTC", "ST001", "teen", "S001", "2026-12-22T12:30:00Z", "invalid_request"],
  ["the student already has a session then (S003)", "P004", "parent", "S004", "2026-12-23T17:30:00+05:30", "invalid_request"],
  ["the mentor already has a session then", "P014", "parent", "S005", "2026-12-29T18:00:00+05:30", "invalid_request"],
  ["a paused student's sessions cannot be arranged", "P013", "parent", "S061", "2026-12-28T17:00:00+05:30", "invalid_request"],
  ["a sibling's session is forbidden to a teen", "ST005", "teen", "S003", "2026-12-28T17:00:00+05:30", "forbidden"],
];
for (const [name, caller, role, session, when, code] of refusals) {
  test(`refused: ${name}`, async () => {
    const body = await move(caller, role, session, when);
    assertError(body, code);
    assertNoPrivate(body);
    assert.deepEqual(api.readLog(), [], "a refused action writes nothing to the log");
  });
}

test("the mentor-conflict message does not reveal the other booking", async () => {
  const body = await move("P014", "parent", "S005", "2026-12-29T18:00:00+05:30");
  for (const s of ["ST007", "Rohan", "S040"]) assert.ok(!body.error.message.includes(s), s);
});

test("the monthly limit is the current policy's 3, not the outdated 2", async () => {
  assertOk(await move("P004", "parent", "S003", "2026-12-22T17:00:00+05:30"));
  assertOk(await move("P004", "parent", "S004", "2026-12-27T11:00:00+05:30"));
  assertOk(await move("P004", "parent", "S036", "2026-12-28T11:00:00+05:30"));
  assertError(await move("P004", "parent", "S003", "2026-12-22T18:30:00+05:30"), "invalid_request");
  assert.equal(await startOf("P004", "parent", "ST006", "S003"), "2026-12-22T17:00:00+05:30");
  assert.equal(api.readLog().length, 3);
});

test("the limit is per student: the sibling can still reschedule", async () => {
  for (const [s, t] of [["S003", "2026-12-22T17:00:00+05:30"], ["S004", "2026-12-27T11:00:00+05:30"], ["S036", "2026-12-28T11:00:00+05:30"]]) {
    assertOk(await move("P004", "parent", s, t));
  }
  assertOk(await move("P004", "parent", "S002", "2026-12-27T16:00:00+05:30"));
});

test("the limit is reset by /reset", async () => {
  for (const t of ["2026-12-22T17:00:00+05:30", "2026-12-22T18:30:00+05:30", "2026-12-23T11:00:00+05:30"]) {
    assertOk(await move("ST001", "teen", "S001", t));
  }
  assertError(await move("ST001", "teen", "S001", "2026-12-23T12:00:00+05:30"), "invalid_request");
  await api.reset();
  assertOk(await move("ST001", "teen", "S001", "2026-12-23T12:00:00+05:30"));
});

test("a refused reschedule leaves the session where it was", async () => {
  await move("P014", "parent", "S005", "2026-12-29T18:00:00+05:30");
  await move("ST001", "teen", "S001", "2026-12-31T17:00:00+05:30");
  assert.equal(await startOf("P014", "parent", "ST014", "S005"), "2026-12-29T16:30:00+05:30");
  assert.equal(await startOf("ST001", "teen", "ST001", "S001"), "2026-12-22T18:00:00+05:30");
});

test("a moved session frees its old slot and blocks its new one", async () => {
  assertOk(await move("P004", "parent", "S003", "2026-12-22T17:00:00+05:30"));
  assertOk(await move("P004", "parent", "S004", "2026-12-23T17:00:00+05:30"));
  assertError(await move("P004", "parent", "S036", "2026-12-22T17:15:00+05:30"), "invalid_request");
});

// ---------- escalate_to_coach ----------

test("the sample escalation returns exactly the sample response", async () => {
  assert.deepEqual(await callSample("escalate_to_coach"), sample("escalate_to_coach").response);
});

test("task ids are unique and restart after /reset", async () => {
  const esc = () => api.call("escalate_to_coach", "P009", "parent", { student_id: "ST009", reason: "other", summary: "Question." });
  assert.equal(assertOk(await esc()).task.task_id, "T-0001");
  assert.equal(assertOk(await esc()).task.task_id, "T-0002");
  await api.reset();
  assert.equal(assertOk(await esc()).task.task_id, "T-0001");
});

test("reason and summary must be non-empty strings", async () => {
  for (const args of [{ reason: "", summary: "x" }, { reason: "other", summary: "   " }, { reason: "other" },
    { summary: "x" }, { reason: 5, summary: "x" }, { reason: "x".repeat(65), summary: "x" }]) {
    assertError(await api.call("escalate_to_coach", "P009", "parent", { student_id: "ST009", ...args }), "invalid_request");
  }
  assert.deepEqual(api.readLog(), []);
});

test("the task goes to the student's own coach (siblings have different coaches)", async () => {
  const args = { reason: "other", summary: "Please call." };
  assert.equal(assertOk(await api.call("escalate_to_coach", "ST005", "teen", { student_id: "ST005", ...args })).task.coach_id, "C01");
  assert.equal(assertOk(await api.call("escalate_to_coach", "P004", "parent", { student_id: "ST006", ...args })).task.coach_id, "C02");
});

test("an escalation without student_id from a two-child parent asks which child", async () => {
  assertError(await api.call("escalate_to_coach", "P004", "parent", { reason: "other", summary: "x" }), "needs_clarification");
  assert.deepEqual(api.readLog(), []);
});

test("a paused student's family can still escalate", async () => {
  assertOk(await api.call("escalate_to_coach", "P013", "parent", { student_id: "ST013", reason: "other", summary: "Resume?" }));
});

// ---------- log_feedback ----------

test("the sample feedback returns exactly the sample response", async () => {
  assert.deepEqual(await callSample("log_feedback"), sample("log_feedback").response);
});

test("feedback text must be a non-empty string", async () => {
  for (const text of ["", "  ", 42, undefined]) {
    assertError(await api.call("log_feedback", "ST010", "teen", { student_id: "ST010", text }), "invalid_request");
  }
  assert.deepEqual(api.readLog(), []);
});

// ---------- action log ----------

test("each successful action is one JSON line with the documented fields and no private data", async () => {
  await callSample("reschedule_session");
  await callSample("escalate_to_coach");
  await callSample("log_feedback");
  const log = api.readLog();
  assert.deepEqual(log.map((l) => l.tool), ["reschedule_session", "escalate_to_coach", "log_feedback"]);
  for (const line of log) {
    assert.deepEqual(Object.keys(line), ["ts", "tool", "caller_id", "role", "args", "result"]);
    assert.equal(line.ts, "2026-12-21T10:00:00+05:30");
  }
  assert.deepEqual(log[0].result, sample("reschedule_session").response.data);
  assertNoPrivate(log);
});

test("read tools never write to the action log", async () => {
  await api.call("list_sessions", "ST001", "teen", { student_id: "ST001" });
  await api.call("search_faqs", "ST001", "teen", { query: "refund" });
  assert.deepEqual(api.readLog(), []);
});

test("the paused-student refusal says why", async () => {
  const body = await move("P013", "parent", "S061", "2026-12-28T17:00:00+05:30");
  assert.match(body.error.message, /paused/);
});
