/* =====================================================
   29-page-inv-watch.js -- ADJUSTMENTS & HOLDS.

   Sidebar: STOCK > Adjustments & Holds (takes the Inventory
   Reconciliation nav slot; js/26 is still loaded and untouched because
   the Backup Buy Queue, the part drawer and "Flag for count" all call
   into it. Its page is one click away: "Count ledger" in this header).

   WHAT THIS PAGE IS
   Every inventory adjustment and every move into a hold location,
   already investigated by the sync (netlify/functions/inv-watch-sync.js
   + lib/inv-watch-engine.js): what was received, what was used, what
   adjustments added, the last count, a verdict, and the ask. One button
   drafts the email to inventory. A flag stays open until a reason is on
   it AND Acumatica shows the fix.

   ISOLATION CONTRACT
     * READS inv_watch_flags, inv_transactions, inv_watch_state,
       sync_heartbeats (own row) and DB.parts (on-hand / daily / cost).
     * WRITES only through /.netlify/functions/inv-watch-write, plus the
       send-to addresses in DB.settings.invWatch.
     * Never calls partsWithStatus / queueParts. Never writes on-hand.
     * Deleting this file (and its nav button) leaves every other tab
       byte-identical.
   ===================================================== */

const IW_STATE = {
  flags: null, loading: false, error: null, setupMissing: false,
  filter: "open",            // open | emailed | answered | followup | closed | all
  verdict: "",
  search: "",
  heartbeat: null, sync: null, config: null,
  summary: null, summaryOpen: false, summaryLoading: false,
  _supaWait: 0, _waiting: false,
};
const IW_WRITE_URL = "/.netlify/functions/inv-watch-write";
const IW_PROBE_URL = "/.netlify/functions/inv-watch-probe";

function _iwTodayIso() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }
function _iwBy() { return (typeof _ccName === "function" && _ccName()) || "planner"; }
function _iwCfg() { return Object.assign({}, IW_STATE.config || {}); }
function _iwContacts() {
  const local = (typeof DB !== "undefined" && DB && DB.settings && DB.settings.invWatch) || {};
  const shared = (IW_STATE.config && IW_STATE.config.contacts) || {};
  const s = ((local.to && local.to.length) || (local.cc && local.cc.length)) ? local : shared;
  const list = (v) => (Array.isArray(v) ? v : String(v || "").split(/[;,]/)).map(x => String(x || "").trim()).filter(Boolean);
  return { to: list(s.to), cc: list(s.cc) };
}
function _iwSetContacts(field, value) {
  if (!DB.settings || typeof DB.settings !== "object") DB.settings = {};
  const cur = Object.assign({}, DB.settings.invWatch || {});
  cur[field] = String(value || "").split(/[;,]/).map(s => s.trim()).filter(Boolean);
  DB.settings.invWatch = cur;
  if (typeof saveDB === "function") { try { saveDB(); } catch (_) {} }
  if (typeof _pushSettings === "function") { try { _pushSettings(); } catch (_) {} }
  // The daily email reads its addresses from the watch's own config.
  _iwPost([{ op: "setConfig", config: { contacts: { to: cur.to || [], cc: cur.cc || [] } } }])
    .then(() => { IW_STATE.config = Object.assign({}, IW_STATE.config, { contacts: { to: cur.to || [], cc: cur.cc || [] } }); showToast("Inventory contacts saved", "ok"); })
    .catch(err => showToast(`Saved here, but the daily email did not get it: ${err.message}`, "warn"));
}

/* ---------------- data ---------------- */

async function _iwLoad() {
  if (IW_STATE.loading) return;
  if (typeof _supa === "undefined" || !_supa) { IW_STATE.flags = IW_STATE.flags || []; return; }
  IW_STATE.loading = true; IW_STATE.error = null;
  try {
    const since = new Date(Date.now() - 30 * 86400000).toISOString();
    const [open, closed, hb, st] = await Promise.all([
      _supa.from("inv_watch_flags").select("*").neq("status", "closed").order("tran_date", { ascending: false }).limit(2000),
      _supa.from("inv_watch_flags").select("*").eq("status", "closed").neq("closed_how", "withdrawn").gte("closed_at", since).order("closed_at", { ascending: false }).limit(500),
      _supa.from("sync_heartbeats").select("name, last_ok, note").eq("name", "inv-watch-sync").maybeSingle(),
      _supa.from("inv_watch_state").select("key, data"),
    ]);
    const err = open.error || closed.error || st.error;
    if (err) {
      const msg = String(err.message || err);
      IW_STATE.setupMissing = /inv_watch_|schema cache|does not exist/i.test(msg);
      throw new Error(msg);
    }
    IW_STATE.setupMissing = false;
    IW_STATE.flags = (open.data || []).concat(closed.data || []);
    IW_STATE.heartbeat = hb.data || null;
    for (const r of st.data || []) { if (r.key === "sync") IW_STATE.sync = r.data; if (r.key === "config") IW_STATE.config = r.data; }
  } catch (e) {
    IW_STATE.error = (e && e.message) || String(e);
    IW_STATE.flags = IW_STATE.flags || [];
  }
  IW_STATE.loading = false;
}
function _iwRouteEnter(fromTimer) {
  if (typeof _supa === "undefined" || !_supa) {
    // One wait chain at a time: a re-render while waiting must not start another.
    if (IW_STATE._waiting && !fromTimer) return;
    if (++IW_STATE._supaWait > 40) {
      IW_STATE._waiting = false;
      IW_STATE.flags = IW_STATE.flags || [];
      IW_STATE.error = IW_STATE.error || "Not connected to the database.";
      setTimeout(() => { if (CURRENT_ROUTE === "inv-watch") refresh(); }, 0);
      return;
    }
    IW_STATE._waiting = true;
    setTimeout(() => { if (CURRENT_ROUTE === "inv-watch") _iwRouteEnter(true); else IW_STATE._waiting = false; }, 250);
    return;
  }
  IW_STATE._waiting = false;
  _iwLoad().then(() => { if (CURRENT_ROUTE === "inv-watch") refresh(); });
}
function _iwReload() { IW_STATE.flags = null; IW_STATE.summary = null; IW_STATE._supaWait = 0; _iwRouteEnter(); refresh(); }

