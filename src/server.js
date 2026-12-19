// HTTP layer only (node:http, no framework).
//
// Routes:
//   POST /tools/<tool_name>  -> tools.callTool; always the {ok, ...} envelope, HTTP 200
//   GET  /tools              -> registry.TOOLS as a JSON array
//   POST /reset              -> store.reset(); {"ok": true, "data": {"reset": true}}
//   anything else            -> error envelope (404 not_found, 405 invalid_request)
//
// Read the raw body, JSON.parse in try/catch (invalid JSON -> invalid_request). One outer try/catch:
// ToolError -> its envelope; any other error -> HTTP 500 with a generic invalid_request envelope.
// Start: `npm start` or `node src/server.js`. Env: PORT (default 8000), DATA_DIR, ACTIONS_LOG.
import http from "node:http";
import { pathToFileURL } from "node:url";
import { ToolError, ok, fail, NOT_FOUND, INVALID_REQUEST } from "./errors.js";
import { Store } from "./store.js";
import { TOOLS } from "./registry.js";
import { callTool } from "./tools.js";

const MAX_BODY_BYTES = 1024 * 1024;
const TOOL_PATH = /^\/tools\/([^/]+)$/;

class BodyTooLarge extends Error {}

/** Read the whole request body as a string (cap at 1 MB). @param {import("node:http").IncomingMessage} req @returns {Promise<string>} */
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new BodyTooLarge());
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function parseJson(rawBody) {
  try {
    return JSON.parse(rawBody);
  } catch {
    throw new ToolError(INVALID_REQUEST, 'The body is not valid JSON. Send {"caller_id": ..., "role": ..., "args": {...}}.');
  }
}

function safeDecode(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return "";
  }
}

function route(store, method, path, rawBody) {
  const toolMatch = TOOL_PATH.exec(path);
  if (method === "GET" && path === "/tools") return { status: 200, body: TOOLS };
  if (method === "POST" && path === "/reset") {
    store.reset();
    return { status: 200, body: ok({ reset: true }) };
  }
  if (method === "POST" && toolMatch) {
    return { status: 200, body: ok(callTool(store, safeDecode(toolMatch[1]), parseJson(rawBody))) };
  }
  if (path === "/tools" || path === "/reset" || toolMatch) {
    return { status: 405, body: fail(INVALID_REQUEST, `Method ${method} is not allowed on ${path}.`) };
  }
  return { status: 404, body: fail(NOT_FOUND, "Unknown route. Use POST /tools/<name>, GET /tools or POST /reset.") };
}

/** Route one request and return {status, body}; never throws. */
async function handleRequest(store, method, path, rawBody) {
  try {
    return route(store, method, path, rawBody);
  } catch (err) {
    if (err instanceof ToolError) return { status: 200, body: fail(err.code, err.message) };
    return { status: 500, body: fail(INVALID_REQUEST, "Internal error; nothing was changed.") };
  }
}

function send(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(text) });
  res.end(text);
}

/** Build the http.Server (not listening). Tests call this and listen on port 0. @param {{dataDir?: string, logPath?: string}} [options] @returns {import("node:http").Server} */
export function createServer(options = {}) {
  const store = new Store(options);
  return http.createServer(async (req, res) => {
    try {
      const path = new URL(req.url, "http://localhost").pathname.replace(/\/+$/, "") || "/";
      const rawBody = await readBody(req);
      const { status, body } = await handleRequest(store, req.method, path, rawBody);
      send(res, status, body);
    } catch (err) {
      if (err instanceof BodyTooLarge) send(res, 413, fail(INVALID_REQUEST, "The body is larger than 1 MB."));
      else send(res, 500, fail(INVALID_REQUEST, "Internal error; nothing was changed."));
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT) || 8000;
  createServer().listen(port, () => console.log(`Alcovia tool service listening on http://localhost:${port}`));
}
