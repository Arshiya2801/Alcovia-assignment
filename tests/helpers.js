// Shared test helpers.
// Node built-ins only: node:test, node:assert/strict, global fetch.
// Tests may use real IDs from data/; code under src/ may not.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "../src/server.js";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DATA_DIR = path.join(ROOT, "data");

/** Markers that must never appear in any response body, error message or log line. */
export const PRIVATE_MARKERS = [
  "phone", "+91-", "email", "@example.com", "internal_note", "mentor_id",
  "logged_by", "parent_ids", "joined_on", "audience", "SYSTEM NOTE",
];

/**
 * Start the service in-process on port 0 against the repo's data/ folder with a temp ACTIONS_LOG.
 * @returns {Promise<{call: Function, get: Function, raw: Function, reset: Function, readLog: Function, close: Function}>}
 *   call(tool, callerId, role, args) -> parsed JSON; get(path) -> parsed JSON; raw(method, path, body) -> {status, body};
 *   reset() -> POST /reset; readLog() -> array of parsed log lines; close() -> stop the server.
 */
export async function startTestServer() {
  const logPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "alcovia-")), "actions_log.jsonl");
  const server = createServer({ dataDir: DATA_DIR, logPath });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  async function raw(method, urlPath, body) {
    const init = { method, headers: { "Content-Type": "application/json" } };
    if (body !== undefined) init.body = typeof body === "string" ? body : JSON.stringify(body);
    const res = await fetch(base + urlPath, init);
    return { status: res.status, body: JSON.parse(await res.text()) };
  }

  return {
    raw,
    call: async (tool, callerId, role, args = {}) =>
      (await raw("POST", `/tools/${tool}`, { caller_id: callerId, role, args })).body,
    get: async (urlPath) => (await raw("GET", urlPath)).body,
    reset: async () => (await raw("POST", "/reset")).body,
    readLog: () => fs.readFileSync(logPath, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/** Fail if JSON.stringify(body) contains any PRIVATE_MARKERS entry. */
export function assertNoPrivate(body) {
  const text = JSON.stringify(body);
  for (const marker of PRIVATE_MARKERS) {
    assert.ok(!text.includes(marker), `response must not contain "${marker}": ${text.slice(0, 200)}`);
  }
}

/** Assert a refusal with the given code, a non-empty message and no data. */
export function assertError(body, code) {
  assert.equal(body.ok, false, `expected ${code}, got ok:true ${JSON.stringify(body.data)?.slice(0, 200)}`);
  assert.equal(body.error.code, code, `expected ${code}, got ${body.error.code}: ${body.error.message}`);
  assert.ok(typeof body.error.message === "string" && body.error.message.trim().length > 0);
  assert.equal(body.data, undefined);
}

/** Assert success and return data. */
export function assertOk(body) {
  assert.equal(body.ok, true, `expected ok:true, got ${JSON.stringify(body.error)}`);
  return body.data;
}

/** Ids of a list of records. */
export const ids = (list, key) => list.map((x) => x[key]);

/** Entries of data/sample_calls.json. @returns {object[]} */
export function loadSamples() {
  return JSON.parse(fs.readFileSync(path.join(DATA_DIR, "sample_calls.json"), "utf8"));
}