async function _iwPost(writes) {
  const resp = await fetch(IW_WRITE_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-fs-edit-token": (typeof FS_EDIT_TOKEN_CLIENT !== "undefined") ? FS_EDIT_TOKEN_CLIENT : "",
      "x-app-build": String((typeof APP_BUILD !== "undefined") ? APP_BUILD : 0),
    },
    body: JSON.stringify({ writes }),
  });
  let body = null;
  try { body = await resp.json(); } catch (_) {}
  if (!resp.ok) throw new Error((body && body.error) || `HTTP ${resp.status}`);
  const bad = body && Array.isArray(body.results) ? body.results.find(r => !r.ok) : null;
  if (bad) throw new Error(bad.error || "write refused");
  return body;
}

/* ---------------- derived rows (pure over IW_STATE + DB.parts) ---------------- */

function _iwPartInfo(pn) {
  const p = (typeof DB !== "undefined" && DB && Array.isArray(DB.parts)) ? DB.parts.find(x => x && x.pn === pn) : null;
  if (!p) return { desc: "", days: null, onHand: null, daily: null };
  const onHand = Number(p.onHand), daily = Number(p.daily);
  const days = (Number.isFinite(onHand) && Number.isFinite(daily) && daily > 0) ? onHand / daily : null;
  return { desc: p.desc || "", days, onHand: Number.isFinite(onHand) ? onHand : null, daily: Number.isFinite(daily) ? daily : null };
}
function _iwRows() {
  const today = _iwTodayIso(), cfg = _iwCfg();
  return (IW_STATE.flags || []).map(f => {
    const pi = _iwPartInfo(f.pn);
    return Object.assign({}, f, {
      desc: pi.desc, days: pi.days, onHandAvail: pi.onHand,
      daysOpen: InvWatch.daysOpen(f, today),
      followUpDue: InvWatch.needsFollowUp(f, today, cfg),
      holdDays: f.type === "HOLD_IN" && !f.fixed_at ? InvWatch.daysOpen(f, today) : null,
    });
  });
}
function _iwVisible(rows) {
  let out = rows;
  const f = IW_STATE.filter;
  if (f === "followup") out = out.filter(r => r.followUpDue);
  else if (f !== "all") out = out.filter(r => r.status === f);
  if (IW_STATE.verdict) out = out.filter(r => r.verdict === IW_STATE.verdict);
  const q = String(IW_STATE.search || "").toLowerCase().trim();
  if (q) out = out.filter(r => `${r.pn} ${r.desc} ${r.ref_nbr} ${r.created_by} ${r.location} ${r.to_location}`.toLowerCase().includes(q));
  // Days until the line is out first (unknown last), then dollars.
  return out.slice().sort((a, b) => {
    const da = a.days == null ? 1e9 : a.days, db = b.days == null ? 1e9 : b.days;
    if (da !== db) return da - db;
    return (Number(b.value) || 0) - (Number(a.value) || 0);
  });
}

/* ---------------- actions ---------------- */

function _iwFlag(key) { return (IW_STATE.flags || []).find(f => f.key === key) || null; }
async function _iwAfterWrite(msg) { await _iwLoad(); if (msg) showToast(msg, "ok"); if (CURRENT_ROUTE === "inv-watch") refresh(); }

