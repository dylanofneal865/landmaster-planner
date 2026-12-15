// ADJUSTMENT & HOLD WATCH -- server-side writer.
//
// Every change to a flag's status goes through here so the one rule
// that matters is enforced against the database, not a browser tab:
//
//   A flag closes only with a REASON on it, and only when Acumatica
//   shows the fix (fixed_at, set by the sync) -- or the operator says
//   outright that it was explained and needs no fix.
//
// Auth mirrors cycle-count-write.js exactly:
//   x-fs-edit-token  must equal env FS_EDIT_TOKEN        (401)
//   x-app-build      integer APP_BUILD from js/01-config (400),
//                    checked against frame_schedule.__settings__
//                    .data.minWriteBuild                 (409)
//
// Body: { writes: [ { op, ... } ] }   max 100 per batch
//   { op: "emailed",  keys: [..], by, followUp? }  draft button was used
//   { op: "answer",   key, reason, by }            inventory's WHY
//   { op: "close",    key, by, noFixNeeded? }      needs reason; needs fix or noFixNeeded
//   { op: "reopen",   key, by }
//   { op: "setConfig", config: { holdLocations?, minUnits?, minUsd?, flagLookbackDays?, historyComplete?, historyStart? } }
//   { op: "recordSent", subject, body, lines, to, cc, date, kind, by }   keep an email drafted from the tab so its reply can be filed
//   { op: "askStuck", pn, by }                     inventory was asked about stuck stock on a part: mark its open flags, or open one
//   { op: "rescan" }                               look at every candidate part in the flag window again on the next run
//   { op: "runNow", by }                           turn the sync on (first time) and start a run now
//
// Writes ONLY inv_watch_flags, inv_watch_state and (recordSent) one
// inv_watch_inbox row per drafted email. Never Acumatica.

const { createClient } = require("@supabase/supabase-js");

const CONFIG_KEYS = ["holdLocations", "flagItemTypes", "minUnits", "minUsd", "flagLookbackDays", "historyComplete", "historyStart", "contacts", "digestMax", "ownUsers", "flagStart"];
const clean = (v, max) => String(v == null ? "" : v).trim().slice(0, max || 200);

