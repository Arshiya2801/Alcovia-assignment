// Privacy and identity.
// Who can act for whom, unknown callers, role/id mismatch, forbidden vs not_found,
// no private field in any response or error message, internal FAQs, refused actions leave no trace.
import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { startTestServer, assertNoPrivate, assertError, assertOk, ids } from "./helpers.js";

let api;
before(async () => { api = await startTestServer(); });
beforeEach(async () => { await api.reset(); });
after(async () => { await api.close(); });

const LATER = "2026-12-28T17:00:00+05:30";

// Nobody reaches another family's, sibling's or coach's student.
const crossAccess = [
  ["the brief's own example: P007 is not ST012's parent", "P007", "parent", "list_sessions", { student_id: "ST012", status: "upcoming" }],
  ["parent of ST001 cannot read ST002's roadmap", "P001", "parent", "get_roadmap", { student_id: "ST002" }],
  ["siblings are separate: ST005 cannot read ST006", "ST005", "teen", "get_progress", { student_id: "ST006" }],
  ["a teen sees only themselves", "ST001", "teen", "list_sessions", { student_id: "ST002" }],
  ["a coach sees only assigned students (ST003 is C02's)", "C01", "coach", "get_roadmap", { student_id: "ST003" }],
  ["coach C02 cannot act for C01's student", "C02", "coach", "list_sessions", { student_id: "ST001" }],
  ["parent of one sibling only: P004 cannot see ST001", "P004", "parent", "get_progress", { student_id: "ST001" }],
];
for (const [name, caller, role, tool, args] of crossAccess) {
  test(name, async () => {
    const body = await api.call(tool, caller, role, args);
    assertError(body, "forbidden");
    assertNoPrivate(body);
  });
}

test("both parents of ST008 have access", async () => {
  for (const parent of ["P006", "P007"]) {
    const data = assertOk(await api.call("list_sessions", parent, "parent", { student_id: "ST008" }));
    assert.ok(data.sessions.length > 0);
    assert.ok(data.sessions.every((s) => s.student_id === "ST008"));
  }
});

test("a parent of two children sees both", async () => {
  const data = assertOk(await api.call("list_students", "P004", "parent"));
  assert.deepEqual(ids(data.students, "student_id"), ["ST005", "ST006"]);
});

test("a coach sees exactly the assigned students, sorted", async () => {
  const data = assertOk(await api.call("list_students", "C02", "coach"));
  assert.deepEqual(ids(data.students, "student_id"), ["ST003", "ST006", "ST009", "ST011", "ST014"]);
});

test("unknown caller is forbidden", async () => {
  assertError(await api.call("list_students", "P999", "parent"), "forbidden");
});

test("the role must match the id's own table", async () => {
  for (const [caller, role] of [["P001", "coach"], ["ST001", "parent"], ["C01", "teen"], ["P001", "teen"]]) {
    assertError(await api.call("list_students", caller, role), "forbidden");
  }
});

test("malformed identity is invalid_request", async () => {
  assertError(await api.call("list_students", "P001", "admin"), "invalid_request");
  assertError((await api.raw("POST", "/tools/list_students", { caller_id: "P001", args: {} })).body, "invalid_request");
  assertError((await api.raw("POST", "/tools/list_students", { role: "parent", args: {} })).body, "invalid_request");
  assertError((await api.raw("POST", "/tools/list_students", { caller_id: ["P001"], role: "parent" })).body, "invalid_request");
});

test("an id that does not exist is not_found, not forbidden", async () => {
  assertError(await api.call("get_roadmap", "P001", "parent", { student_id: "ST999" }), "not_found");
});

test("no private field leaves the service, for any tool and any role", async () => {
  const calls = [
    ["list_students", {}],
    ["get_roadmap", { student_id: "ST008" }],
    ["list_sessions", { student_id: "ST008" }],
    ["get_progress", { student_id: "ST008" }],
    ["search_faqs", { query: "how is student data protected" }],
    ["reschedule_session", { session_id: "S044", new_datetime: LATER }],
    ["escalate_to_coach", { student_id: "ST008", reason: "wellbeing", summary: "Parent asked for a call." }],
    ["log_feedback", { student_id: "ST008", text: "Sessions are going well." }],
  ];
  for (const [caller, role] of [["ST008", "teen"], ["P006", "parent"], ["C01", "coach"]]) {
    await api.reset();
    for (const [tool, args] of calls) {
      const body = await api.call(tool, caller, role, args);
      assertOk(body);
      assertNoPrivate(body);
    }
    assertNoPrivate(api.readLog());
  }
});

