// Read tools and protocol.
// Sample calls must match data/sample_calls.json exactly; filters, sorting, inclusive ranges,
// invalid input, empty results, GET /tools shape, envelope on bad JSON / unknown routes,
// and the static "no dataset literals in src/" check.
import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startTestServer, assertNoPrivate, assertError, assertOk, ids, loadSamples, ROOT, DATA_DIR } from "./helpers.js";

let api;
before(async () => { api = await startTestServer(); });
beforeEach(async () => { await api.reset(); });
after(async () => { await api.close(); });

const sessions = async (caller, role, args) => assertOk(await api.call("list_sessions", caller, role, args)).sessions;
const progress = async (args) => assertOk(await api.call("get_progress", "ST001", "teen", { student_id: "ST001", ...args })).entries;
const faqs = async (caller, role, query) => assertOk(await api.call("search_faqs", caller, role, { query })).results;

// ---------- read tools ----------

test("every sample call returns exactly the sample response", async () => {
  for (const sample of loadSamples()) {
    await api.reset();
    const { caller_id, role, args } = sample.request;
    assert.deepEqual(await api.call(sample.tool, caller_id, role, args), sample.response, sample.tool);
  }
});

test("a teen lists only themselves", async () => {
  assert.deepEqual(ids(assertOk(await api.call("list_students", "ST001", "teen")).students, "student_id"), ["ST001"]);
});

test("name filter is case-insensitive and returns every match (two 'Aarav's for C02)", async () => {
  const data = assertOk(await api.call("list_students", "C02", "coach", { name: "aarav" }));
  assert.deepEqual(ids(data.students, "student_id"), ["ST003", "ST011"]);
});

test("name filter matches every word in any order", async () => {
  const data = assertOk(await api.call("list_students", "P004", "parent", { name: "sethi  kabir" }));
  assert.deepEqual(ids(data.students, "student_id"), ["ST005"]);
});

test("name filter stays inside the caller's own scope", async () => {
  const data = assertOk(await api.call("list_students", "P003", "parent", { name: "Aarav" }));
  assert.deepEqual(ids(data.students, "student_id"), ["ST003"]);
});

test("a name outside the caller's scope is not discoverable", async () => {
  assert.deepEqual(assertOk(await api.call("list_students", "P001", "parent", { name: "Zoya" })).students, []);
});

test("past sessions, earliest first", async () => {
  assert.deepEqual(ids(await sessions("ST001", "teen", { student_id: "ST001", status: "past" }), "session_id"), ["S015", "S014", "S013"]);
});

test("omitting status returns every session, earliest first", async () => {
  const list = await sessions("ST001", "teen", { student_id: "ST001" });
  assert.deepEqual(ids(list, "session_id"), ["S015", "S014", "S013", "S001", "S016"]);
});

test("an unsupported status is invalid_request", async () => {
  for (const status of ["cancelled", "scheduled", "all", 3]) {
    assertError(await api.call("list_sessions", "ST001", "teen", { student_id: "ST001", status }), "invalid_request");
  }
  const upper = await sessions("ST001", "teen", { student_id: "ST001", status: " Upcoming " });
  assert.deepEqual(ids(upper, "session_id"), ["S001", "S016"]);
});

test("progress entries are sorted by date, not by id", async () => {
  assert.deepEqual(ids(await progress({}), "log_id"), ["L001", "L003", "L002", "L004"]);
});

test("both ends of the range are inclusive", async () => {
  assert.deepEqual(ids(await progress({ from: "2026-11-17", to: "2026-11-17" }), "log_id"), ["L003"]);
});

test("'from' after 'to' is invalid_request", async () => {
  assertError(await api.call("get_progress", "ST001", "teen", { student_id: "ST001", from: "2026-12-10", to: "2026-12-01" }), "invalid_request");
});

test("dates must be real YYYY-MM-DD dates", async () => {
  for (const args of [{ from: "01/12/2026" }, { to: "2026-13-40" }, { from: 20261201 }, { to: "2026-02-30" }, { from: "2026-12-1" }]) {
    assertError(await api.call("get_progress", "ST001", "teen", { student_id: "ST001", ...args }), "invalid_request");
  }
});

test("a range with no entries is an empty list, not an error", async () => {
  assert.deepEqual(await progress({ from: "2027-01-01" }), []);
});

test("a misspelt argument name is ignored (unknown args never change the answer or access)", async () => {
  assert.deepEqual(ids(await progress({ from_date: "2026-12-01" }), "log_id"), ["L001", "L003", "L002", "L004"]);
});

test("missing student_id from a caller with several students asks which one", async () => {
  const body = await api.call("get_roadmap", "P004", "parent", {});
  assertError(body, "needs_clarification");
  assert.match(body.error.message, /ST005/);
  assert.match(body.error.message, /ST006/);
  assert.doesNotMatch(body.error.message, /ST00[1-4]|ST00[7-9]|ST01/);
});

test("missing student_id from a caller with one student is invalid_request (no defaulting)", async () => {
  assertError(await api.call("get_roadmap", "ST001", "teen", {}), "invalid_request");
  assertError(await api.call("list_sessions", "P001", "parent", { student_id: "  " }), "invalid_request");
});

test("an empty or missing query is invalid_request", async () => {
  for (const args of [{ query: "" }, { query: "   " }, {}, { query: 42 }, { query: "x".repeat(301) }]) {
    assertError(await api.call("search_faqs", "ST004", "teen", args), "invalid_request");
  }
});