async function _iwDraft(key, followUp) {
  const f = _iwFlag(key);
  if (!f) { showToast("Flag not found — reload the page", "warn"); return; }
  const e = InvWatch.emailFor(f, { followUp: !!followUp });
  const c = _iwContacts();
  if (!c.to.length) showToast("No inventory address saved. Add it under Send to on this page.", "warn", "Draft email");
  _openMailDraft(e.subject, e.body, c);
  try { await _iwPost([{ op: "emailed", keys: [key], by: _iwBy(), followUp: !!followUp }]); await _iwAfterWrite(); }
  catch (err) { showToast(`Drafted, but could not mark it emailed: ${err.message}`, "warn"); }
}
async function _iwDraftList() {
  const rows = _iwVisible(_iwRows()).filter(r => r.status === "open" && r.verdict !== InvWatch.VERDICTS.USED_NOT_RECORDED).slice(0, 10);
  if (!rows.length) { showToast("Nothing open to send", "warn"); return; }
  const e = InvWatch.emailForList(rows, {});
  const c = _iwContacts();
  if (!c.to.length) showToast("No inventory address saved. Add it under Send to on this page.", "warn", "Draft email");
  _openMailDraft(e.subject, e.body, c);
  try { await _iwPost([{ op: "emailed", keys: rows.map(r => r.key), by: _iwBy() }]); await _iwAfterWrite(`Drafted ${rows.length} in one email`); }
  catch (err) { showToast(`Drafted, but could not mark them emailed: ${err.message}`, "warn"); }
}
async function _iwAnswer(key) {
  const el = document.getElementById("iw-reason");
  const reason = el ? String(el.value || "").trim() : "";
  if (!reason) { showToast("Type the reason inventory gave first", "warn"); return; }
  try { const r = await _iwPost([{ op: "answer", key, reason, by: _iwBy() }]); closeDrawer(); await _iwAfterWrite(r.results[0].status === "closed" ? "Reason saved — closed (Acumatica already shows the fix)" : "Reason saved — stays open until Acumatica shows the fix"); }
  catch (err) { showToast(err.message, "warn", "Not saved"); }
}
async function _iwClose(key, noFixNeeded) {
  try { await _iwPost([{ op: "close", key, by: _iwBy(), noFixNeeded: !!noFixNeeded }]); closeDrawer(); await _iwAfterWrite("Closed"); }
  catch (err) { showToast(err.message, "warn", "Not closed"); }
}
async function _iwReopen(key) {
  try { await _iwPost([{ op: "reopen", key, by: _iwBy() }]); closeDrawer(); await _iwAfterWrite("Reopened"); }
  catch (err) { showToast(err.message, "warn"); }
}
async function _iwRunNow() {
  try { await _iwPost([{ op: "runNow", by: _iwBy() }]); showToast("Sync started. A first load takes two or three runs; reload in a few minutes.", "ok", "Adjustments & Holds", 8000); }
  catch (err) { showToast(err.message, "warn", "Sync not started"); }
}
async function _iwProbe() {
  try {
    const resp = await fetch(IW_PROBE_URL, { headers: { "x-fs-edit-token": (typeof FS_EDIT_TOKEN_CLIENT !== "undefined") ? FS_EDIT_TOKEN_CLIENT : "" } });
    const body = await resp.json();
    openModal(`<div class="modal-head"><h3>Acumatica feed check</h3></div>
      <div class="modal-body"><div class="dim tiny" style="margin-bottom:6px">${body.ok ? "The feed answered. Check that every field mapped and that transfers show a To Location or an in-line." : "The feed did not answer cleanly."} Nothing was written.</div>
      <pre style="max-height:60vh;overflow:auto;font-size:11px;white-space:pre-wrap">${esc(JSON.stringify(body, null, 2))}</pre></div>
      <div class="modal-foot"><button class="btn" data-close>Close</button></div>`);
  } catch (err) { showToast("The feed check got no answer in time. The inquiry may be slow to respond; the sync itself waits up to 100 seconds a request, so Sync now can still work.", "warn", "Feed check", 12000); }
}
function _iwSetFilter(v) { IW_STATE.filter = v; refresh(); }
function _iwSetVerdict(v) { IW_STATE.verdict = v || ""; refresh(); }
function _iwSetSearch(v) { IW_STATE.search = String(v || ""); refresh(); }

/* ---------------- weekly summary ---------------- */

