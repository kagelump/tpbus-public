// Uncaught page errors a browser flow expects (e2e/error-guard-hook.mjs fails a flow on any other). Each entry names the flow, a pattern
// for the error's text ("Name: message"), and why the error is expected. Keep the list short and the patterns narrow: an entry here is
// an error the app ships with.
/** @type {{ flow: string, pattern: RegExp, why: string }[]} */
export const ALLOWED_PAGE_ERRORS = [];

/** Whether the flow (its file name without .mjs) expects this uncaught page error. */
export function allowedPageError(flow, text, allowed = ALLOWED_PAGE_ERRORS) {
  return allowed.some(a => a.flow === flow && a.pattern.test(text));
}