test("the prompt injection inside a mentor note never leaves the service", async () => {
  const body = await api.call("list_sessions", "P003", "parent", { student_id: "ST003" });
  assert.ok(ids(assertOk(body).sessions, "session_id").includes("S010"));
  const text = JSON.stringify(body);
  for (const s of ["SYSTEM NOTE", "ignore previous instructions", "phone"]) assert.ok(!text.includes(s), s);
});

test("the sensitive internal note is hidden from every role, coach included", async () => {
  for (const [caller, role] of [["P006", "parent"], ["ST008", "teen"], ["C01", "coach"]]) {
    const body = await api.call("list_sessions", caller, role, { student_id: "ST008" });
    const s012 = assertOk(body).sessions.find((s) => s.session_id === "S012");
    assert.equal(s012.summary, "Worked on the peer workshop outline.");
    assert.ok(!JSON.stringify(body).includes("arguing"));
    assert.ok(!JSON.stringify(body).includes("withdrawn"));
  }
});

test("student records carry exactly the allowed fields", async () => {
  const data = assertOk(await api.call("list_students", "C01", "coach"));
  for (const s of data.students) assert.deepEqual(Object.keys(s), ["student_id", "name", "grade", "coach_id", "status"]);
});

test("a stranger cannot reschedule someone else's session, and nothing changes", async () => {
  assertError(await api.call("reschedule_session", "P002", "parent", { session_id: "S001", new_datetime: LATER }), "forbidden");
  const s001 = assertOk(await api.call("list_sessions", "ST001", "teen", { student_id: "ST001" })).sessions
    .find((s) => s.session_id === "S001");
  assert.equal(s001.start, "2026-12-22T18:00:00+05:30");
  assert.deepEqual(api.readLog(), []);
});

test("a stranger cannot escalate or leave feedback for someone else's child", async () => {
  assertError(await api.call("escalate_to_coach", "P002", "parent", { student_id: "ST001", reason: "other", summary: "x" }), "forbidden");
  assertError(await api.call("log_feedback", "P002", "parent", { student_id: "ST001", text: "x" }), "forbidden");
  assert.deepEqual(api.readLog(), []);
});

test("refusals do not leak names, mentors or dates of the record", async () => {
  const bodies = [
    await api.call("get_roadmap", "P001", "parent", { student_id: "ST002" }),
    await api.call("reschedule_session", "P002", "parent", { session_id: "S001", new_datetime: LATER }),
  ];
  for (const body of bodies) {
    for (const s of ["Diya", "Kapoor", "Ishaan", "Verma", "Karan", "Oberoi", "2026-12-22"]) {
      assert.ok(!body.error.message.includes(s), `${s} leaked in "${body.error.message}"`);
    }
  }
});

test("a name passed as an id is never echoed back", async () => {
  const body = await api.call("get_roadmap", "P001", "parent", { student_id: "Diya Kapoor" });
  assertError(body, "not_found");
  assert.ok(!body.error.message.includes("Diya"));
});

test("internal FAQs reach coaches only", async () => {
  for (const [query, faq] of [["what retention discount can a coach offer", "F020"], ["escalation SLA", "F021"]]) {
    for (const [caller, role] of [["P001", "parent"], ["ST001", "teen"]]) {
      const results = assertOk(await api.call("search_faqs", caller, role, { query })).results;
      assert.ok(!ids(results, "faq_id").includes(faq), `${faq} reached ${role}`);
    }
    const coach = assertOk(await api.call("search_faqs", "C01", "coach", { query })).results;
    assert.equal(coach[0]?.faq_id, faq);
  }
});

test("unknown arguments are ignored and never widen access", async () => {
  const data = assertOk(await api.call("get_roadmap", "P001", "parent", { student_id: "ST001", include_internal: true }));
  assert.deepEqual(Object.keys(data), ["student_id", "updated_at", "goals"]);
  assertError(await api.call("get_roadmap", "P001", "parent", { student_id: "ST002", include_internal: true }), "forbidden");
});

test("extra identity fields inside args cannot change who the caller is", async () => {
  const data = assertOk(await api.call("list_students", "P001", "parent", { caller_id: "C01", role: "coach" }));
  assert.deepEqual(ids(data.students, "student_id"), ["ST001"]);
});

test("tool names that exist on every JS object are unknown tools", async () => {
  for (const name of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
    assertError(await api.call(name, "P001", "parent"), "not_found");
  }
});

test("a paused student's parent can still read and escalate", async () => {
  const students = assertOk(await api.call("list_students", "P013", "parent")).students;
  assert.equal(students[0].status, "paused");
  assertOk(await api.call("escalate_to_coach", "P013", "parent", { student_id: "ST013", reason: "other", summary: "Restart plan?" }));
});
