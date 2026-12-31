/* =====================================================
   29-page-inv-watch.js -- COUNT CHECKS (was Adjustments & Holds).

   Sidebar: STOCK > Count Checks. The same two lists as the inventory
   email, and nothing else:
     1. NEEDED ON THE LINE -- parts at 0 available, or with 5 workdays of
        use or less, while pieces sit in hold or another location that
        cannot be used.
     2. PLEASE COUNT -- balances that look wrong because of an adjustment
        or a hold move (lib/inv-count-checks.js), with what the system
        shows, what happened and what inventory answered.

   The list of every adjustment and hold document is gone from this page.
   The sync still records those flags; it needs them for list 1.

   ISOLATION CONTRACT
     * READS inv_watch_flags, inv_watch_stuck (view), inv_transactions,
       inv_watch_state, sync_heartbeats, DB.parts, DB.partLocations and
       open PO lines (_buildOpenPOLineIndex, read-only).
     * WRITES only through /.netlify/functions/inv-watch-write, plus the
       send-to addresses in DB.settings.invWatch.
     * Never calls partsWithStatus / queueParts. Never writes on-hand.
   ===================================================== */

const IW_STATE = {
  flags: null, stuck: [], stuckError: null, digest: null, hbLoc: null, syncing: 0, _sentinels: 0, _stuckRetry: 0,
  loading: false, error: null, setupMissing: false,
  view: "open",              // open | closed
  search: "",
  heartbeat: null, sync: null, config: null,
  lastLoadAt: 0, drawer: null,
  _supaWait: 0, _waiting: false,
};
const IW_WRITE_URL = "/.netlify/functions/inv-watch-write";
const IW_PROBE_URL = "/.netlify/functions/inv-watch-probe";
const IW_REFRESH_MS = 2 * 60000;      // this page re-reads its data every 2 minutes while it is showing
const IW_STALE_TX_MIN = 20;           // Acumatica transactions: read every 5 minutes
const IW_STALE_LOC_MIN = 10;          // stock by location: read every 2 minutes