async function applyOp(supa, w, ctx) {
  const now = new Date().toISOString();
  const op = w && w.op;
  const by = clean(w && w.by, 80) || "unknown";
  try {
    if (op === "emailed") {
      const keys = (Array.isArray(w.keys) ? w.keys : []).map(k => clean(k, 200)).filter(Boolean).slice(0, 200);
      if (!keys.length) return { ok: false, error: "keys required" };
      const { data, error } = await supa.from("inv_watch_flags").select("key, status, emailed_at, followup_count").in("key", keys);
      if (error) return { ok: false, error: error.message };
      let n = 0;
      for (const f of data || []) {
        if (f.status === "closed") continue;
        const patch = { updated_at: now, emailed_by: by };
        if (!f.emailed_at) patch.emailed_at = now;
        if (f.status === "open") patch.status = "emailed";
        if (w.followUp && f.emailed_at) { patch.followup_count = (Number(f.followup_count) || 0) + 1; patch.emailed_at = now; }
        const { error: uErr } = await supa.from("inv_watch_flags").update(patch).eq("key", f.key);
        if (uErr) return { ok: false, error: uErr.message };
        n++;
      }
      return { ok: true, op, updated: n };
    }
    // A part with stock stuck that has no open flag yet (moved before the
    // list started, or not short enough for the sync to open one). Asking
    // inventory about it opens its STUCK flag already marked as asked, so
    // the reason has somewhere to go and the fix is watched for.
    if (op === "askStuck") {
      const pn = clean(w.pn, 80);
      if (!pn) return { ok: false, error: "pn required" };
      const { data: openFlags, error: fErr } = await supa.from("inv_watch_flags").select("key, type, status, fixed_at, emailed_at, followup_count").eq("pn", pn).neq("status", "closed");
      if (fErr) return { ok: false, error: fErr.message };
      const mine = (openFlags || []).filter(f => (f.type === "HOLD_IN" && !f.fixed_at) || f.type === "STUCK");
      if (mine.length) return applyOp(supa, { op: "emailed", keys: mine.map(f => f.key), by, followUp: mine.every(f => f.emailed_at) }, ctx);
      const { data: row, error: sErr } = await supa.from("inv_watch_stuck").select("*").eq("pn", pn).maybeSingle();
      if (sErr) return { ok: false, error: sErr.message };
      if (!row || !(Number(row.stuck) > 0)) return { ok: false, error: "Nothing shows as stuck on that part right now. Inventory may be mid-refresh: try again in a few seconds." };
      const { data: part } = await supa.from("parts").select("pn, data").eq("pn", pn).maybeSingle();
      const stuck = Number(row.stuck) || 0;
      const inHold = (Number(row.hold_ledger) || 0) > 0 && (Number(row.hold_ledger) || 0) >= stuck * 0.5;
      const key = `STUCK::${pn}::${now.slice(0, 10)}::${now.slice(11, 16).replace(":", "")}`;
      const flag = {
        key, pn, type: "STUCK", status: "emailed", emailed_at: now, emailed_by: by, followup_count: 0,
        ref_nbr: row.last_in_ref || "", tran_date: row.last_in_date || now.slice(0, 10), created_by: row.last_in_by || "",
        qty: stuck, value: Math.round(stuck * (Number(part && part.data && part.data.cost) || 0) * 100) / 100,
        location: inHold ? "hold" : "", from_location: "", to_location: "", verdict: null, confidence: null, ask: "", split: {},
        evidence: { stuck: { physical: Number(row.physical) || 0, usable: Number(row.usable) || 0, hold_ledger: Number(row.hold_ledger) || 0 }, openedBy: by }, updated_at: now,
      };
      const { error: iErr } = await supa.from("inv_watch_flags").insert(flag);
      if (iErr) return { ok: false, error: iErr.message };
      return { ok: true, op, key, updated: 1 };
    }
    // An email Dylan drafted from the tab. Kept word for word with the flag
    // behind each numbered line, so the scheduled task can match
    // inventory's reply to it and file the reasons. Flags are marked as
    // asked by their own "emailed" writes; this row is the record only.
    if (op === "recordSent") {
      const subject = clean(w.subject, 255), body = String(w.body == null ? "" : w.body).slice(0, 60000);
      const date = /^\d{4}-\d{2}-\d{2}$/.test(String(w.date || "")) ? String(w.date) : now.slice(0, 10);
      if (!subject || !body.trim()) return { ok: false, error: "subject and body required" };
      const list = (v) => (Array.isArray(v) ? v : []).map(x => clean(x, 120)).filter(Boolean).slice(0, 10);
      const lines = (Array.isArray(w.lines) ? w.lines : []).slice(0, 200).map(l => {
        const keys = (Array.isArray(l && l.keys) ? l.keys : []).map(k => clean(k, 200)).filter(Boolean).slice(0, 200);
        const items = (Array.isArray(l && l.items) ? l.items : []).slice(0, 200).map(it => ({ key: clean(it && it.key, 200), pn: clean(it && it.pn, 80) })).filter(it => it.key);
        return { n: Number(l && l.n) || 0, section: clean(l && l.section, 20), action: clean(l && l.action, 20), keys, items, key: keys[0] || null, pn: clean(l && l.pn, 80) || null, ref_nbr: clean(l && l.ref_nbr, 40) || null };
      }).filter(l => l.n > 0 && l.keys.length);
      if (!lines.length) return { ok: false, error: "lines required" };
      const text = JSON.stringify({ date, subject, to: list(w.to), cc: list(w.cc), body, lines, kind: clean(w.kind, 20) || "tab" });
      const { data, error } = await supa.from("inv_watch_inbox").insert({ action: "manual_sent", by, text }).select("id");
      if (error) return { ok: false, error: error.message };
      return { ok: true, op, id: data && data[0] && data[0].id };
    }
    if (op === "answer" || op === "close" || op === "reopen") {
      const key = clean(w.key, 200);
      if (!key) return { ok: false, error: "key required" };
      const { data: f, error } = await supa.from("inv_watch_flags").select("*").eq("key", key).maybeSingle();
      if (error) return { ok: false, error: error.message };
      if (!f) return { ok: false, error: "flag not found" };
      let patch;
      if (op === "answer") {
        const reason = clean(w.reason, 1000);
        if (!reason) return { ok: false, error: "a reason is required" };
        if (f.status === "closed") return { ok: false, error: "flag is closed; reopen it first" };
        patch = { reason, answered_at: now, answered_by: by, status: "answered" };
        // Reason + fix already shown in Acumatica = done.
        if (f.fixed_at) Object.assign(patch, { status: "closed", closed_at: now, closed_by: by, closed_how: "fixed" });
      } else if (op === "close") {
        if (!String(f.reason || "").trim()) return { ok: false, error: "cannot close without a reason on the flag" };
        if (!f.fixed_at && !w.noFixNeeded) return { ok: false, error: "Acumatica does not show the fix yet. Close as 'explained, no fix needed' if that is the case." };
        patch = { status: "closed", closed_at: now, closed_by: by, closed_how: f.fixed_at ? "fixed" : "explained" };
      } else {
        patch = { status: String(f.reason || "").trim() ? "answered" : (f.emailed_at ? "emailed" : "open"), closed_at: null, closed_by: null, closed_how: null };
      }
      patch.updated_at = now;
      const { error: uErr } = await supa.from("inv_watch_flags").update(patch).eq("key", key);
      if (uErr) return { ok: false, error: uErr.message };
      return { ok: true, op, key, status: patch.status };
    }
    if (op === "setConfig") {
      const inCfg = (w && w.config) || {};
      const { data: row, error } = await supa.from("inv_watch_state").select("data").eq("key", "config").maybeSingle();
      if (error) return { ok: false, error: error.message };
      const next = Object.assign({}, (row && row.data) || {});
      for (const k of CONFIG_KEYS) {
        if (!(k in inCfg)) continue;
        if (k === "holdLocations") next[k] = (Array.isArray(inCfg[k]) ? inCfg[k] : String(inCfg[k]).split(",")).map(s => clean(s, 30).toUpperCase()).filter(Boolean).slice(0, 20);
        else if (k === "flagItemTypes") next[k] = (Array.isArray(inCfg[k]) ? inCfg[k] : String(inCfg[k]).split(",")).map(s => clean(s, 30).toLowerCase()).filter(Boolean).slice(0, 20);
        else if (k === "contacts") {
          const list = (v) => (Array.isArray(v) ? v : String(v || "").split(/[;,]/)).map(x => clean(x, 120)).filter(x => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x)).slice(0, 10);
          next[k] = { to: list(inCfg[k] && inCfg[k].to), cc: list(inCfg[k] && inCfg[k].cc) };
        }
        else if (k === "ownUsers") next[k] = (Array.isArray(inCfg[k]) ? inCfg[k] : String(inCfg[k]).split(",")).map(s => clean(s, 60)).filter(Boolean).slice(0, 20);
        else if (k === "historyComplete") next[k] = !!inCfg[k];
        else if (k === "flagStart") { if (/^\d{4}-\d{2}-\d{2}$/.test(String(inCfg[k]))) next[k] = String(inCfg[k]); }
        else if (k === "historyStart") { if (/^\d{4}-\d{2}-\d{2}$/.test(String(inCfg[k]))) next[k] = String(inCfg[k]); }
        else { const n = Number(inCfg[k]); if (Number.isFinite(n) && n >= 0) next[k] = n; }
      }
      const { error: uErr } = await supa.from("inv_watch_state").upsert({ key: "config", data: next, updated_at: now });
      if (uErr) return { ok: false, error: uErr.message };
      return { ok: true, op, config: next };
    }
    if (op === "rescan") {
      const { data: row, error } = await supa.from("inv_watch_state").select("data").eq("key", "config").maybeSingle();
      if (error) return { ok: false, error: error.message };
      const { error: uErr } = await supa.from("inv_watch_state").upsert({ key: "config", data: Object.assign({}, (row && row.data) || {}, { rescanRequested: true }), updated_at: now });
      if (uErr) return { ok: false, error: uErr.message };
      return { ok: true, op, queued: true };
    }
    if (op === "runNow") {
      const origin = ctx.origin;
      if (!origin) return { ok: false, error: "no site URL" };
      // Pressing Sync now is the go-live switch: the scheduled sync does
      // nothing until config.enabled is set here.
      const { data: cRow, error: cErr } = await supa.from("inv_watch_state").select("data").eq("key", "config").maybeSingle();
      if (cErr) return { ok: false, error: `${cErr.message} (has sql/inv-watch.sql been run?)` };
      if (!(cRow && cRow.data && cRow.data.enabled)) {
        const { error: eErr } = await supa.from("inv_watch_state").upsert({ key: "config", data: Object.assign({}, (cRow && cRow.data) || {}, { enabled: true, enabledAt: now, enabledBy: by }), updated_at: now });
        if (eErr) return { ok: false, error: eErr.message };
      }
      const resp = await fetch(`${origin}/.netlify/functions/inv-watch-sync-background`, { method: "POST", headers: { "Content-Type": "application/json", "x-fs-edit-token": ctx.token }, body: JSON.stringify({ source: "inv-watch-write" }) });
      return resp.status === 202 ? { ok: true, op, started: true } : { ok: false, error: `background function answered HTTP ${resp.status}` };
    }
    return { ok: false, error: `unknown op "${op}"` };
  } catch (err) {
    return { ok: false, error: (err && err.message) || String(err) };
  }
}

