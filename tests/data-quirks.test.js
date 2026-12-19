// Messy-data cases.
// UTC vs +05:30 timestamps, stale "scheduled" status, cancelled future session, duplicate row,
// null summary, name whitespace, DD/MM/YYYY dates, lower-case foreign key, paused and brand-new students,
// superseded FAQs, roadmap vs progress contradiction.
import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { startTestServer, assertNoPrivate, assertError, assertOk, ids } from "./helpers.js";

let api;
before(async () => { api = await startTestServer(); });
beforeEach(async () => { await api.reset(); });
after(async () => { await api.close(); });

const sessions = async (caller, role, student_id, status) =>
  assertOk(await api.call("list_sessions", caller, role, status ? { student_id, status } : { student_id })).sessions;
const progress = async (caller, args) => assertOk(await api.call("get_progress", caller, "parent", args)).entries;
const faqIds = async (query) => ids(assertOk(await api.call("search_faqs", "P001", "parent", { query })).results, "faq_id");

test("a UTC start 90 minutes after now is upcoming, and shown in local time", async () => {
  const list = await sessions("P008", "parent", "ST007", "upcoming");
  assert.deepEqual(ids(list, "session_id"), ["S007", "S040"]);
  assert.equal(list[0].start, "2026-12-21T11:30:00+05:30");
});

test("a UTC start in the past is past, in instant order", async () => {
  const list = await sessions("P010", "parent", "ST010", "past");
  assert.deepEqual(ids(list, "session_id"), ["S049", "S050", "S051", "S008"]);
  assert.equal(list.at(-1).start, "2026-12-20T18:00:00+05:30");
});

test("a stale 'scheduled' session in the past is not upcoming", async () => {
  assert.deepEqual(ids(await sessions("ST002", "teen", "ST002", "upcoming"), "session_id"), ["S020"]);
});

test("...it is listed as past with its stored status", async () => {
  const list = await sessions("ST002", "teen", "ST002", "past");
  assert.deepEqual(ids(list, "session_id"), ["S019", "S006", "S017", "S018"]);
  assert.equal(list.find((s) => s.session_id === "S006").status, "scheduled");
});

test("a cancelled future session is not upcoming", async () => {
  assert.deepEqual(ids(await sessions("P005", "parent", "ST004", "upcoming"), "session_id"), ["S028"]);
});

test("...but it is listed (as cancelled) when status is omitted, and is not past", async () => {
  const all = await sessions("P005", "parent", "ST004");
  assert.equal(all.length, 5);
  assert.equal(all.find((s) => s.session_id === "S009").status, "cancelled");
  assert.deepEqual(ids(await sessions("P005", "parent", "ST004", "past"), "session_id"), ["S025", "S026", "S027"]);
});

test("a duplicated session row is listed once", async () => {
  const list = await sessions("P012", "parent", "ST012");
  assert.equal(list.length, 4);
  assert.equal(list.filter((s) => s.session_id === "S057").length, 1);
});

test("a session with no family summary has summary null, not a guess", async () => {
  const s011 = (await sessions("P009", "parent", "ST009", "past")).find((s) => s.session_id === "S011");
  assert.equal(s011.summary, null);
  assert.equal(s011.status, "completed");
});

test("stray whitespace in a name is cleaned, case is kept", async () => {
  const students = assertOk(await api.call("list_students", "C02", "coach")).students;
  assert.equal(students.find((s) => s.student_id === "ST011").name, "aarav khanna");
});

test("DD/MM/YYYY log dates are converted and filtered correctly", async () => {
  const entries = await progress("P002", { student_id: "ST002", from: "2026-12-01", to: "2026-12-21" });
  assert.deepEqual(ids(entries, "log_id"), ["L005", "L006", "L057"]);
  assert.equal(entries.find((e) => e.log_id === "L006").date, "2026-12-17");
});

test("07/12/2026 is read day-first (7 December, not 12 July)", async () => {
  const entries = await progress("P004", { student_id: "ST006", from: "2026-12-01" });
  assert.equal(entries.find((e) => e.log_id === "L023")?.date, "2026-12-07");
  const july = await progress("P004", { student_id: "ST006", from: "2026-07-01", to: "2026-07-31" });
  assert.deepEqual(july, []);
});

test("a log stored with a lower-case student id still belongs to the student", async () => {
  const entries = await progress("P003", { student_id: "ST003" });
  assert.deepEqual(ids(entries, "log_id"), ["L010", "L009", "L011", "L012"]);
  assert.ok(entries.every((e) => e.student_id === "ST003"));
});

test("a paused student is readable and has no upcoming sessions", async () => {
  const students = assertOk(await api.call("list_students", "P013", "parent")).students;
  assert.equal(students[0].status, "paused");
  assert.deepEqual(await sessions("P013", "parent", "ST013", "upcoming"), []);
});

test("a new student without a roadmap gets not_found, not an invented roadmap", async () => {
  assertError(await api.call("get_roadmap", "P015", "parent", { student_id: "ST015" }), "not_found");
});

test("...an empty progress list, and their one session", async () => {
  assert.deepEqual(await progress("P015", { student_id: "ST015" }), []);
  assert.deepEqual(ids(await sessions("P015", "parent", "ST015", "upcoming"), "session_id"), ["S068"]);
});

test("the current reschedule policy wins over the outdated one", async () => {
  const found = await faqIds("how do I reschedule a session");
  assert.equal(found[0], "F017");
  assert.ok(!found.includes("F002"));
});

test("the current refund policy wins over the outdated one", async () => {
  const found = await faqIds("refund policy");
  assert.equal(found[0], "F018");
  assert.ok(!found.includes("F003"));
});

test("roadmap and a newer log disagree: both facts are returned unchanged", async () => {
  const roadmap = assertOk(await api.call("get_roadmap", "P002", "parent", { student_id: "ST002" }));
  const milestone = roadmap.goals.flatMap((g) => g.milestones).find((m) => m.milestone_id === "ST002-G1-M2");
  assert.equal(milestone.status, "done");
  assert.equal(roadmap.updated_at, "2026-12-01");
  const entries = await progress("P002", { student_id: "ST002", from: roadmap.updated_at });
  assert.ok(entries.some((e) => e.log_id === "L057" && /still pending/.test(e.text)));
});

test("ids are matched case-insensitively and returned in canonical form", async () => {
  const data = assertOk(await api.call("get_roadmap", "p001", "PARENT", { student_id: " st001 " }));
  assert.equal(data.student_id, "ST001");
  const s = await sessions("st001", "teen", "st001", "upcoming");
  assert.equal(s[0].session_id, "S001");
});

test("every start in every list is local time with an offset", async () => {
  for (const [parent, student] of [["P008", "ST007"], ["P010", "ST010"], ["P012", "ST012"]]) {
    const list = await sessions(parent, "parent", student);
    for (const s of list) assert.match(s.start, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+05:30$/);
    assertNoPrivate(list);
  }
});

test("superseded FAQs never appear, whatever the wording", async () => {
  for (const query of ["24 hours notice", "full refund within 30 days", "reschedule 2 sessions a month"]) {
    const found = await faqIds(query);
    assert.ok(!found.includes("F002") && !found.includes("F003"), query);
  }
});
