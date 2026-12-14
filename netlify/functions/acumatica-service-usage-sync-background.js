// Netlify BACKGROUND function -- the Acumatica service-usage sync.
//
// The "-background" suffix in the file name is what makes this a
// background function: Netlify answers the caller 202 at once and lets
// the run continue for up to 15 minutes. Do not rename the file.
//
// Why it exists (Dec 14 2026): the service-usage pull no longer fits the
// 30 s Netlify gives a scheduled function. From Dec 4 the scheduled run
// was killed before it finished, and on Dec 13 it was killed mid-rebuild
// and left `usage` without any sync-owned rows. See the header of
// acumatica-service-usage-sync.js. That file still owns the 06:00 UTC
// schedule; on the tick it POSTs here and returns. This file adds no
// sync logic of its own -- it calls the same runServiceUsageSync with a
// longer deadline.
//
// Not scheduled (no netlify.toml stanza on purpose).
//
// USAGE
//   POST /.netlify/functions/acumatica-service-usage-sync-background
//   with header  x-fs-edit-token: <FS_EDIT_TOKEN>
//        real run (what the scheduled tick sends). ONLY a POST carrying
//        the edit token can write -- the same shared secret, same
//        header, as frame-schedule-write. A POST without it does
//        nothing at all. A GET is always a dry run.
//        Netlify answers every caller 202 before this code runs, so a
//        refused caller is told nothing; the refusal is in the log.
//   .../acumatica-service-usage-sync-background?dry=1&runId=<label>
//        DRY RUN (open, no token: it changes no planner data).
//        Reads everything, does all the math, writes nothing to
//        usage, parts or the heartbeat. A background function cannot
//        return a body, so the report is left as ONE row in `audit`:
//          id   = audit_service_usage_dry_<label>
//          type = service-usage-sync-dry
//        Read it back with:  audit?id=eq.audit_service_usage_dry_<label>
//   &pns=16172,19284     parts to list current vs new daily for.
//   &force=1             skip the "new set under 80% of the stored set"
//                        guard (only when a real drop is expected).
//
// Heartbeat: runServiceUsageSync beats "acumatica-service-usage-sync" on
// a complete run and writes its failure note on every other exit.
//
// Env: same as acumatica-sync.js.

const { fail: _fail, remainingMs: _remainingMs } = require("./_heartbeat.js");
const { _runServiceUsageSync, _clientFromEnv, _envFromProcess } = require("./acumatica-service-usage-sync.js");

const HB = "acumatica-service-usage-sync";
// The platform allows 15 minutes; stop well inside it so the run always
// ends by its own hand, with its note written.
const RUN_BUDGET_MS = 780000;
const DEADLINE_MARGIN_MS = 20000;

exports.handler = async (event, context) => {
  const t0 = Date.now();
  const log = (msg, data) => console.log(`[acumatica-service-usage-sync-background] ${msg}`, data || "");
  // Always answer 200. Netlify retries a background function that
  // returns an error, and a retried run would overlap this one.
  // Failures are reported through the heartbeat note instead.
  const done = (extra) => ({ statusCode: 200, body: JSON.stringify(Object.assign({ durationMs: Date.now() - t0 }, extra || {})) });

  const q = (event && event.queryStringParameters) || {};
  let body = {};
  try { if (event && event.body) body = JSON.parse(event.body) || {}; } catch (_) { body = {}; }
  const flag = (v) => v === "1" || v === "true" || v === 1 || v === true;
  // Only a POST can be a real run. Any other method (a browser, a link
  // preview, a crawler opening the URL) is a dry run whatever it asks for.
  const isPost = String((event && event.httpMethod) || "").toUpperCase() === "POST";
  const dry = !isPost || flag(q.dry) || flag(body.dry);
  const force = flag(q.force) || flag(body.force);
  const samplePns = String(q.pns || body.pns || "").split(",").map(s => s.trim()).filter(Boolean);
  const runId = q.runId || body.runId || "";

  // WRITE GATE. A real run needs the shared edit token. No token env on
  // the server means no real run from anyone (fail closed). Refused
  // callers get no heartbeat note: a stranger must not be able to
  // overwrite the Settings card by POSTing here.
  if (!dry) {
    const headers = (event && event.headers) || {};
    const tokenIn = headers["x-fs-edit-token"] || headers["X-Fs-Edit-Token"] || "";
    const expected = process.env.FS_EDIT_TOKEN || "";
    if (!expected || String(tokenIn) !== String(expected)) {
      log(expected ? "REFUSED real run: invalid or missing x-fs-edit-token" : "REFUSED real run: env FS_EDIT_TOKEN is not set");
      return done({ ok: false, refused: true, error: "real run requires a valid x-fs-edit-token" });
    }
  }

  let supa = null;
  try {
    supa = _clientFromEnv();
    const platformLeft = _remainingMs(context, t0, 900000) - DEADLINE_MARGIN_MS;
    const deadlineAt = t0 + Math.max(20000, Math.min(RUN_BUDGET_MS, platformLeft));
    log(`start (${dry ? "DRY RUN" : "real run"}), ${Math.round((deadlineAt - t0) / 1000)}s budget`);
    const res = await _runServiceUsageSync({
      supa, env: _envFromProcess(), dry, force, deadlineAt, samplePns, runId, mode: "background", log,
    });
    log(`finished in ${Date.now() - t0}ms: ${res && res.ok ? "ok" : "STOPPED — " + (res && res.error)}`);
    return done({ ok: !!(res && res.ok), dry, error: res && res.error, auditId: res && res.auditId });
  } catch (err) {
    const why = (err && err.message) || String(err);
    log("threw", why);
    if (!dry) await _fail(supa, HB, `background run threw: ${why}`, log);
    return done({ ok: false, error: why });
  }
};