exports.handler = async (event) => {
  if (!event || event.httpMethod !== "POST") return { statusCode: 405, body: JSON.stringify({ error: "POST required" }) };
  const { SUPABASE_URL, SUPABASE_SERVICE_KEY, FS_EDIT_TOKEN } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) return { statusCode: 500, body: JSON.stringify({ error: "server not configured (supabase)" }) };
  if (!FS_EDIT_TOKEN) return { statusCode: 500, body: JSON.stringify({ error: "server not configured (edit token)" }) };
  const headers = event.headers || {};
  const tokenIn = headers["x-fs-edit-token"] || headers["X-Fs-Edit-Token"] || "";
  if (String(tokenIn) !== String(FS_EDIT_TOKEN)) return { statusCode: 401, body: JSON.stringify({ error: "invalid or missing x-fs-edit-token" }) };
  const clientBuild = Number(headers["x-app-build"] || headers["X-App-Build"] || "");
  if (!Number.isFinite(clientBuild) || clientBuild <= 0) return { statusCode: 400, body: JSON.stringify({ error: "invalid or missing x-app-build" }) };

  let body;
  try { body = JSON.parse(event.body || "{}"); } catch (e) { return { statusCode: 400, body: JSON.stringify({ error: "invalid JSON body" }) }; }
  const writes = Array.isArray(body && body.writes) ? body.writes : null;
  if (!writes) return { statusCode: 400, body: JSON.stringify({ error: "body must be { writes: [...] }" }) };
  if (writes.length > 100) return { statusCode: 400, body: JSON.stringify({ error: "batch too large (max 100)" }) };

  const supa = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, { auth: { autoRefreshToken: false, persistSession: false } });
  // Same stale-build gate every other writer uses.
  const { data: settingsRow, error: settingsErr } = await supa.from("frame_schedule").select("data").eq("fg_sku", "__settings__").maybeSingle();
  if (settingsErr) return { statusCode: 500, body: JSON.stringify({ error: "settings read failed", detail: settingsErr.message }) };
  const minWriteBuild = Number(settingsRow && settingsRow.data && settingsRow.data.minWriteBuild) || 0;
  if (minWriteBuild > 0 && clientBuild < minWriteBuild) return { statusCode: 409, body: JSON.stringify({ error: "app build is stale", minWriteBuild, clientBuild }) };

  // Start the run on the SAME deploy that received this request (a deploy
  // preview must not reach across to production). env URL is the fallback.
  let origin = null;
  try { if (event.rawUrl) origin = new URL(event.rawUrl).origin; } catch (_) {}
  if (!origin) origin = process.env.URL || null;
  const results = [];
  for (const w of writes) results.push(await applyOp(supa, w, { origin, token: FS_EDIT_TOKEN }));
  return { statusCode: 200, body: JSON.stringify({ ok: results.every(r => r.ok), results }) };
};
exports._applyOp = applyOp;