function _iwTodayIso() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }
function _iwBy() { return (typeof _ccName === "function" && _ccName()) || "planner"; }
function _iwCfg() { return Object.assign({}, IW_STATE.config || {}); }
function _iwMd(iso) { const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${+m[2]}/${+m[3]}` : ""; }
function _iwContacts() {
  const local = (typeof DB !== "undefined" && DB && DB.settings && DB.settings.invWatch) || {};
  const shared = (IW_STATE.config && IW_STATE.config.contacts) || {};
  // Only real addresses count. A half-typed "inv" saved in this browser
  // must not replace the address the daily email uses.
  const list = (v) => (Array.isArray(v) ? v : String(v || "").split(/[;,]/)).map(x => String(x || "").trim()).filter(x => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));
  const lt = list(local.to), lc = list(local.cc);
  return { to: lt.length ? lt : list(shared.to), cc: (lt.length || lc.length) ? lc : list(shared.cc) };
}
function _iwSetContacts(field, value) {
  if (!DB.settings || typeof DB.settings !== "object") DB.settings = {};
  const cur = _iwContacts();
  const typed = String(value || "").split(/[;,]/).map(s => s.trim()).filter(Boolean);
  const good = typed.filter(x => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));
  if (good.length !== typed.length) { showToast(`Not saved: "${typed.filter(x => !good.includes(x)).join(", ")}" is not an email address.`, "warn", "Send to"); refresh(); return; }
  cur[field] = good;
  DB.settings.invWatch = cur;
  if (typeof saveDB === "function") { try { saveDB(); } catch (_) {} }
  if (typeof _pushSettings === "function") { try { _pushSettings(); } catch (_) {} }
  // The daily email reads its addresses from the watch's own config.
  _iwPost([{ op: "setConfig", config: { contacts: { to: cur.to || [], cc: cur.cc || [] } } }])
    .then(() => { IW_STATE.config = Object.assign({}, IW_STATE.config, { contacts: { to: cur.to || [], cc: cur.cc || [] } }); showToast("Inventory contacts saved", "ok"); })
    .catch(err => showToast(`Saved here, but the daily email did not get it: ${err.message}`, "warn"));
}

/* ---------------- "in hold" pills on the order queues ---------------- */
// Read-only and app-wide. A part with pieces on hand in no usable
// location (hold, mostly) gets a small pill next to its part number on
// the order queues: "700 in hold". Nothing is added to available or to
// the order math; the pill only says how many and links here.
const IW_HOLD = { map: new Map(), at: 0, sentinels: 0, loading: false };
const IW_HOLD_REFRESH_MS = 2 * 60000;
function _iwHoldInfo(row) {
  const q = Number(row && row.stuck) || 0;
  const ledger = Number(row && row.hold_ledger) || 0;
  return { q, inHold: ledger > 0 && ledger >= q * 0.5 };
}
function _iwHoldInner(pn) {
  const row = IW_HOLD.map.get(pn);
  const t = _iwHoldInfo(row);
  if (!(t.q > 0)) return "";
  const since = row.last_in_ref ? ` since ${_iwMd(row.last_in_date)} on ${row.last_in_ref}${row.last_in_by ? " by " + row.last_in_by : ""}` : "";
  const title = `${fmtNum(t.q)} on hand ${t.inHold ? "in hold" : "in no usable location"}${since}. Not counted as available. Click to open it on Count Checks.`;
  return ` <span class="pill warn iw-hold-pill" style="font-size:9px;padding:1px 5px;margin-left:4px;text-transform:none;letter-spacing:0;cursor:pointer" title="${esc(title)}" onclick="event.stopPropagation(); _iwGoToPart('${esc(pn)}')">${esc(fmtNum(t.q))} ${t.inHold ? "in hold" : "not usable"}</span>`;
}
function _iwHoldPill(pn) { return `<span data-iw-hold="${esc(pn)}">${_iwHoldInner(pn)}</span>`; }
function _iwPaintHoldPills() {
  if (typeof document === "undefined") return;
  document.querySelectorAll("[data-iw-hold]").forEach(el => { const h = _iwHoldInner(el.getAttribute("data-iw-hold")); if (el.innerHTML !== h) el.innerHTML = h; });
}
// Same rule as the sync: a read taken while the inventory sync is
// rewriting the location table is ignored, and the last good one kept.
function _iwAcceptHold(rows, baseline) {
  const n = rows && rows.length ? Number(rows[0].sentinels) : 0;
  const base = Number(baseline) || IW_HOLD.sentinels || 0;
  if (!rows || (!rows.length && base > 0)) return false;
  if (Number.isFinite(n) && base > 0 && n < base * 0.98) return false;
  IW_HOLD.map = new Map(rows.map(r => [r.pn, r]));
  IW_HOLD.at = Date.now();
  if (Number.isFinite(n) && n > 0) IW_HOLD.sentinels = n;
  _iwPaintHoldPills();
  return true;
}
async function _iwLoadHold() {
  if (IW_HOLD.loading || typeof _supa === "undefined" || !_supa) return;
  IW_HOLD.loading = true;
  try {
    let base = IW_HOLD.sentinels;
    if (!base) {
      const { data } = await _supa.from("inv_watch_state").select("s:data->counts->sentinels").eq("key", "digest").maybeSingle();
      base = Number(data && data.s) || 0;
    }
    const { data, error } = await _supa.from("inv_watch_stuck").select("pn, stuck, hold_ledger, last_in_date, last_in_ref, last_in_by, sentinels").limit(5000);
    if (!error) _iwAcceptHold(data || [], base);
  } catch (_) {}
  IW_HOLD.loading = false;
}
function _iwGoToPart(pn) {
  IW_STATE.view = "open"; IW_STATE.search = "";
  navigate("inv-watch");
  let tries = 0;
  const open = () => { if (IW_STATE.flags !== null && !IW_STATE.loading) _iwOpenPart(pn); else if (++tries < 40) setTimeout(open, 250); };
  setTimeout(open, 50);
}

/* ---------------- data ---------------- */

// The database returns at most 1,000 rows to one read, whatever limit is
// asked for. The old page asked for 3,000 once, so with more than 1,000
// open flags the oldest were silently missing. Read page by page.
async function _iwReadAll(make) {
  const all = [];
  for (let from = 0; from < 20000; from += 1000) {
    const { data, error } = await make().range(from, from + 999);
    if (error) return { data: all, error };
    all.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return { data: all, error: null };
}
const IW_FLAG_TYPES = ["COUNT_CHECK", "HOLD_IN", "STUCK"];      // what the two lists are built from
async function _iwLoad() {
  if (IW_STATE.loading) return;
  if (typeof _supa === "undefined" || !_supa) { IW_STATE.flags = IW_STATE.flags || []; return; }
  IW_STATE.loading = true; IW_STATE.error = null;
  try {
    const since = new Date(Date.now() - 30 * 86400000).toISOString();
    const [open, closed, hb, st, stuck, sy] = await Promise.all([
      _iwReadAll(() => _supa.from("inv_watch_flags").select("key, pn, type, status, ref_nbr, tran_date, created_on, qty, value, location, from_location, to_location, evidence, reason, answered_at, answered_by, emailed_at, followup_count, fixed_at, fixed_how").neq("status", "closed").in("type", IW_FLAG_TYPES).order("key", { ascending: true })),
      _supa.from("inv_watch_flags").select("*").eq("status", "closed").eq("type", "COUNT_CHECK").neq("closed_how", "withdrawn").gte("closed_at", since).order("closed_at", { ascending: false }).limit(500),
      _supa.from("sync_heartbeats").select("name, last_ok, note").in("name", ["inv-watch-sync", "acumatica-sync"]),
      _supa.from("inv_watch_state").select("key, data").in("key", ["config", "digest"]),
      _supa.from("inv_watch_stuck").select("*").limit(3000),
      // Only the four fields this page shows: the sync row also carries the sync's own working lists.
      _supa.from("inv_watch_state").select("lastRunAt:data->>lastRunAt, backfillDone:data->backfillDone, backfillNext:data->>backfillNext, flagSince:data->>flagSince").eq("key", "sync").maybeSingle(),
    ]);
    const err = open.error || closed.error || st.error;
    if (err) {
      const msg = String(err.message || err);
      IW_STATE.setupMissing = /inv_watch_|schema cache|does not exist/i.test(msg);
      throw new Error(msg);
    }
    IW_STATE.setupMissing = false;
    IW_STATE.flags = (open.data || []).concat(closed.data || []);
    const hbs = hb.data || [];
    IW_STATE.heartbeat = hbs.find(h => h.name === "inv-watch-sync") || null;
    IW_STATE.hbLoc = hbs.find(h => h.name === "acumatica-sync") || null;
    for (const r of st.data || []) {
      if (r.key === "config") IW_STATE.config = r.data;
      if (r.key === "digest") IW_STATE.digest = r.data;
    }
    // The inventory sync rewrites the location table every two minutes. A
    // read that lands inside the rewrite sees only part of it, so it is
    // checked against the part count the sync last accepted. A partial
    // read keeps what was on screen and tries again in a few seconds.
    IW_STATE.stuckError = stuck.error ? String(stuck.error.message || stuck.error) : null;
    if (!stuck.error) {
      const rows = stuck.data || [];
      const base = Number(IW_STATE.digest && IW_STATE.digest.counts && IW_STATE.digest.counts.sentinels) || IW_STATE._sentinels || 0;
      const n = rows.length ? Number(rows[0].sentinels) : 0;
      const settled = !Number.isFinite(n) || base === 0 || n >= base * 0.98;
      if (settled) { IW_STATE.stuck = rows; if (Number.isFinite(n) && n > 0) IW_STATE._sentinels = n; IW_STATE._stuckRetry = 0; _iwAcceptHold(rows); }
      else if ((IW_STATE._stuckRetry = (IW_STATE._stuckRetry || 0) + 1) <= 6) setTimeout(() => { if (CURRENT_ROUTE === "inv-watch") _iwLoad().then(() => { if (CURRENT_ROUTE === "inv-watch") refresh(); }); }, 5000);
    }
    const sd = (sy && sy.data && (sy.data.data || sy.data)) || {};
    IW_STATE.sync = { lastRunAt: sd.lastRunAt || null, backfillDone: sd.backfillDone === true || sd.backfillDone === "true", backfillNext: sd.backfillNext || null, flagSince: sd.flagSince || null };
    IW_STATE.lastLoadAt = Date.now();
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
function _iwReload() { IW_STATE.flags = null; IW_STATE._supaWait = 0; _iwRouteEnter(); refresh(); }

// The page keeps itself current: a tab left open overnight used to show
// yesterday's list under a "synced just now" badge. Reloads only this
// page's own data, only while this page is showing, and never while a
// drawer is open or a box is being typed in.
function _iwTick() {
  if (typeof CURRENT_ROUTE === "undefined" || CURRENT_ROUTE !== "inv-watch") return;
  if (typeof document === "undefined" || document.hidden) return;
  if (IW_STATE.loading || IW_STATE.flags === null) return;
  if (Date.now() - IW_STATE.lastLoadAt < IW_REFRESH_MS) return;
  const bd = document.getElementById("drawer-bd"), md = document.getElementById("modal-bd");
  if ((bd && bd.classList.contains("open")) || (md && md.classList.contains("open"))) return;
  const ae = document.activeElement;
  if (ae && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName || "")) return;
  _iwLoad().then(() => { if (CURRENT_ROUTE === "inv-watch") refresh(); });
}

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

/* ---------------- derived (pure over IW_STATE + DB) ---------------- */

function _iwPartMap() {
  const m = new Map();
  if (typeof DB !== "undefined" && DB && Array.isArray(DB.parts)) for (const p of DB.parts) if (p && p.pn) m.set(p.pn, p);
  return m;
}
function _iwItemTypes() { return (_iwCfg().flagItemTypes || ["base_bom", "options", "service", "kit"]).map(x => String(x).toLowerCase()); }
// The next open PO line for a part: { date, qty, po, total, late }. Read-only.
function _iwPoIndex() { try { return (typeof _buildOpenPOLineIndex === "function") ? _buildOpenPOLineIndex() : null; } catch (_) { return null; } }
function _iwNextPo(pn, idx, today) {
  const arr = idx && idx.get(pn);
  if (!arr || !arr.length) return null;
  let best = null, total = 0;
  for (const e of arr) {
    total += Number(e.remaining) || 0;
    const raw = (e.ln && e.ln.expectedDate) || (e.po && e.po.expectedDate) || "";
    let d = "";
    if (raw instanceof Date) { if (!isNaN(raw)) d = `${raw.getFullYear()}-${String(raw.getMonth() + 1).padStart(2, "0")}-${String(raw.getDate()).padStart(2, "0")}`; }
    else if (/^\d{4}-\d{2}-\d{2}/.test(String(raw))) d = String(raw).slice(0, 10);
    if (!best || (d && (!best.date || d < best.date))) best = { date: d, qty: Number(e.remaining) || 0, po: (e.po && (e.po.num || e.po.id)) || "" };
  }
  return Object.assign(best, { total, late: !!best.date && best.date < today });
}
function _iwCoverText(r) { return !(r.daily > 0) ? "not used" : r.avail <= 0 ? "out" : `${fmtNum(r.cover, 1)} d`; }
function _iwPoText(po) {
  if (!po) return `<span class="dim">none open</span>`;
  return `${po.date ? esc(_iwMd(po.date)) : "no date"}${po.late ? ' <span class="pill crit" style="font-size:9px">LATE</span>' : ""}<div class="dim tiny">${fmtNum(po.qty)}${po.po ? ` · <span class="mono">${esc(po.po)}</span>` : ""}</div>`;
}
// How a set of flags stands, in one label.
function _iwStanding(flags, today, cfg) {
  const live = flags.filter(f => f.status !== "closed");
  if (!flags.length) return { label: "not asked yet", cls: "", followUp: false, sent: null };
  if (!live.length) return { label: "closed", cls: "ok", followUp: false, sent: null };
  const reasons = live.filter(f => String(f.reason || "").trim()).length;
  const fixed = live.filter(f => f.fixed_at).length;
  const sentAt = live.map(f => f.emailed_at).filter(Boolean).sort().pop() || null;
  const followUp = live.some(f => InvWatch.needsFollowUp(f, today, cfg) && !String(f.reason || "").trim());
  let label, cls = "";
  if (reasons === live.length) { label = fixed === live.length ? "reason in, fixed" : "reason in, not fixed"; cls = fixed === live.length ? "ok" : "warn"; }
  else if (followUp) { label = `no answer since ${_iwMd(sentAt)}`; cls = "crit"; }
  else if (sentAt) label = `asked ${_iwMd(sentAt)}`;
  else label = "not asked yet";
  if (reasons && reasons < live.length) label += ` · ${reasons} of ${live.length} reasons`;
  return { label, cls, followUp, sent: sentAt, reasons, fixed, n: live.length };
}
function _iwBuild() {
  const today = _iwTodayIso(), cfg = _iwCfg(), parts = _iwPartMap(), types = _iwItemTypes();
  const flags = IW_STATE.flags || [];
  const poIdx = _iwPoIndex();
  // Each open flag carries the part description, so emails can name the part.
  const open = flags.filter(f => f.status !== "closed").map(f => { if (f.desc == null) { const p = parts.get(f.pn); f.desc = (p && p.desc) || ""; } return f; });
  const byPn = new Map();
  for (const f of open) { if (!byPn.has(f.pn)) byPn.set(f.pn, []); byPn.get(f.pn).push(f); }
  const cover = (pn) => { const p = parts.get(pn); const d = p ? Number(p.daily) : 0; return (p && d > 0) ? Math.max(0, Number(p.onHand) || 0) / d : null; };

  // 1. Line at risk.
  const risks = [];
  let stuckUsd = 0, stuckParts = 0;
  for (const row of IW_STATE.stuck || []) {
    const p = parts.get(row.pn);
    if (!p) continue;
    const stuck = Number(row.stuck) || 0;
    stuckUsd += stuck * (Number(p.cost) || 0); stuckParts++;
    // Every part with stock stuck is listed. Only the kinds of part the
    // planner buys or builds with are graded for run-out.
    const graded = !types.length || types.includes(String(p.itemType || "").toLowerCase());
    const r = InvWatch.riskOf(graded ? p : Object.assign({}, p, { daily: 0 }), stuck, cfg);
    const mine = (byPn.get(row.pn) || []).filter(f => (f.type === "HOLD_IN" && !f.fixed_at) || f.type === "STUCK");
    // No cost on the part in the planner: use the unit value Acumatica put on the hold move.
    const priced = mine.find(f => Number(f.qty) > 0 && Number(f.value) > 0);
    const unit = Number(p.cost) || (priced ? Number(priced.value) / Number(priced.qty) : 0);
    const inHold = (Number(row.hold_ledger) || 0) > 0 && (Number(row.hold_ledger) || 0) >= stuck * 0.5;
    risks.push(Object.assign({}, r, {
      pn: row.pn, desc: p.desc || "", supplier: p.supplier || "", inHold, graded, pct: Number(row.physical) > 0 ? stuck / Number(row.physical) : null, physical: Number(row.physical) || 0, usable: Number(row.usable) || 0, holdLedger: Number(row.hold_ledger) || 0,
      lastRef: row.last_in_ref || "", lastDate: row.last_in_date || "", createdBy: row.last_in_by || "", lastFrom: row.last_in_from || "", lastTo: row.last_in_to || "",
      value: stuck * unit, flags: mine, keys: mine.map(f => f.key),
      nextPo: _iwNextPo(row.pn, poIdx, today), standing: _iwStanding(mine, today, cfg),
    }));
  }
  const cv = (r) => (r.cover == null ? 1e9 : r.cover);
  risks.sort((a, b) => (a.rank - b.rank) || (cv(a) - cv(b)) || (b.value - a.value) || (b.stuck - a.stuck));

  // Locations to count: in the order of the email.
  const counts = open.filter(f => f.type === "COUNT_CHECK").sort(InvWatch.countOrder);

  const closed = flags.filter(f => f.status === "closed");
  return { today, cfg, parts, risks, counts, closed, open, stuckUsd, stuckParts };
}
function _iwMatches(text) {
  const q = String(IW_STATE.search || "").toLowerCase().trim();
  return !q || String(text || "").toLowerCase().includes(q);
}
/* ---------------- actions ---------------- */

async function _iwAfterWrite(msg) { await _iwLoad(); if (msg) showToast(msg, "ok"); if (CURRENT_ROUTE === "inv-watch") refresh(); }
// Outlook cuts a mailto link off at around 2,000 characters. A longer
// email opens with the address and subject only, and its body goes on the
// clipboard to paste.
const IW_MAILTO_MAX = 1900;
function _iwOpenMail(subject, body, c) {
  const max = (typeof window !== "undefined" && window.IW_MAILTO_MAX_OVERRIDE) || IW_MAILTO_MAX;
  const url = (typeof _buildMailtoUrl === "function") ? _buildMailtoUrl(subject, body, c.to, c.cc) : "";
  if (url.length <= max) { _openMailDraft(subject, body, c); return; }
  const open = () => { try { const a = document.createElement("a"); a.href = _buildMailtoUrl(subject, "", c.to, c.cc); document.body.appendChild(a); a.click(); a.remove(); } catch (_) {} };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(body).then(
      () => { open(); showToast("The email is long, so its body is on your clipboard. Click in the body of the new email and paste (Ctrl+V).", "ok", "Draft email", 12000); },
      () => _followupCopyModal(subject, body, c.to, c.cc));
  } else _followupCopyModal(subject, body, c.to, c.cc);
}
function _iwMail(e) {
  const c = _iwContacts();
  if (!c.to.length) showToast("No inventory address saved. Add it under Send to on this page.", "warn", "Draft email");
  _iwOpenMail(e.subject, e.body, c);
  return c;
}
// Every email drafted here is kept word for word with the flags behind
// each line, so the scheduled task can match inventory's reply to it.
function _iwLineFor(flags, extra) {
  const live = (flags || []).filter(f => f && f.key);
  return Object.assign({ n: 1, section: "single", action: live.length && live.every(f => f.emailed_at) ? "followup" : "emailed",
    keys: live.map(f => f.key), items: live.map(f => ({ key: f.key, pn: f.pn })) }, extra || {});
}
function _iwRecordWrite(e, lines, kind, c) {
  const cc = c || _iwContacts();
  return { op: "recordSent", subject: e.subject, body: e.body, lines: (lines || []).filter(l => l.keys && l.keys.length), to: cc.to, cc: cc.cc, date: _iwTodayIso(), kind, by: _iwBy() };
}
// Marks flags as asked. First time: "emailed". Already asked: a follow-up
// (only when forceFollowUp, or when every flag was asked before).
function _iwSentWrites(flags, forceFollowUp) {
  const seen = new Map();
  for (const f of flags || []) if (f && f.key && f.status !== "closed" && !seen.has(f.key)) seen.set(f.key, f);
  const live = [...seen.values()];
  const first = live.filter(f => !f.emailed_at).map(f => f.key), again = live.filter(f => f.emailed_at).map(f => f.key);
  const writes = [];
  const chunks = (arr) => { const out = []; for (let i = 0; i < arr.length; i += 200) out.push(arr.slice(i, i + 200)); return out; };
  for (const keys of chunks(first)) writes.push({ op: "emailed", keys, by: _iwBy() });
  if (forceFollowUp || !first.length) for (const keys of chunks(again)) writes.push({ op: "emailed", keys, by: _iwBy(), followUp: true });
  return writes;
}
async function _iwMarkSent(flags, forceFollowUp, record) {
  const writes = _iwSentWrites(flags, forceFollowUp);
  if (record && record.lines && record.lines.length) writes.push(record);
  if (!writes.length) return;
  try { await _iwPost(writes); await _iwAfterWrite(); }
  catch (err) { showToast(`Drafted, but could not mark it as sent: ${err.message}`, "warn"); }
}
async function _iwDraftRisk(pn) {
  const r = _iwBuild().risks.find(x => x.pn === pn);
  if (!r) { showToast("Not on the list any more. Reload the page.", "warn"); return; }
  const e = InvWatch.emailForRisk(r, {});
  const c = _iwMail(e);
  if (r.flags.length) { await _iwMarkSent(r.flags, true, _iwRecordWrite(e, [_iwLineFor(r.flags, { pn, ref_nbr: r.lastRef || null })], "single", c)); return; }
  // Nothing open on this part yet: asking about it starts tracking it.
  try {
    const res = await _iwPost([{ op: "askStuck", pn, by: _iwBy() }]);
    const key = res && res.results && res.results[0] && res.results[0].key;
    if (key) await _iwPost([_iwRecordWrite(e, [_iwLineFor([{ key, pn }], { pn, ref_nbr: r.lastRef || null, action: "emailed" })], "single", c)]);
    await _iwAfterWrite();
  } catch (err) { showToast(`Drafted, but could not mark it as asked: ${err.message}`, "warn", "Draft email", 9000); }
}
async function _iwDraftFlag(key, followUp) {
  const f = (IW_STATE.flags || []).find(x => x.key === key);
  if (!f) { showToast("Not found. Reload the page.", "warn"); return; }
  const e = InvWatch.emailFor(f, { followUp: !!followUp });
  const c = _iwMail(e);
  await _iwMarkSent([f], !!followUp, _iwRecordWrite(e, [_iwLineFor([f], { ref_nbr: f.ref_nbr, pn: f.pn })], "single", c));
}
// Today's email, word for word what the planner stored for the daily send.
async function _iwDraftDigest() {
  const dg = IW_STATE.digest;
  if (!dg || !dg.count) { showToast("Nothing to send right now.", "warn"); return; }
  const c = { to: (dg.to && dg.to.length) ? dg.to : _iwContacts().to, cc: dg.cc || [] };
  _iwOpenMail(dg.subject, dg.body, c);
  const first = [], again = [];
  for (const l of dg.lines || []) for (const k of (l.keys || (l.key ? [l.key] : []))) (l.action === "followup" ? again : first).push(k);
  const writes = [];
  if (first.length) writes.push({ op: "emailed", keys: first, by: _iwBy() });
  if (again.length) writes.push({ op: "emailed", keys: again, by: _iwBy(), followUp: true });
  writes.push(_iwRecordWrite({ subject: dg.subject, body: dg.body }, dg.lines || [], "daily", c));
  try { await _iwPost(writes); await _iwAfterWrite(`Drafted today's email: ${dg.count} item${dg.count === 1 ? "" : "s"}`); }
  catch (err) { showToast(`Drafted, but could not mark it as sent: ${err.message}`, "warn"); }
}