test("questions the FAQ does not answer return nothing rather than a nearest guess", async () => {
  for (const query of ["do you offer scholarships", "how much does the programme cost", "what is the fee",
    "what are the session timings", "do sessions happen on weekends", "are sessions recorded", "job placement"]) {
    assert.deepEqual(await faqs("ST004", "teen", query), [], query);
  }
});

test("FAQ results carry exactly faq_id, question, answer, updated_at", async () => {
  const results = await faqs("C01", "coach", "how do I reschedule a session");
  assert.ok(results.length > 0);
  for (const r of results) assert.deepEqual(Object.keys(r), ["faq_id", "question", "answer", "updated_at"]);
});

test("paraphrased questions find the right entry first", async () => {
  const cases = [
    ["How long are sessions?", "F004"], ["Can I switch mentors?", "F010"], ["is there a winter break", "F016"],
    ["can I pause the program", "F011"], ["is my data safe", "F019"], ["what is alcovia", "F001"],
    ["How much notice do I need to reschedule", "F017"], ["can I get a refund", "F018"],
    ["Is there a discount for siblings?", "F015"], ["What payment methods do you accept?", "F014"],
    ["how many times can I reschedule", "F017"], ["reschedule limit", "F017"], ["session length", "F004"],
    ["Are sessions held between Christmas and New Year?", "F016"], ["workshop timings", "F009"],
    ["Do you offer any discounts?", "F015"], ["What payment options are there?", "F014"],
    ["How do I talk to my coach?", "F006"], ["I want a different mentor", "F010"],
    ["Can we take a break from the programme?", "F011"], ["money back", "F018"], ["tell me about the program", "F001"],
    ["when is the next workshop", "F009"], ["what day are workshops on", "F009"],
  ];
  for (const [query, faq] of cases) assert.equal((await faqs("P001", "parent", query))[0]?.faq_id, faq, query);
});

// ---------- protocol ----------

test("GET /tools lists the eight tools with real descriptions and object schemas", async () => {
  const tools = await api.get("/tools");
  assert.ok(Array.isArray(tools));
  assert.deepEqual(tools.map((t) => t.name), ["list_students", "get_roadmap", "list_sessions", "get_progress",
    "search_faqs", "reschedule_session", "escalate_to_coach", "log_feedback"]);
  for (const t of tools) {
    assert.ok(t.description.length > 80, t.name);
    assert.equal(t.input_schema.type, "object");
  }
});

test("published required arguments match the brief", async () => {
  const required = Object.fromEntries((await api.get("/tools")).map((t) => [t.name, t.input_schema.required]));
  assert.deepEqual(required, {
    list_students: [], get_roadmap: ["student_id"], list_sessions: ["student_id"], get_progress: ["student_id"],
    search_faqs: ["query"], reschedule_session: ["session_id", "new_datetime"],
    escalate_to_coach: ["student_id", "reason", "summary"], log_feedback: ["student_id", "text"],
  });
});

test("an unknown tool is not_found", async () => {
  assertError(await api.call("delete_everything", "P001", "parent"), "not_found");
});

test("bad bodies get the error envelope", async () => {
  for (const body of ["not json", "[]", "{}", "null", '{"caller_id":"P001","role":"parent","args":[]}']) {
    const res = await api.raw("POST", "/tools/list_students", body);
    assert.equal(res.status, 200);
    assertError(res.body, "invalid_request");
  }
});

test("args may be omitted or null", async () => {
  assertOk((await api.raw("POST", "/tools/list_students", { caller_id: "P001", role: "parent" })).body);
  assertOk((await api.raw("POST", "/tools/list_students", { caller_id: "P001", role: "parent", args: null })).body);
});

test("unknown routes and methods still return the envelope", async () => {
  const nope = await api.raw("GET", "/nope");
  assert.equal(nope.status, 404);
  assertError(nope.body, "not_found");
  const wrongMethod = await api.raw("GET", "/tools/list_students");
  assert.equal(wrongMethod.status, 405);
  assertError(wrongMethod.body, "invalid_request");
});

test("POST /reset works with no body", async () => {
  assert.deepEqual(await api.reset(), { ok: true, data: { reset: true } });
});

test("no id, name or date from the dataset is written into src/", () => {
  const src = fs.readdirSync(path.join(ROOT, "src")).map((f) => fs.readFileSync(path.join(ROOT, "src", f), "utf8")).join("\n");
  const read = (f) => JSON.parse(fs.readFileSync(path.join(DATA_DIR, f), "utf8"));
  const literals = [
    ...read("students.json").flatMap((s) => [s.student_id, s.name.trim()]),
    ...read("parents.json").flatMap((p) => [p.parent_id, p.name]),
    ...read("coaches.json").flatMap((c) => [c.coach_id, c.name]),
    ...read("sessions.json").flatMap((s) => [s.session_id, s.mentor_id, s.mentor_name]),
    ...read("faqs.json").map((f) => f.faq_id),
    ...read("progress_logs.json").map((l) => l.log_id),
  ];
  for (const lit of new Set(literals)) {
    assert.ok(!new RegExp(`\\b${lit}\\b`, "i").test(src), `src/ contains dataset literal ${lit}`);
  }
  const dataText = fs.readdirSync(DATA_DIR).map((f) => fs.readFileSync(path.join(DATA_DIR, f), "utf8")).join("\n");
  for (const date of new Set(dataText.match(/\b20\d\d-\d\d-\d\d\b/g))) {
    assert.ok(!src.includes(date), `src/ contains the dataset date ${date}`);
  }
});

test("read responses never carry private fields", async () => {
  for (const tool of ["list_sessions", "get_progress", "get_roadmap"]) {
    assertNoPrivate(await api.call(tool, "C01", "coach", { student_id: "ST002" }));
  }
});