async function _iwLoadSummary() {
  if (IW_STATE.summaryLoading || typeof _supa === "undefined" || !_supa) return;
  IW_STATE.summaryLoading = true;
  try {
    const hold = (_iwCfg().holdLocations || InvWatch.DEFAULTS.holdLocations).map(s => String(s).toUpperCase());
    const since = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
    const or = [`kind.eq.adjustment`, `location.in.(${hold.join(",")})`, `to_location.in.(${hold.join(",")})`].join(",");
    const { data, error } = await _supa.from("inv_transactions").select("ref_nbr, pn, kind, qty, direction, ext_cost, unit_cost, location, to_location, reason_code, doc_desc, created_by, tran_date, released").gte("tran_date", since).or(or).limit(5000);
    if (error) throw error;
    const by = new Map();
    const row = (u) => { if (!by.has(u)) by.set(u, { user: u, adjIn: 0, adjInUsd: 0, adjOut: 0, adjOutUsd: 0, hold: 0, holdUsd: 0, noReason: 0, lines: 0 }); return by.get(u); };
    const hs = new Set(hold);
    for (const l of data || []) {
      if (l.released === false || !(Number(l.qty) > 0)) continue;
      const usd = Math.abs(Number(l.ext_cost)) || Math.abs(Number(l.qty)) * (Number(l.unit_cost) || 0);
      const r = row(l.created_by || "(no user)");
      if (l.kind === "adjustment") {
        r.lines++;
        if (Number(l.direction) > 0) { r.adjIn++; r.adjInUsd += usd; } else { r.adjOut++; r.adjOutUsd += usd; }
        if (!String(l.doc_desc || "").trim()) r.noReason++;
      } else if ((Number(l.direction) > 0 && hs.has(String(l.location || "").toUpperCase())) || (Number(l.direction) < 0 && hs.has(String(l.to_location || "").toUpperCase()) && !hs.has(String(l.location || "").toUpperCase()))) {
        r.hold++; r.holdUsd += usd;
      }
    }
    IW_STATE.summary = { since, users: [...by.values()].filter(r => r.lines || r.hold).sort((a, b) => (b.adjInUsd + b.adjOutUsd + b.holdUsd) - (a.adjInUsd + a.adjOutUsd + a.holdUsd)) };
  } catch (e) { IW_STATE.summary = { error: (e && e.message) || String(e), users: [] }; }
  IW_STATE.summaryLoading = false;
  if (CURRENT_ROUTE === "inv-watch") refresh();
}
function _iwToggleSummary() { IW_STATE.summaryOpen = !IW_STATE.summaryOpen; if (IW_STATE.summaryOpen && !IW_STATE.summary) _iwLoadSummary(); refresh(); }
function _iwSummaryNumbers(rows) {
  const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString();
  const opened = rows.filter(r => String(r.first_seen_at || "") >= weekAgo).length;
  const closedRows = rows.filter(r => r.status === "closed" && String(r.closed_at || "") >= weekAgo);
  const stillOpen = rows.filter(r => r.status !== "closed");
  const avg = stillOpen.length ? Math.round(stillOpen.reduce((s, r) => s + r.daysOpen, 0) / stillOpen.length) : 0;
  const holdUsd = stillOpen.filter(r => r.type === "HOLD_IN" && !r.fixed_at).reduce((s, r) => s + (Number(r.value) || 0), 0);
  const repeat = new Map();
  for (const r of stillOpen) repeat.set(r.pn, (repeat.get(r.pn) || 0) + 1);
  return { opened, closed: closedRows.length, stillOpen: stillOpen.length, avg, holdUsd, repeats: [...repeat.entries()].filter(e => e[1] > 1).sort((a, b) => b[1] - a[1]).slice(0, 5) };
}
function _iwDraftSummary() {
  const rows = _iwRows(), n = _iwSummaryNumbers(rows), s = IW_STATE.summary || { users: [] };
  const lines = [InvWatch.greeting(new Date()), "", `Inventory adjustments and hold moves, last 7 days.`, "",
    `Flagged: ${n.opened}. Closed: ${n.closed}. Still open: ${n.stillOpen}, ${n.avg} days old on average. In hold with no fix yet: ${fmtMoney(n.holdUsd)}.`, ""];
  for (const u of s.users) lines.push(`- ${u.user}: ${u.adjIn} adjusted in (${fmtMoney(u.adjInUsd)}), ${u.adjOut} adjusted out (${fmtMoney(u.adjOutUsd)}), ${u.hold} moved to hold (${fmtMoney(u.holdUsd)})${u.lines ? `, ${u.noReason} of ${u.lines} adjustments with no description` : ""}`);
  if (n.repeats.length) lines.push("", `Parts flagged more than once: ${n.repeats.map(e => `${e[0]} (${e[1]})`).join(", ")}.`);
  lines.push("", "Thank you,");
  _openMailDraft(`Inventory adjustments and hold moves - week ending ${new Date().getMonth() + 1}/${new Date().getDate()}`, lines.join("\n"), { to: [], cc: [] });
}

/* ---------------- drawer ---------------- */

