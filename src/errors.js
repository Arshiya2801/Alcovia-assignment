// Error type and response envelope.
// The only file that knows the {ok, data} / {ok, error} shape.

export const FORBIDDEN = "forbidden";
export const NOT_FOUND = "not_found";
export const INVALID_REQUEST = "invalid_request";
export const NEEDS_CLARIFICATION = "needs_clarification";

/** Thrown anywhere in src/; carries one of the four codes and a message written for a model. */
export class ToolError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.name = "ToolError";
    this.code = code;
  }
}

/** @param {object} data @returns {{ok: true, data: object}} */
export function ok(data) {
  return { ok: true, data };
}

/** @param {string} code @param {string} message @returns {{ok: false, error: {code: string, message: string}}} */
export function fail(code, message) {
  return { ok: false, error: { code, message } };
}