function _iwDrawerKeys() { return (IW_STATE.drawer && IW_STATE.drawer.keys) || []; }
async function _iwAnswer() {
  const el = document.getElementById("iw-reason");
  const reason = el ? String(el.value || "").trim() : "";
  if (!reason) { showToast("Type the reason inventory gave first", "warn"); return; }
  const keys = _iwDrawerKeys().filter(k => { const f = (IW_STATE.flags || []).find(x => x.key === k); return f && f.status !== "closed"; });
  if (!keys.length) { showToast("Nothing open to save this against yet. Reload after the next sync.", "warn"); return; }
  try {
    const r = await _iwPost(keys.map(key => ({ op: "answer", key, reason, by: _iwBy() })));
    const closedN = (r.results || []).filter(x => x.status === "closed").length;
    closeDrawer();
    await _iwAfterWrite(closedN === keys.length ? "Reason saved. Closed: Acumatica already shows the fix." : "Reason saved. Stays open until Acumatica shows the fix.");
  } catch (err) { showToast(err.message, "warn", "Not saved"); }
}
async function _iwClose() {
  const keys = _iwDrawerKeys().filter(k => { const f = (IW_STATE.flags || []).find(x => x.key === k); return f && f.status !== "closed" && String(f.reason || "").trim(); });
  if (!keys.length) { showToast("Save a reason first.", "warn"); return; }
  try { await _iwPost(keys.map(key => ({ op: "close", key, by: _iwBy(), noFixNeeded: true }))); closeDrawer(); await _iwAfterWrite("Closed"); }
  catch (err) { showToast(err.message, "warn", "Not closed"); }
}
async function _iwReopen(key) {
  try { await _iwPost([{ op: "reopen", key, by: _iwBy() }]); closeDrawer(); await _iwAfterWrite("Reopened"); }
  catch (err) { showToast(err.message, "warn"); }
}
// Starts a read of Acumatica now, waits for it to finish (up to 6
// minutes) and reloads the page with what it found.
async function _iwRunNow() {
  if (IW_STATE.syncing) { showToast("Already reading Acumatica. This page updates when it finishes.", "ok", "Sync now"); return; }
  const before = IW_STATE.heartbeat && IW_STATE.heartbeat.last_ok;
  try { await _iwPost([{ op: "runNow", by: _iwBy() }]); }
  catch (err) { showToast(err.message, "warn", "Sync not started"); return; }
  IW_STATE.syncing = Date.now();
  if (CURRENT_ROUTE === "inv-watch") refresh();
  showToast("Reading Acumatica now. This page updates when it finishes, usually within a minute or two.", "ok", "Sync now", 8000);
  const started = IW_STATE.syncing;
  while (IW_STATE.syncing === started && Date.now() - started < 6 * 60000) {
    await new Promise(r => setTimeout(r, 5000));
    try {
      const { data } = await _supa.from("sync_heartbeats").select("name, last_ok, note").eq("name", "inv-watch-sync").maybeSingle();
      if (data && data.last_ok && data.last_ok !== before && Date.parse(data.last_ok) >= started - 1000) {
        IW_STATE.syncing = 0;
        await _iwLoad();
        if (CURRENT_ROUTE === "inv-watch") refresh();
        const err = /^ERROR /.test(String(data.note || ""));
        showToast(err ? `The read failed: ${String(data.note).slice(6, 160)}` : `Read from Acumatica just now: ${String(data.note || "").replace(/^incremental: /, "")}`, err ? "warn" : "ok", "Sync now", 9000);
        return;
      }
    } catch (_) {}
  }
  if (IW_STATE.syncing === started) {
    IW_STATE.syncing = 0;
    if (CURRENT_ROUTE === "inv-watch") refresh();
    showToast("Acumatica did not answer within 6 minutes. The next scheduled read is within 5 minutes; this page picks it up by itself.", "warn", "Sync now", 12000);
  }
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
function _iwSetView(v) { IW_STATE.view = v; refresh(); }
function _iwSetSearch(v) { IW_STATE.search = String(v || ""); refresh(); }

/* ---------------- drawers ---------------- */

function _iwWhat(f) {
  if (f.type === "COUNT_CHECK") return `count ${InvWatch.countOf(f).rows.map(r => `${esc(r.location)} (shows ${fmtNum(r.system)})`).join(", ")}`;
  if (f.type === "HOLD_IN") return `${fmtNum(f.qty)} moved ${f.from_location ? esc(f.from_location) + " → " : "to "}${esc(f.to_location || f.location || "hold")}`;
  if (f.type === "STUCK") return `${fmtNum(f.qty)} not in a usable location`;
  return `${fmtNum(f.qty)} adjusted ${f.type === "ADJ_IN" ? "in" : "out"}${f.location ? " at " + esc(f.location) : ""}`;
}
function _iwFlagStatus(f) {
  return `${esc(f.status)}${f.emailed_at ? ` · asked ${esc(_iwMd(f.emailed_at))}${f.followup_count ? ` (+${f.followup_count})` : ""}` : ""}${f.fixed_at ? ' <span class="pill ok" style="font-size:9px">FIXED</span>' : ""}`;
}
function _iwAnswerBlock(flags, emailBody, draftCall, followCall) {
  const live = flags.filter(f => f.status !== "closed");
  const reason = (live.find(f => String(f.reason || "").trim()) || {}).reason || "";
  const asked = live.some(f => f.emailed_at);
  return `
    <div class="dr-section">Email to inventory</div>
    <pre class="tiny" style="white-space:pre-wrap;border:1px solid var(--line,#cbd5e1);border-radius:6px;padding:8px;margin:0;max-height:260px;overflow:auto">${esc(emailBody)}</pre>
    <div class="row gap-sm" style="margin-top:8px">
      <button class="btn primary" onclick="${draftCall}">Draft email</button>
      ${asked && followCall ? `<button class="btn" onclick="${followCall}">Draft follow-up</button>` : ""}
    </div>
    <div class="dr-section">Record the answer</div>
    <textarea class="input" id="iw-reason" rows="3" style="width:100%" placeholder="Why was it moved or adjusted? Paste or type what inventory said.">${esc(reason)}</textarea>
    <div class="row gap-sm" style="margin-top:8px">
      <button class="btn primary" onclick="_iwAnswer()">Save reason${live.length > 1 ? ` for all ${live.length}` : ""}</button>
      ${reason ? `<button class="btn" title="Use when the reason explains it and nothing in Acumatica needs to change" onclick="_iwClose()">Close: explained, no fix needed</button>` : ""}
    </div>
    <div class="dim tiny" style="margin-top:6px">Closes by itself once a reason is saved and Acumatica shows the fix.</div>`;
}
function _iwOpenPart(pn) {
  const b = _iwBuild();
  const p = b.parts.get(pn) || { pn };
  const r = b.risks.find(x => x.pn === pn);
  const flags = b.open.filter(f => f.pn === pn);
  const stuckRow = (IW_STATE.stuck || []).find(x => x.pn === pn);
  const locs = (typeof DB !== "undefined" && DB && DB.partLocations instanceof Map ? (DB.partLocations.get(pn) || []) : []).filter(l => String(l.location) !== "__warehouse__" && Number(l.qty));
  const keyFlags = r ? r.flags : flags;
  IW_STATE.drawer = { type: "part", id: pn, keys: keyFlags.map(f => f.key) };
  const email = r ? InvWatch.emailForRisk(r, {}) : (flags[0] ? InvWatch.emailFor(flags[0], {}) : null);
  const draftCall = r ? `_iwDraftRisk('${esc(pn)}')` : (flags[0] ? `_iwDraftFlag('${esc(flags[0].key)}')` : "");
  const lvl = r ? (r.level === "out" ? "0 available, stock stuck" : r.level === "urgent" ? "5 days of use or less, stock stuck" : r.level === "short" ? "Under lead time, stock stuck" : "Stock in hold") : "Part";
  openDrawer(`
    <div class="drawer-head">
      <div class="title-block">
        <div class="pre">${esc(lvl)}</div>
        <div class="title">${esc(pn)}</div>
        <div class="sub">${esc(p.desc || "")}${p.supplier ? " · " + esc(p.supplier) : ""}</div>
      </div>
      <button class="drawer-x" data-close>×</button>
    </div>
    <div class="drawer-body">
      <div class="dr-section">Where the line stands</div>
      <div class="tbl-wrap"><table class="tbl"><tbody>
        <tr><td>Available</td><td class="right num bold">${p.onHand == null ? "—" : fmtNum(p.onHand)}</td><td>Use per workday</td><td class="right num">${p.daily == null ? "—" : fmtNum(p.daily, 2)}</td></tr>
        <tr><td>Days of use left</td><td class="right num ${r && r.rank <= 1 ? "text-crit bold" : ""}">${r ? esc(_iwCoverText(r)) : "—"}</td><td>Lead time</td><td class="right num">${p.ltWeeks == null ? "—" : fmtNum(p.ltWeeks, 1) + " wk"}</td></tr>
        <tr><td>Next PO</td><td class="right">${r ? _iwPoText(r.nextPo) : "—"}</td><td>All open POs</td><td class="right num">${r && r.nextPo ? fmtNum(r.nextPo.total) : "0"}</td></tr>
        <tr><td>On hand in the warehouse</td><td class="right num">${stuckRow ? fmtNum(stuckRow.physical) : "—"}</td><td>In usable locations</td><td class="right num">${stuckRow ? fmtNum(stuckRow.usable) : "—"}</td></tr>
        <tr><td>Not usable (hold etc.)</td><td class="right num ${stuckRow ? "text-warn bold" : ""}">${stuckRow ? fmtNum(stuckRow.stuck) : "0"}</td><td>Days of use if it were usable</td><td class="right num">${r && r.coverIfReleased != null ? fmtNum(r.coverIfReleased, 1) + " d" : "—"}</td></tr>
      </tbody></table></div>
      ${stuckRow ? `<div class="dim tiny" style="margin-top:4px">Hold ledger: ${fmtNum(stuckRow.hold_ledger)}${stuckRow.last_in_ref ? ` · last moved to hold ${esc(_iwMd(stuckRow.last_in_date))} on <span class="mono">${esc(stuckRow.last_in_ref)}</span> by ${esc(stuckRow.last_in_by || "unknown")}` : " · no move into hold on record since the history starts"}</div>` : ""}
      ${locs.length ? `<div class="tiny" style="margin-top:6px">Usable locations: ${locs.map(l => `<span class="mono">${esc(l.location)}</span> ${fmtNum(l.qty)}`).join(" · ")}</div>` : ""}
      ${flags.length ? `<div class="dr-section">Open on this part</div><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Date</th><th>Doc</th><th>What</th><th>Who</th><th>Status</th></tr></thead><tbody>${flags.map(f => `<tr><td class="dim tiny">${esc(_iwMd(f.tran_date))}</td><td class="mono tiny">${esc(f.ref_nbr || "—")}</td><td class="tiny">${_iwWhat(f)}</td><td class="tiny">${esc(f.created_by || "")}</td><td class="tiny">${_iwFlagStatus(f)}${f.reason ? `<div class="dim">${esc(f.reason)}</div>` : ""}</td></tr>`).join("")}</tbody></table></div>` : ""}
      ${email ? _iwAnswerBlock(keyFlags, email.body, draftCall, draftCall) : `<div class="dim tiny" style="margin-top:10px">Nothing open on this part.</div>`}
      <div class="dr-section">Ledger (last 60 lines)</div>
      <div id="iw-ledger" class="dim tiny">Loading…</div>
    </div>`, { wide: true });
  _iwLoadLedger(pn, flags.map(f => f.ref_nbr));
}
async function _iwLoadLedger(pn, refs) {
  const el = () => document.getElementById("iw-ledger");
  if (typeof _supa === "undefined" || !_supa) { if (el()) el().textContent = "Not connected."; return; }
  try {
    const { data, error } = await _supa.from("inv_transactions").select("ref_nbr, tran_date, kind, qty, direction, location, to_location, created_by, reason_code, pi_ref, po_receipt, released").eq("pn", pn).order("tran_date", { ascending: false }).order("id", { ascending: false }).limit(60);
    if (error) throw error;
    if (!el()) return;
    const hit = new Set(refs || []);
    const rows = (data || []).map(l => `<tr class="${hit.has(l.ref_nbr) ? "iw-hit" : ""}"><td class="dim tiny">${esc(l.tran_date)}</td><td class="mono tiny">${esc(l.ref_nbr)}</td><td class="tiny">${esc(l.kind)}${l.released === false ? " (unreleased)" : ""}</td><td class="right num">${Number(l.direction) > 0 ? "+" : "−"}${fmtNum(l.qty)}</td><td class="mono tiny">${esc(l.location || "")}${l.to_location ? " → " + esc(l.to_location) : ""}</td><td class="tiny">${esc(l.created_by || "")}</td><td class="tiny dim">${esc(l.po_receipt || l.pi_ref || l.reason_code || "")}</td></tr>`).join("");
    el().innerHTML = rows ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Date</th><th>Doc</th><th>Kind</th><th class="right">Qty</th><th>Location</th><th>Who</th><th>Ref / reason</th></tr></thead><tbody>${rows}</tbody></table></div>` : "No lines synced for this part yet.";
  } catch (e) { if (el()) el().textContent = "Ledger fetch failed: " + ((e && e.message) || e); }
}

/* ---------------- render ---------------- */

// How fresh the two Acumatica feeds behind this page are. Both are read
// by server functions on a schedule, whether or not anyone has the page
// open; this page re-reads what they stored every 2 minutes.
function _iwAge(iso) { const t = iso ? Date.parse(iso) : NaN; return Number.isFinite(t) ? Math.max(0, Math.round((Date.now() - t) / 60000)) : null; }
function _iwAgeText(m) { return m == null ? "never" : m < 1 ? "just now" : m < 90 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; }
function _iwFeeds() {
  const tx = _iwAge(IW_STATE.heartbeat && IW_STATE.heartbeat.last_ok), loc = _iwAge(IW_STATE.hbLoc && IW_STATE.hbLoc.last_ok);
  const txErr = !!(IW_STATE.heartbeat && /^ERROR /.test(String(IW_STATE.heartbeat.note || "")));
  return { tx, loc, txErr, txStale: tx == null || tx > IW_STALE_TX_MIN, locStale: loc == null || loc > IW_STALE_LOC_MIN };
}
function _iwSyncLine() {
  const hb = IW_STATE.heartbeat, s = IW_STATE.sync || {};
  if (!hb && !s.lastRunAt) return `<span class="text-warn">${(IW_STATE.config && IW_STATE.config.enabled) ? "Sync is on. Waiting for the first run." : "Sync is off. Check the Acumatica feed, then press Sync now to turn it on."}</span>`;
  const f = _iwFeeds();
  const dot = (bad) => `<span style="color:var(${bad ? "--crit" : "--ok"})">●</span>`;
  const progress = !s.backfillDone ? ` · first load in progress${s.backfillNext ? " (through " + esc(s.backfillNext) + ")" : ""}` : "";
  const since = s.flagSince ? ` · documents since ${esc(_iwMd(s.flagSince))}` : "";
  const reading = IW_STATE.syncing ? ` · <span class="text-warn bold">reading Acumatica now…</span>` : "";
  return `<span class="tiny">${dot(f.txStale || f.txErr)} <span class="${f.txStale || f.txErr ? "text-warn bold" : "dim"}" title="Adjustments, transfers and receipts, read from Acumatica (inquiry LM Planner Inventory Transactions) every 5 minutes">Acumatica transactions read ${_iwAgeText(f.tx)}</span>
    <span class="dim">·</span> ${dot(f.locStale)} <span class="${f.locStale ? "text-warn bold" : "dim"}" title="On hand by location, read from Acumatica every 2 minutes. This is what In hold now is built from.">stock by location read ${_iwAgeText(f.loc)}</span>
    <span class="dim">· page updated ${_iwAgeText(_iwAge(IW_STATE.lastLoadAt ? new Date(IW_STATE.lastLoadAt).toISOString() : null))}, again every 2 minutes${progress}${since}</span>${reading}</span>`;
}
function _iwStaleBanner() {
  if (!IW_STATE.heartbeat && !IW_STATE.hbLoc) return "";
  const f = _iwFeeds();
  const bits = [];
  if (f.txErr) bits.push(`The last read of Acumatica transactions failed: ${esc(String(IW_STATE.heartbeat.note).slice(6, 200))}`);
  else if (f.tx != null && f.tx > 30) bits.push(`Acumatica transactions were last read ${_iwAgeText(f.tx)}. New adjustments and hold moves are not showing.`);
  if (f.loc != null && f.loc > 15) bits.push(`Stock by location was last read ${_iwAgeText(f.loc)}. In hold now may be out of date.`);
  if (!bits.length) return "";
  return `<div class="banner warn" style="margin:8px 0"><div class="bold">Not reading from Acumatica</div><div class="tiny" style="margin-top:4px">${bits.join(" ")} Press <strong>Sync now</strong>. If it does not clear, the Acumatica login used by the planner may need resetting.</div></div>`;
}
function _iwSetupHtml() {
  return `<div class="banner warn" style="margin:10px 0">
    <div class="bold">One-time setup needed</div>
    <div class="tiny" style="margin-top:4px">${IW_STATE.setupMissing ? "The watch tables are not in the database yet." : esc(IW_STATE.error || "")}
    Run <span class="mono">sql/inv-watch.sql</span> in the Supabase SQL editor, press <strong>Check Acumatica feed</strong> to confirm the field names, then <strong>Sync now</strong>.</div></div>`;
}
function _iwPill(s) { return `<span class="pill ${s.cls}" style="font-size:9px;white-space:nowrap">${esc(s.label)}</span>`; }
const IW_CHECK_NAMES = { posted_twice: "Posted twice", counted_on_top: "Counted on top", swapped: "Mixed up", hold_found: "Found, still in hold", two_locations: "Same stock, two locations", removed: "Removed, nothing behind it", total_off: "Total does not fit" };
function _iwShows(f) { return InvWatch.countOf(f).rows.map(r => `<span class="mono">${esc(r.location)}</span> shows <strong>${fmtNum(r.system)}</strong>`).join("<br>"); }
function _iwOpenCount(key) {
  const f = (IW_STATE.flags || []).find(x => x.key === key);
  if (!f) return;
  const p = _iwPartMap().get(f.pn) || {}, k = InvWatch.countOf(f);
  if (f.desc == null) f.desc = p.desc || "";
  IW_STATE.drawer = { type: "count", id: key, keys: [key] };
  const closed = f.status === "closed";
  openDrawer(`
    <div class="drawer-head"><div class="title-block">
      <div class="pre">${esc(IW_CHECK_NAMES[k.check] || "Please count")}</div>
      <div class="title">${esc(f.pn)}</div>
      <div class="sub">${esc(p.desc || "")}</div>
    </div><button class="drawer-x" data-close>×</button></div>
    <div class="drawer-body">
      <div class="dr-section">What the system shows</div>
      <div>${_iwShows(f)}</div>
      <div class="dr-section">What happened</div>
      <div class="tiny">${esc(k.happened || "")}</div>
      <div class="tiny dim" style="margin-top:6px">${_iwFlagStatus(f)}</div>
      ${closed ? `<div class="dr-section">Closed</div><div class="tiny">${esc(f.closed_how === "fixed" ? `Fixed by ${f.fixed_how || "a later document"}` : "Closed by hand")}${f.reason ? ` · their count: ${esc(f.reason)}` : ""}</div>
        <button class="btn" style="margin-top:8px" onclick="_iwReopen('${esc(key)}')">Reopen</button>` : `
      <div class="dr-section">Their count</div>
      <textarea class="input" id="iw-reason" rows="2" style="width:100%" placeholder="What inventory counted at each location">${esc(f.reason || "")}</textarea>
      <div class="row gap-sm" style="margin-top:8px">
        <button class="btn primary" onclick="_iwAnswer()">Save count</button>
        ${f.reason ? `<button class="btn" title="The count matches the system, so nothing needs to change in Acumatica" onclick="_iwClose()">Close: nothing to fix</button>` : ""}
        <button class="btn" onclick="_iwDraftFlag('${esc(key)}'${f.emailed_at ? ", true" : ""})">${f.emailed_at ? "Email again" : "Email this one now"}</button>
      </div>
      <div class="dim tiny" style="margin-top:6px">Saving a count changes nothing in Acumatica. This closes by itself when an adjustment or transfer there fixes the balance.</div>`}
      <div class="dr-section">Ledger (last 60 lines)</div>
      <div id="iw-ledger" class="dim tiny">Loading…</div>
    </div>`, { wide: true });
  _iwLoadLedger(f.pn, k.refs || [f.ref_nbr]);
}
// The count sheet, for the printer (or Save as PDF). Same columns as the
// PDF that goes with the email: no expected count.
function _iwPrintSheet() {
  const dg = IW_STATE.digest, items = (dg && dg.sheet) || [];
  if (!items.length) { showToast("Nothing to count right now.", "warn", "Count sheet"); return; }
  const area = (l) => { const m = String(l).match(/^([A-Z]{1,4})\d{4}/) || String(l).match(/^(ALT|BB|SP|LM)/); return m ? m[1] : "Other"; };
  const by = {};
  for (const it of items) for (const r of it.rows) (by[area(r.location)] = by[area(r.location)] || []).push([r, it]);
  const names = Object.keys(by).sort((a, b) => (a === "Other") - (b === "Other") || (a < b ? -1 : 1));
  const html = names.map(a => `<h2>${esc(a)} locations</h2><table><thead><tr><th>Item</th><th>Location</th><th>Part</th><th>Description</th><th>System</th><th>Counted</th><th>What to check</th></tr></thead><tbody>${by[a].sort((x, y) => x[0].location < y[0].location ? -1 : x[0].location > y[0].location ? 1 : x[1].n - y[1].n).map(([r, it]) => `<tr><td class="c b">${it.n}</td><td class="b">${esc(r.location)}</td><td class="b">${esc(it.pn)}</td><td>${esc(it.desc || "")}</td><td class="c b">${fmtNum(r.system)}</td><td class="box"></td><td>${esc(r.check || "")}${it.asked ? ` Asked before, on ${esc(it.asked)}.` : ""}</td></tr>`).join("")}</tbody></table>`).join("");
  const w = window.open("", "_blank");
  if (!w) { showToast("The browser blocked the new window. Allow pop-ups for the planner.", "warn", "Count sheet"); return; }
  w.document.write(`<!doctype html><title>Landmaster Inventory Check Sheet ${esc(dg.date || "")}</title><style>@page{size:landscape;margin:.5in}body{font:11pt Arial,sans-serif;color:#000}h1{font-size:18pt;margin:0;color:#1F3A5F}h2{font-size:13pt;margin:14px 0 4px;color:#1F3A5F;break-after:avoid}table{width:100%;border-collapse:collapse}tr{break-inside:avoid}th{background:#1F3A5F;color:#fff;text-align:left;font-size:10pt;-webkit-print-color-adjust:exact;print-color-adjust:exact}th,td{border:1px solid #9AA7B5;padding:7px 6px}.c{text-align:center}.b{font-weight:bold}.box{border:2px solid #000;width:1.1in}.n{border-bottom:1px solid #9AA7B5;height:26px}</style><h1>Landmaster Inventory Check Sheet</h1><p>${esc(_iwMd(dg.date))}. Item numbers match the email. If a location is empty, write 0.</p><p>Counted by: ______________________________ &nbsp; Date: ____________________</p>${html}<h2>Notes</h2><div class="n"></div><div class="n"></div><div class="n"></div>`);
  w.document.close(); w.focus(); setTimeout(() => w.print(), 300);
}
function renderInvWatch() {
  const main = document.getElementById("main");
  if (!main) return;
  if (IW_STATE.flags === null && !IW_STATE.loading) _iwRouteEnter();
  const ready = IW_STATE.flags !== null;
  const b = ready ? _iwBuild() : { risks: [], counts: [], closed: [] };
  const c = _iwContacts(), dg = IW_STATE.digest;
  const need = b.risks.filter(r => r.rank <= 1);
  const waiting = b.counts.filter(f => !String(f.reason || "").trim()), answered = b.counts.filter(f => String(f.reason || "").trim());
  const inEmail = new Set(((dg && dg.lines) || []).flatMap(l => l.keys || []));
  const mCount = (f) => _iwMatches(`${f.pn} ${f.desc || ""} ${f.ref_nbr} ${f.location}`), mRisk = (r) => _iwMatches(`${r.pn} ${r.desc} ${r.lastRef}`);
  const tab = (id, label, n) => `<button class="btn sm ${IW_STATE.view === id ? "primary" : "ghost"}" onclick="_iwSetView('${id}')">${label} (${n})</button>`;
  const none = (t) => `<div class="dim tiny" style="padding:10px 2px">${t}</div>`;
  const what = (f) => { const k = InvWatch.countOf(f); return `<strong>${esc(IW_CHECK_NAMES[k.check] || "")}</strong><div class="dim">${esc(k.happened || "")}</div>`; };
  const part = (pn, d) => `<td class="mono">${esc(pn)}<div class="dim tiny iw-desc">${esc(d || "")}</div></td>`;
  const countRows = (list, last) => list.map(f => `<tr style="cursor:pointer" onclick="_iwOpenCount('${esc(f.key)}')">${part(f.pn, f.desc)}<td class="tiny" style="white-space:nowrap">${_iwShows(f)}</td><td class="tiny" style="min-width:320px">${what(f)}</td>${last(f)}</tr>`).join("");
  const table = (heads, rows) => `<div class="tbl-wrap"><table class="tbl iw-table"><thead><tr>${heads.map(h => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></div>`;

  let body = "";
  if (ready && IW_STATE.view === "closed") {
    const list = b.closed.filter(mCount);
    for (const f of list) if (f.desc == null) f.desc = (b.parts.get(f.pn) || {}).desc || "";
    body = list.length ? table(["Part", "System showed", "What happened", "Closed"], countRows(list, f => `<td class="tiny">${esc(_iwMd(f.closed_at))}<div class="dim">${esc(f.closed_how === "fixed" ? f.fixed_how || "fixed" : "by hand")}${f.reason ? ` · counted ${esc(f.reason)}` : ""}</div></td>`)) : none("Nothing closed in the last 30 days.");
  } else if (ready) {
    const n1 = need.filter(mRisk), n2 = waiting.filter(mCount), n3 = answered.filter(mCount);
    body = `
      ${IW_STATE.stuckError ? `<div class="banner warn tiny" style="margin:8px 0">Stock in hold could not be read: ${esc(IW_STATE.stuckError)}</div>` : ""}
      <h3 class="iw-h">Needed on the line <span class="dim">(${need.length})</span></h3>
      <div class="dim tiny">Out, or 5 workdays of use or less, while pieces sit where they cannot be used.</div>
      ${n1.length ? table(["Part", "Available", "Days left", "Not usable", "Where it is", "Next PO", "Asked", ""], n1.map(r => `<tr class="${r.level === "out" ? "iw-out" : "iw-due"}" style="cursor:pointer" onclick="_iwOpenPart('${esc(r.pn)}')">${part(r.pn, r.desc)}<td class="num ${r.avail <= 0 ? "text-crit bold" : ""}">${fmtNum(r.avail)}</td><td class="num">${esc(_iwCoverText(r))}</td><td class="num bold">${fmtNum(r.stuck)}</td><td class="tiny">${r.inHold ? `in hold${r.lastRef ? ` since ${esc(_iwMd(r.lastDate))} <span class="mono dim">${esc(r.lastRef)}</span>` : ""}` : "not in a usable location"}</td><td class="tiny">${_iwPoText(r.nextPo)}</td><td>${_iwPill(r.standing)}</td><td><button class="btn xs" onclick="event.stopPropagation();_iwDraftRisk('${esc(r.pn)}')">Email</button></td></tr>`).join("")) : none("Nothing the line needs is stuck.")}
      <h3 class="iw-h">Please count <span class="dim">(${waiting.length})</span></h3>
      <div class="dim tiny">Balances that look wrong. The ones marked "in the next email" go out first, ${InvWatch.DEFAULTS.countCheck.maxItems} at a time.</div>
      ${n2.length ? table(["Part", "Count", "Why", "Asked"], countRows(n2, f => `<td>${f.emailed_at ? _iwPill(_iwStanding([f], b.today, b.cfg)) : ""}${inEmail.has(f.key) ? ` <span class="pill ok" style="font-size:9px;white-space:nowrap">in the next email</span>` : ""}</td>`)) : none("Nothing to count.")}
      ${answered.length ? `<h3 class="iw-h">Counted, not fixed in Acumatica <span class="dim">(${answered.length})</span></h3><div class="dim tiny">Each one closes by itself when an adjustment or transfer fixes the balance.</div>${n3.length ? table(["Part", "System shows", "Why it was asked", "Their count"], countRows(n3, f => `<td class="bold">${esc(f.reason)}<div class="dim tiny">${esc(_iwMd(f.answered_at))} ${esc(f.answered_by || "")}</div></td>`)) : none("No match.")}` : ""}`;
  }

  main.innerHTML = `
    <style>
      .iw-bar { display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin:10px 0 8px; }
      .iw-h { margin:20px 0 2px; font-size:16px; }
      .iw-desc { max-width:240px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .iw-table td { vertical-align:top; white-space:normal; }
      tr.iw-out td:first-child { box-shadow: inset 4px 0 0 var(--crit,#dc2626); }
      tr.iw-due td:first-child { box-shadow: inset 3px 0 0 var(--warn,#d97706); }
      tr.iw-hit td { background: color-mix(in srgb, var(--warn,#d97706) 14%, transparent); }
    </style>
    <div class="page" data-page="inv-watch">
      <div class="page-head">
        <div>
          <div class="page-title">Count Checks</div>
          <div class="page-sub">What the line needs that is stuck, and which locations inventory should count. The same two lists as the inventory email.</div>
        </div>
        <div class="page-actions">
          <button class="btn primary" onclick="_iwDraftDigest()">Draft the email${dg && dg.count ? ` (${dg.count})` : ""}</button>
          <button class="btn" onclick="_iwPrintSheet()">Print count sheet</button>
          <button class="btn" onclick="_iwRunNow()">Sync now</button>
        </div>
      </div>
      <div class="tiny" style="margin:2px 0 6px">${_iwSyncLine()}</div>
      ${IW_STATE.error ? _iwSetupHtml() : _iwStaleBanner()}
      ${!ready ? `<div class="empty tiny muted">Loading…</div>` : `
      <div class="iw-bar">
        ${tab("open", "Open", need.length + b.counts.length)}${tab("closed", "Closed 30d", b.closed.length)}
        <input class="input" placeholder="Part, document or location" value="${esc(IW_STATE.search)}" onchange="_iwSetSearch(this.value)" style="max-width:220px">
        <span class="flex-1"></span>
        <span class="muted tiny">Send to</span><input class="input" style="width:230px" placeholder="inventory@…" value="${esc(c.to.join(", "))}" onchange="_iwSetContacts('to', this.value)">
        <span class="muted tiny">CC</span><input class="input" style="width:170px" value="${esc(c.cc.join(", "))}" onchange="_iwSetContacts('cc', this.value)">
      </div>
      ${body}`}
    </div>`;
}

if (typeof window !== "undefined") {
  Object.assign(window, { _iwOpenPart, _iwOpenCount, _iwPrintSheet, _iwDraftRisk, _iwDraftFlag, _iwDraftDigest, _iwAnswer, _iwClose, _iwReopen, _iwRunNow, _iwProbe, _iwReload, _iwSetView, _iwSetSearch, _iwSetContacts, _iwGoToPart, _iwHoldPill });
  if (!window.__iwHoldTimer) {
    const holdTick = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (Date.now() - IW_HOLD.at >= IW_HOLD_REFRESH_MS) _iwLoadHold();
    };
    window.__iwHoldTimer = setInterval(holdTick, 30000);
    setTimeout(holdTick, 3000);
  }
  if (!window.__iwTimer) {
    window.__iwTimer = setInterval(_iwTick, 60000);
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", _iwTick);
  }
}
if (typeof registerRoute === "function") registerRoute("inv-watch", renderInvWatch);