function _iwVerdictPill(v) {
  const V = InvWatch.VERDICTS;
  const cls = v === V.NEVER_THERE ? "crit" : (v === V.SHOULD_BE_HERE || v === V.RECEIVING_ERROR || v === V.USED_NOT_RECORDED) ? "warn" : "";
  return `<span class="pill ${cls}" style="font-size:9px">${esc(v || "—")}</span>`;
}
function _iwWhat(f) {
  if (f.type === "HOLD_IN") return `${fmtNum(f.qty)} moved ${f.from_location ? esc(f.from_location) + " → " : "to "}${esc(f.to_location || f.location || "hold")}`;
  return `${fmtNum(f.qty)} adjusted ${f.type === "ADJ_IN" ? "in" : "out"}${f.location ? " at " + esc(f.location) : ""}`;
}
function _iwOpen(key) {
  const f = _iwRows().find(r => r.key === key);
  if (!f) return;
  const e = f.evidence || {}, t = e.totals || {};
  const draft = InvWatch.emailFor(f, {});
  const act = Array.isArray(f.activity) ? f.activity : [];
  const closed = f.status === "closed";
  openDrawer(`
    <div class="drawer-head">
      <div class="title-block">
        <div class="pre">${esc(f.type === "HOLD_IN" ? "Moved to hold" : f.type === "ADJ_IN" ? "Adjusted in" : "Adjusted out")}</div>
        <div class="title">${esc(f.pn)}</div>
        <div class="sub">${esc(f.desc)}</div>
        <div style="margin-top:6px">${_iwVerdictPill(f.verdict)} ${f.confidence === "low" ? '<span class="pill" style="font-size:9px">low confidence</span>' : ""}</div>
      </div>
      <button class="drawer-x" data-close>×</button>
    </div>
    <div class="drawer-body">
      <div class="dr-section">What happened</div>
      <div>${_iwWhat(f)} on <span class="mono">${esc(f.ref_nbr)}</span>, ${esc(fmtDate(f.tran_date))}, by ${esc(f.created_by || "unknown")}. ${fmtMoney(f.value)}.</div>
      <div class="dim tiny">Description on the document: ${f.line_desc ? "“" + esc(f.line_desc) + "”" : "none"} · Count ref: ${esc(f.pi_ref || "none")}</div>
      <div class="dr-section">The ask</div>
      <div class="bold">${esc(f.ask || "—")}</div>
      ${(e.whereToLook || []).length ? `<div class="tiny" style="margin-top:4px">Where to look: ${e.whereToLook.map(l => `<span class="mono">${esc(l)}</span>`).join(", ")}</div>` : ""}
      <div class="dr-section">Why it says that</div>
      <ul class="tiny" style="margin:0 0 0 16px;padding:0">${(e.lines || []).map(l => `<li>${esc(l)}</li>`).join("")}</ul>
      ${(e.notes || []).map(n => `<div class="banner warn tiny" style="margin-top:6px">${esc(n)}</div>`).join("")}
      <div class="tbl-wrap" style="margin-top:8px"><table class="tbl"><tbody>
        <tr><td>Received</td><td class="right num">${fmtNum(t.received)}</td><td>Used</td><td class="right num">${fmtNum(t.used)}</td></tr>
        <tr><td>Most that can exist</td><td class="right num bold">${fmtNum(t.maxPossible)}</td><td>Net adjustments</td><td class="right num ${t.netAdj > 0 ? "text-crit" : ""}">${t.netAdj > 0 ? "+" : ""}${fmtNum(t.netAdj)}</td></tr>
        <tr><td>Ledger on-hand</td><td class="right num">${fmtNum(t.ledgerOnHand)}</td><td>In hold (ledger)</td><td class="right num">${fmtNum(t.holdBalance)}</td></tr>
        <tr><td>Planner available</td><td class="right num">${f.onHandAvail == null ? "—" : fmtNum(f.onHandAvail)}</td><td>Days of cover</td><td class="right num">${f.days == null ? "—" : fmtNum(f.days, 1)}</td></tr>
      </tbody></table></div>
      <div class="dr-section">Status</div>
      <div class="tiny">${esc(f.status.toUpperCase())}${f.emailed_at ? ` · emailed ${esc(fmtDate(f.emailed_at))}${f.followup_count ? ` (${f.followup_count} follow-up${f.followup_count === 1 ? "" : "s"})` : ""}` : ""}${f.fixed_at ? ` · <span class="text-ok">Acumatica shows the fix: ${esc(f.fixed_how || "")}</span>` : ` · <span class="text-warn">no fix in Acumatica yet</span>`}${f.closed_at ? ` · closed ${esc(fmtDate(f.closed_at))} (${esc(f.closed_how || "")})` : ""}</div>
      ${f.reason ? `<div style="margin-top:4px"><span class="dim tiny">Reason given${f.answered_by ? " (logged by " + esc(f.answered_by) + ")" : ""}:</span> ${esc(f.reason)}</div>` : ""}
      ${act.length ? `<div class="dr-section">Activity since</div><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Date</th><th>Doc</th><th>What</th><th class="right">Qty</th><th>Where</th><th>Who</th></tr></thead><tbody>${act.map(a => `<tr><td class="dim tiny">${esc(a.date)}</td><td class="mono tiny">${esc(a.ref_nbr)}</td><td class="tiny">${esc(a.kind)}${a.pi_ref ? " · count " + esc(a.pi_ref) : ""}</td><td class="right num">${a.qty > 0 ? "+" : ""}${fmtNum(a.qty)}</td><td class="mono tiny">${esc(a.location)}${a.to_location ? " → " + esc(a.to_location) : ""}</td><td class="tiny">${esc(a.created_by)}</td></tr>`).join("")}</tbody></table></div>` : ""}
      ${closed ? `<div class="row gap-sm" style="margin-top:12px"><button class="btn" onclick="_iwReopen('${esc(f.key)}')">Reopen</button></div>` : `
      <div class="dr-section">Email to inventory</div>
      <pre class="tiny" style="white-space:pre-wrap;border:1px solid var(--line,#cbd5e1);border-radius:6px;padding:8px;margin:0">${esc(draft.body)}</pre>
      <div class="row gap-sm" style="margin-top:8px">
        <button class="btn primary" onclick="_iwDraft('${esc(f.key)}')">Draft email</button>
        ${f.emailed_at ? `<button class="btn" onclick="_iwDraft('${esc(f.key)}', true)">Draft follow-up</button>` : ""}
      </div>
      <div class="dr-section">Record the answer</div>
      <textarea class="input" id="iw-reason" rows="3" style="width:100%" placeholder="Why was it moved or adjusted? Paste or type what inventory said.">${esc(f.reason || "")}</textarea>
      <div class="row gap-sm" style="margin-top:8px">
        <button class="btn primary" onclick="_iwAnswer('${esc(f.key)}')">Save reason</button>
        ${f.reason ? `<button class="btn" title="Use when the reason explains it and nothing in Acumatica needs to change" onclick="_iwClose('${esc(f.key)}', true)">Close: explained, no fix needed</button>` : ""}
      </div>
      <div class="dim tiny" style="margin-top:6px">Closes by itself once a reason is saved and Acumatica shows the fix.</div>`}
      <div class="dr-section">Ledger (last 60 lines)</div>
      <div id="iw-ledger" class="dim tiny">Loading…</div>
    </div>`, { wide: true });
  _iwLoadLedger(f);
}
async function _iwLoadLedger(f) {
  const el = () => document.getElementById("iw-ledger");
  if (typeof _supa === "undefined" || !_supa) { if (el()) el().textContent = "Not connected."; return; }
  try {
    const { data, error } = await _supa.from("inv_transactions").select("ref_nbr, tran_date, kind, qty, direction, location, to_location, created_by, reason_code, pi_ref, po_receipt, released").eq("pn", f.pn).order("tran_date", { ascending: false }).order("id", { ascending: false }).limit(60);
    if (error) throw error;
    if (!el()) return;
    const rows = (data || []).map(l => `<tr class="${l.ref_nbr === f.ref_nbr ? "iw-hit" : ""}"><td class="dim tiny">${esc(l.tran_date)}</td><td class="mono tiny">${esc(l.ref_nbr)}</td><td class="tiny">${esc(l.kind)}${l.released === false ? " (unreleased)" : ""}</td><td class="right num">${Number(l.direction) > 0 ? "+" : "−"}${fmtNum(l.qty)}</td><td class="mono tiny">${esc(l.location || "")}${l.to_location ? " → " + esc(l.to_location) : ""}</td><td class="tiny">${esc(l.created_by || "")}</td><td class="tiny dim">${esc(l.po_receipt || l.pi_ref || l.reason_code || "")}</td></tr>`).join("");
    el().innerHTML = rows ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Date</th><th>Doc</th><th>Kind</th><th class="right">Qty</th><th>Location</th><th>Who</th><th>Ref / reason</th></tr></thead><tbody>${rows}</tbody></table></div>` : "No lines synced for this part yet.";
  } catch (e) { if (el()) el().textContent = "Ledger fetch failed: " + ((e && e.message) || e); }
}

/* ---------------- render ---------------- */

function _iwSyncLine() {
  const hb = IW_STATE.heartbeat, s = IW_STATE.sync || {};
  if (!hb && !s.lastRunAt) return `<span class="text-warn">${(IW_STATE.config && IW_STATE.config.enabled) ? "Sync is on. Waiting for the first run." : "Sync is off. Check the Acumatica feed, then press Sync now to turn it on."}</span>`;
  const last = hb && hb.last_ok ? new Date(hb.last_ok) : null;
  const mins = last ? Math.round((Date.now() - last.getTime()) / 60000) : null;
  const stale = mins == null || mins > 45;
  const err = hb && /^ERROR /.test(String(hb.note || ""));
  const progress = !s.backfillDone ? ` · first load in progress${s.backfillNext ? " (through " + esc(s.backfillNext) + ")" : ""}` : "";
  return `<span class="${stale || err ? "text-warn bold" : "dim"}">Last sync ${mins == null ? "never" : mins < 90 ? mins + " min ago" : Math.round(mins / 60) + " h ago"}${progress}${hb && hb.note ? " · " + esc(String(hb.note).slice(0, 160)) : ""}</span>`;
}
function _iwSetupHtml() {
  return `<div class="banner warn" style="margin:10px 0">
    <div class="bold">One-time setup needed</div>
    <div class="tiny" style="margin-top:4px">${IW_STATE.setupMissing ? "The watch tables are not in the database yet." : esc(IW_STATE.error || "")}
    Run <span class="mono">sql/inv-watch.sql</span> in the Supabase SQL editor, press <strong>Check Acumatica feed</strong> to confirm the field names, then <strong>Sync now</strong>.</div></div>`;
}
function renderInvWatch() {
  const main = document.getElementById("main");
  if (!main) return;
  if (IW_STATE.flags === null && !IW_STATE.loading) _iwRouteEnter();
  const ready = IW_STATE.flags !== null && !IW_STATE.loading;
  const rows = ready ? _iwRows() : [];
  const visible = ready ? _iwVisible(rows) : [];
  const cnt = (s) => rows.filter(r => r.status === s).length;
  const fu = rows.filter(r => r.followUpDue).length;
  const openRows = rows.filter(r => r.status !== "closed");
  const holdUsd = openRows.filter(r => r.type === "HOLD_IN" && !r.fixed_at).reduce((s, r) => s + (Number(r.value) || 0), 0);
  const oldest = openRows.reduce((m, r) => Math.max(m, r.daysOpen), 0);
  const c = _iwContacts(), cfg = _iwCfg();
  const verdicts = [...new Set(rows.map(r => r.verdict).filter(Boolean))].sort();
  const chip = (id, label, n) => `<button class="btn sm ${IW_STATE.filter === id ? "primary" : "ghost"}" onclick="_iwSetFilter('${id}')">${label}${n == null ? "" : ` (${n})`}</button>`;
  const body = visible.map(r => `
    <tr class="${r.followUpDue ? "iw-due" : ""}" style="cursor:pointer" onclick="_iwOpen('${esc(r.key)}')">
      <td class="mono">${esc(r.pn)}<div class="dim tiny" style="max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(r.desc)}">${esc(r.desc)}</div></td>
      <td>${_iwWhat(r)} <span class="dim tiny">· ${fmtMoney(r.value)}</span><div class="dim tiny"><span class="mono">${esc(r.ref_nbr)}</span> · ${esc(fmtDate(r.tran_date))} · ${esc(r.created_by || "unknown")}</div></td>
      <td>${_iwVerdictPill(r.verdict)}${r.confidence === "low" ? ' <span class="dim tiny">low confidence</span>' : ""}<div class="tiny" style="margin-top:3px;max-width:340px">${esc(r.ask || "")}</div></td>
      <td class="right num ${r.days != null && r.days <= 5 ? "text-crit bold" : ""}">${r.days == null ? "—" : fmtNum(r.days, 1)}</td>
      <td class="tiny" style="white-space:nowrap">${esc(r.status)}${r.followUpDue ? ' <span class="pill crit" style="font-size:9px">FOLLOW UP</span>' : ""}${r.fixed_at ? ' <span class="pill ok" style="font-size:9px">FIXED</span>' : ""}${r.reason ? ' <span class="pill" style="font-size:9px">REASON</span>' : ""}</td>
      <td class="right num ${r.daysOpen > 7 && r.status !== "closed" ? "text-warn" : ""}">${fmtNum(r.daysOpen)}</td>
      <td style="white-space:nowrap">${r.status === "closed" ? "" : `<button class="btn xs" onclick="event.stopPropagation();_iwDraft('${esc(r.key)}'${r.followUpDue ? ", true" : ""})">${r.followUpDue ? "Draft follow-up" : "Draft email"}</button>`}</td>
    </tr>`).join("");
  const sm = IW_STATE.summary, n = ready ? _iwSummaryNumbers(rows) : null;

  main.innerHTML = `
    <style>
      .iw-strip { display:flex; gap:12px; flex-wrap:wrap; margin:10px 0; }
      .iw-stat { flex:1 1 140px; min-width:140px; padding:8px 12px; border:1px solid var(--line,#cbd5e1); border-radius:6px; }
      .iw-stat-label { font-size:11px; text-transform:uppercase; letter-spacing:.04em; color:var(--dim,#64748b); }
      .iw-stat-value { font-size:18px; font-weight:700; }
      .iw-bar { display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin:10px 0 8px; }
      .iw-table td { vertical-align:top; }
      tr.iw-due td:first-child { box-shadow: inset 3px 0 0 var(--crit,#dc2626); }
      tr.iw-hit td { background: color-mix(in srgb, var(--warn,#d97706) 14%, transparent); }
    </style>
    <div class="page" data-page="inv-watch">
      <div class="page-head">
        <div>
          <div class="page-title">Adjustments &amp; Holds</div>
          <div class="page-sub">Every adjustment and every move into hold, already looked into. A flag stays open until inventory says why <strong>and</strong> Acumatica shows the fix.</div>
        </div>
        <div class="page-actions">
          <button class="btn primary" onclick="_iwDraftList()" title="One email with up to 10 open flags, most urgent first">Draft today's list</button>
          <button class="btn" onclick="_iwReload()">Reload</button>
          <button class="btn" onclick="_iwRunNow()">Sync now</button>
          <button class="btn ghost" onclick="_iwProbe()">Check Acumatica feed</button>
          <button class="btn ghost" onclick="navigate('cycle-counts')" title="The old Inventory Reconciliation page: count ledger and flagged counts">Count ledger</button>
        </div>
      </div>
      <div class="tiny" style="margin:2px 0 6px">${_iwSyncLine()}</div>
      ${IW_STATE.error ? _iwSetupHtml() : ""}
      ${!ready ? `<div class="empty tiny muted">Loading flags…</div>` : `
      <div class="iw-strip">
        <div class="iw-stat"><div class="iw-stat-label">Open</div><div class="iw-stat-value">${openRows.length}</div><div class="dim tiny">${cnt("open")} not emailed yet</div></div>
        <div class="iw-stat"><div class="iw-stat-label">Follow up due</div><div class="iw-stat-value ${fu ? "text-crit" : ""}">${fu}</div><div class="dim tiny">no answer in 3 workdays</div></div>
        <div class="iw-stat"><div class="iw-stat-label">In hold, no fix</div><div class="iw-stat-value">${fmtMoney(holdUsd)}</div><div class="dim tiny">from open hold flags</div></div>
        <div class="iw-stat"><div class="iw-stat-label">Oldest open</div><div class="iw-stat-value ${oldest > 14 ? "text-warn" : ""}">${oldest}d</div><div class="dim tiny">${n.closed} closed in the last 7 days</div></div>
      </div>
      <div class="iw-bar">
        ${chip("open", "Open", cnt("open"))}${chip("emailed", "Emailed", cnt("emailed"))}${chip("answered", "Answered", cnt("answered"))}${chip("followup", "Follow up", fu)}${chip("closed", "Closed 30d", cnt("closed"))}${chip("all", "All", rows.length)}
        <select class="input" onchange="_iwSetVerdict(this.value)" style="max-width:190px"><option value="">Every verdict</option>${verdicts.map(v => `<option value="${esc(v)}" ${IW_STATE.verdict === v ? "selected" : ""}>${esc(v)}</option>`).join("")}</select>
        <input class="input" placeholder="Part, doc, user, location" value="${esc(IW_STATE.search)}" onchange="_iwSetSearch(this.value)" style="max-width:220px">
        <span class="flex-1"></span>
        <span class="muted tiny">Send to</span><input class="input" style="width:230px" placeholder="inventory@…" value="${esc(c.to.join(", "))}" onchange="_iwSetContacts('to', this.value)">
        <span class="muted tiny">CC</span><input class="input" style="width:170px" value="${esc(c.cc.join(", "))}" onchange="_iwSetContacts('cc', this.value)">
      </div>
      ${visible.length === 0
        ? `<div class="empty"><div class="empty-title muted">Nothing here</div><div class="empty-msg">${rows.length === 0 ? "No flags yet. Flags appear after the first sync finishes." : "No flags match this filter."}</div></div>`
        : `<div class="tbl-wrap"><table class="tbl iw-table"><thead><tr>
            <th>Part</th><th>What happened</th><th>Verdict and ask</th><th class="right" title="Planner available ÷ daily use">Cover (days)</th><th>Status</th><th class="right">Open (days)</th><th></th>
          </tr></thead><tbody>${body}</tbody></table></div>
          <div class="dim tiny" style="margin-top:6px">${visible.length} shown. Sorted by days of cover, then dollars. Flagged at $${cfg.minUsd ?? InvWatch.DEFAULTS.minUsd} and up. Hold locations: ${esc((cfg.holdLocations || InvWatch.DEFAULTS.holdLocations).join(", "))}. This page never writes on-hand.</div>`}
      <div class="dr-section" style="margin-top:18px;cursor:pointer" onclick="_iwToggleSummary()">${IW_STATE.summaryOpen ? "▾" : "▸"} Last 7 days by person</div>
      ${!IW_STATE.summaryOpen ? "" : (!sm ? `<div class="dim tiny">Loading…</div>` : sm.error ? `<div class="dim tiny">Could not load: ${esc(sm.error)}</div>` : `
        <div class="tiny" style="margin:4px 0 8px">Flagged ${n.opened} · closed ${n.closed} · still open ${n.stillOpen} (${n.avg} days old on average)${n.repeats.length ? ` · repeat parts: ${n.repeats.map(e => `${esc(e[0])} (${e[1]})`).join(", ")}` : ""}</div>
        ${sm.users.length === 0 ? `<div class="dim tiny">No adjustments or hold moves since ${esc(sm.since)}.</div>` : `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Who</th><th class="right">Adj in</th><th class="right">$ in</th><th class="right">Adj out</th><th class="right">$ out</th><th class="right">To hold</th><th class="right">$ hold</th><th class="right" title="Adjustments with no description on the document">No description</th></tr></thead><tbody>
          ${sm.users.map(u => `<tr><td>${esc(u.user)}</td><td class="right num">${u.adjIn}</td><td class="right num">${fmtMoney(u.adjInUsd)}</td><td class="right num">${u.adjOut}</td><td class="right num">${fmtMoney(u.adjOutUsd)}</td><td class="right num">${u.hold}</td><td class="right num">${fmtMoney(u.holdUsd)}</td><td class="right num ${u.noReason ? "text-warn" : ""}">${u.lines ? `${u.noReason} of ${u.lines}` : "—"}</td></tr>`).join("")}
        </tbody></table></div>`}
        <div class="row gap-sm" style="margin-top:8px"><button class="btn" onclick="_iwDraftSummary()">Draft weekly summary</button></div>`)}
      `}
    </div>`;
}

if (typeof window !== "undefined") {
  Object.assign(window, { _iwOpen, _iwDraft, _iwDraftList, _iwAnswer, _iwClose, _iwReopen, _iwRunNow, _iwProbe, _iwReload, _iwSetFilter, _iwSetVerdict, _iwSetSearch, _iwSetContacts, _iwToggleSummary, _iwDraftSummary });
}
if (typeof registerRoute === "function") registerRoute("inv-watch", renderInvWatch);
