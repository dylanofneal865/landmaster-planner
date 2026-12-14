// Netlify BACKGROUND function -- the Adjustment & Hold Watch sync.
//
// The "-background" suffix in the file name is what makes this a
// background function: Netlify answers the caller 202 at once and lets
// the run continue for up to 15 minutes. Do not rename the file.
//
// The 15-minute scheduled tick in inv-watch-sync.js POSTs here with the
// shared edit token. This file adds no sync logic of its own.
//
// Not scheduled (no netlify.toml stanza on purpose).
//
// ONLY a POST carrying x-fs-edit-token (env FS_EDIT_TOKEN) runs. Any
// other call does nothing at all. To look at the feed without writing,
// use GET inv-watch-sync?probe=1 instead.

const { fail: _fail, remainingMs: _remainingMs } = require("./_heartbeat.js");
const { _runInvWatchSync, _clientFromEnv } = require("./inv-watch-sync.js");

const HB = "inv-watch-sync";
const RUN_BUDGET_MS = 780000;
const DEADLINE_MARGIN_MS = 20000;

exports.handler = async (event, context) => {
  const t0 = Date.now();
  const log = (msg, data) => console.log(`[inv-watch-sync-background] ${msg}`, data || "");
  // Always answer 200: Netlify retries a background function that
  // returns an error, and a retried run would overlap this one.
  const done = (extra) => ({ statusCode: 200, body: JSON.stringify(Object.assign({ durationMs: Date.now() - t0 }, extra || {})) });

  if (String((event && event.httpMethod) || "").toUpperCase() !== "POST") return done({ ok: false, refused: true, error: "POST required" });
  const headers = (event && event.headers) || {};
  const tokenIn = headers["x-fs-edit-token"] || headers["X-Fs-Edit-Token"] || "";
  const expected = process.env.FS_EDIT_TOKEN || "";
  if (!expected || String(tokenIn) !== String(expected)) {
    log(expected ? "REFUSED: invalid or missing x-fs-edit-token" : "REFUSED: env FS_EDIT_TOKEN is not set");
    return done({ ok: false, refused: true });
  }

  let supa = null;
  try {
    supa = _clientFromEnv();
    const platformLeft = _remainingMs(context, t0, 900000) - DEADLINE_MARGIN_MS;
    const deadlineAt = t0 + Math.max(20000, Math.min(RUN_BUDGET_MS, platformLeft));
    const res = await _runInvWatchSync({ supa, deadlineAt, log });
    log(`finished in ${Date.now() - t0}ms: ${res && res.ok ? "ok" : "STOPPED — " + (res && res.error)}`);
    return done({ ok: !!(res && res.ok), error: res && res.error });
  } catch (err) {
    const why = (err && err.message) || String(err);
    log("threw", why);
    await _fail(supa, HB, `background run threw: ${why}`, log);
    return done({ ok: false, error: why });
  }
};
