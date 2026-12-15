/* =====================================================
   29-page-inv-watch.js -- ADJUSTMENTS & HOLDS.

   Sidebar: STOCK > Adjustments & Holds (takes the Inventory
   Reconciliation nav slot; js/26 is still loaded and untouched because
   the Backup Buy Queue, the part drawer and "Flag for count" all call
   into it. Its page is one click away: "Count ledger" in this header).

   WHAT THIS PAGE IS FOR
   Not running out of a part because of a transfer or an adjustment.
     1. IN HOLD NOW -- every part with pieces sitting in hold (or
        anywhere else that is not a usable location), worst first: the
        ones the line is out of, then the ones within days of it, then
        under lead time, then the rest. Built from what is physically in
        the warehouse vs what is in usable locations right now, so it
        does not depend on how far back the transaction history goes.
     2. ADJUSTED IN, NOT COUNTED -- stock the planner is counting on that
        only exists because of an adjustment.
     3. DOCUMENTS -- every adjustment and hold move since the list start
        (config.flagStart), one row per document, until inventory says
        why AND Acumatica shows the fix.

   ISOLATION CONTRACT
     * READS inv_watch_flags, inv_watch_stuck (view), inv_transactions,
       inv_watch_state, sync_heartbeats (its own row and acumatica-sync's,
       to show how fresh both Acumatica feeds are), DB.parts,
       DB.partLocations and open PO lines (_buildOpenPOLineIndex,
       read-only) for the "next PO" column.
     * WRITES only through /.netlify/functions/inv-watch-write, plus the
       send-to addresses in DB.settings.invWatch.
     * Never calls partsWithStatus / queueParts. Never writes on-hand.
     * Deleting this file (and its nav button) leaves every other tab
       byte-identical.
   ===================================================== */

const IW_STATE = {
  flags: null, stuck: [], stuckError: null, digest: null, hbLoc: null, syncing: 0, _sentinels: 0, _stuckRetry: 0,
  loading: false, error: null, setupMissing: false,
  view: "risk",              // risk | docs | adjin | closed
  filter: "open",            // documents: open | notsent | followup | answered | all
  search: "", scope: "all",
  sel: null,                 // { parts: Set(pn), docs: Set(doc id), flags: Set(flag key) } -- "Draft selected"
  _shown: { parts: [], docs: [], flags: [] },   // in hold now: all | now (out or within 5 days) | short (under lead time)
  heartbeat: null, sync: null, config: null,
  summary: null, summaryOpen: false, summaryLoading: false,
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
  const title = `${fmtNum(t.q)} on hand ${t.inHold ? "in hold" : "in no usable location"}${since}. Not counted as available. Click to open it on Adjustments & Holds.`;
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
  IW_STATE.view = "risk"; IW_STATE.scope = "all"; IW_STATE.search = "";
  navigate("inv-watch");
  let tries = 0;
  const open = () => { if (IW_STATE.flags !== null && !IW_STATE.loading) _iwOpenPart(pn); else if (++tries < 40) setTimeout(open, 250); };
  setTimeout(open, 50);
}

/* ---------------- data ---------------- */

async function _iwLoad() {
  if (IW_STATE.loading) return;
  if (typeof _supa === "undefined" || !_supa) { IW_STATE.flags = IW_STATE.flags || []; return; }
  IW_STATE.loading = true; IW_STATE.error = null;
  try {
    const since = new Date(Date.now() - 30 * 86400000).toISOString();
    const [open, closed, hb, st, stuck, sy] = await Promise.all([
      _supa.from("inv_watch_flags").select("*").neq("status", "closed").order("tran_date", { ascending: false }).limit(3000),
      _supa.from("inv_watch_flags").select("*").eq("status", "closed").neq("closed_how", "withdrawn").gte("closed_at", since).order("closed_at", { ascending: false }).limit(500),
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
function _iwReload() { IW_STATE.flags = null; IW_STATE.summary = null; IW_STATE._supaWait = 0; _iwRouteEnter(); refresh(); }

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

  // 2. Adjusted in, not counted.
  const adjIn = open.filter(f => f.type === "ADJ_IN" && !f.fixed_at).map(f => {
    const p = parts.get(f.pn) || {};
    const lead = Math.round((Number(p.ltWeeks) || 0) * 5);
    const without = InvWatch.coverWithout(p, f.qty);
    return Object.assign({}, f, { desc: p.desc || "", avail: p.onHand == null ? null : Number(p.onHand), cover: cover(f.pn), without, lead, nextPo: _iwNextPo(f.pn, poIdx, today),
      thin: without != null && without <= Math.max(lead, 10), followUpDue: InvWatch.needsFollowUp(f, today, cfg) });
  }).sort((a, b) => ((a.without == null ? 1e9 : a.without) - (b.without == null ? 1e9 : b.without)) || ((Number(b.value) || 0) - (Number(a.value) || 0)));

  // 3. Documents.
  const docs = InvWatch.groupDocs(open).map(d => {
    const covers = d.flags.map(f => cover(f.pn)).filter(v => v != null);
    return Object.assign(d, { minCover: covers.length ? Math.min.apply(null, covers) : null, standing: _iwStanding(d.flags, today, cfg), daysOpen: InvWatch.daysOpen({ tran_date: d.tran_date }, today) });
  }).sort((a, b) => ((a.minCover == null ? 1e9 : a.minCover) - (b.minCover == null ? 1e9 : b.minCover)) || (b.value - a.value));
  const closed = flags.filter(f => f.status === "closed");
  return { today, cfg, parts, risks, adjIn, docs, closed, open, stuckUsd, stuckParts };
}
function _iwMatches(text) {
  const q = String(IW_STATE.search || "").toLowerCase().trim();
  return !q || String(text || "").toLowerCase().includes(q);
}
function _iwDocVisible(d) {
  const f = IW_STATE.filter;
  if (f === "notsent" && !d.notEmailed) return false;
  if (f === "followup" && !d.standing.followUp) return false;
  if (f === "answered" && !(d.standing.reasons > 0)) return false;
  return _iwMatches(`${d.ref_nbr} ${d.created_by} ${d.to} ${d.flags.map(x => x.pn).join(" ")}`);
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
async function _iwDraftDoc(id, followUp) {
  const d = _iwBuild().docs.find(x => x.id === id);
  if (!d) { showToast("Document not found. Reload the page.", "warn"); return; }
  const live = d.flags.filter(f => f.status !== "closed");
  const e = InvWatch.emailForDoc(d, { flags: live, followUp: !!followUp });
  const c = _iwMail(e);
  await _iwMarkSent(live, !!followUp, _iwRecordWrite(e, [_iwLineFor(live, { ref_nbr: d.ref_nbr, pn: live.length === 1 ? live[0].pn : null })], "single", c));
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

/* ---------------- draft selected ---------------- */

const IW_SEL_MAX = 50;      // a longer email is hard to answer by number
function _iwSel() { if (!IW_STATE.sel) IW_STATE.sel = { parts: new Set(), docs: new Set(), flags: new Set() }; return IW_STATE.sel; }
function _iwSelCount() { const s = _iwSel(); return s.parts.size + s.docs.size + s.flags.size; }
function _iwSelBarHtml() {
  const s = _iwSel(), n = _iwSelCount();
  if (!n) return "";
  const pl = (k, one, many) => k ? `${k} ${k === 1 ? one : many}` : "";
  const bits = [pl(s.parts.size, "part in hold", "parts in hold"), pl(s.docs.size, "document", "documents"), pl(s.flags.size, "adjust-in", "adjust-ins")].filter(Boolean).join(", ");
  return `<span class="bold">${n} selected</span><span class="dim tiny">${esc(bits)} · ticks stay as you switch tabs, so one email can hold all three</span><span class="flex-1"></span>
    <button class="btn primary sm" onclick="_iwDraftSelected()">Draft selected (${n})</button><button class="btn ghost sm" onclick="_iwClearSel()">Clear</button>`;
}
function _iwPaintSel() {
  const el = typeof document !== "undefined" && document.getElementById("iw-selbar");
  if (!el) return;
  el.innerHTML = _iwSelBarHtml();
  el.style.display = _iwSelCount() ? "" : "none";
  for (const k of ["parts", "docs", "flags"]) {
    const all = document.querySelector(`input[data-iw-all="${k}"]`);
    if (all) { const shown = (IW_STATE._shown[k] || []); all.checked = shown.length > 0 && shown.every(id => _iwSel()[k].has(id)); }
  }
}
function _iwToggleSel(kind, id, on) {
  const set = _iwSel()[kind];
  if (!set) return;
  if (on && !set.has(id)) {
    if (_iwSelCount() >= IW_SEL_MAX) { showToast(`${IW_SEL_MAX} is the most one email holds. Draft these first.`, "warn", "Draft selected"); refresh(); return; }
    set.add(id);
  } else if (!on) set.delete(id);
  _iwPaintSel();
}
function _iwSelAll(kind, on) {
  const set = _iwSel()[kind], shown = IW_STATE._shown[kind] || [];
  if (!set) return;
  if (!on) { for (const id of shown) set.delete(id); refresh(); return; }
  let added = 0, capped = false;
  for (const id of shown) {
    if (set.has(id)) continue;
    if (_iwSelCount() >= IW_SEL_MAX) { capped = true; break; }
    set.add(id); added++;
  }
  if (capped) showToast(`Selected the first ${added} shown. ${IW_SEL_MAX} is the most one email holds.`, "warn", "Draft selected", 8000);
  refresh();
}
function _iwClearSel(silent) { IW_STATE.sel = null; if (!silent) refresh(); }
function _iwCk(kind, id) {
  return `<td class="iw-ck" onclick="event.stopPropagation()"><input type="checkbox" data-k="${kind}" data-id="${esc(id)}" ${_iwSel()[kind].has(id) ? "checked" : ""} onchange="_iwToggleSel(this.dataset.k, this.dataset.id, this.checked)"></td>`;
}
function _iwCkHead(kind) {
  const shown = IW_STATE._shown[kind] || [];
  const all = shown.length > 0 && shown.every(id => _iwSel()[kind].has(id));
  return `<th class="iw-ck"><input type="checkbox" title="Select all shown (up to ${IW_SEL_MAX})" data-iw-all="${kind}" ${all ? "checked" : ""} onchange="_iwSelAll('${kind}', this.checked)"></th>`;
}
// One numbered email for everything ticked, in every tab.
async function _iwDraftSelected() {
  const s = _iwSel(), b = _iwBuild();
  const cov = (pn) => { const p = b.parts.get(pn); const d = p ? Number(p.daily) : 0; return (p && d > 0) ? Math.max(0, Number(p.onHand) || 0) / d : 1e9; };
  const parts = b.risks.filter(r => s.parts.has(r.pn)).map(r => Object.assign({}, r, { action: r.flags.length && r.flags.every(f => f.emailed_at) ? "followup" : "emailed" }));
  const docs = b.docs.filter(d => s.docs.has(d.id)).map(d => ({ doc: d, flags: d.flags.filter(f => f.status !== "closed").sort((a, c) => (cov(a.pn) - cov(c.pn)) || ((Number(c.value) || 0) - (Number(a.value) || 0))) })).filter(it => it.flags.length);
  const flags = b.adjIn.filter(f => s.flags.has(f.key));
  if (!parts.length && !docs.length && !flags.length) { showToast("Nothing ticked is still open. Reload the page.", "warn", "Draft selected"); _iwClearSel(); return; }
  const e = InvWatch.buildSelection({ parts, docs, flags }, { now: new Date() });
  const c = _iwMail(e);
  try {
    // Parts nobody has asked about yet start being tracked now.
    const untracked = parts.filter(r => !r.flags.length);
    const newKeys = {};
    if (untracked.length) {
      const res = await _iwPost(untracked.map(r => ({ op: "askStuck", pn: r.pn, by: _iwBy() })));
      (res.results || []).forEach((x, i) => { if (x && x.key) newKeys[untracked[i].pn] = x.key; });
    }
    const lines = e.lines.map(l => (l.section === "parts" && !l.keys.length && newKeys[l.pn])
      ? Object.assign({}, l, { keys: [newKeys[l.pn]], key: newKeys[l.pn], items: [{ key: newKeys[l.pn], pn: l.pn }] }) : l);
    const asked = parts.filter(r => r.flags.length).flatMap(r => r.flags).concat(docs.flatMap(it => it.flags), flags);
    const writes = _iwSentWrites(asked, true);
    writes.push(_iwRecordWrite(e, lines, "selection", c));
    await _iwPost(writes);
    _iwClearSel(true);
    await _iwAfterWrite(`Drafted ${e.count} item${e.count === 1 ? "" : "s"} in one email. Each is marked as asked.`);
  } catch (err) { showToast(`Drafted, but could not mark everything as asked: ${err.message}`, "warn", "Draft selected", 9000); }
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
function _iwSetFilter(v) { IW_STATE.filter = v; refresh(); }
function _iwSetSearch(v) { IW_STATE.search = String(v || ""); refresh(); }
function _iwSetScope(v) { IW_STATE.scope = v; IW_STATE.view = "risk"; refresh(); }

/* ---------------- by person (last 7 days) ---------------- */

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
function _iwDraftSummary() {
  const b = _iwBuild(), s = IW_STATE.summary || { users: [] };
  const out = b.risks.filter(r => r.level === "out").length, soon = b.risks.filter(r => r.level === "urgent").length;
  const lines = [InvWatch.greeting(new Date()), "", `Inventory adjustments and hold moves, last 7 days.`, "",
    `${out} part${out === 1 ? "" : "s"} at 0 available with stock in hold, ${soon} more running out this week. ${b.docs.length} document${b.docs.length === 1 ? "" : "s"} still waiting on a reason. ${fmtMoney(b.stuckUsd)} on hand is not in a usable location.`, ""];
  for (const u of s.users) lines.push(`- ${u.user}: ${u.adjIn} adjusted in (${fmtMoney(u.adjInUsd)}), ${u.adjOut} adjusted out (${fmtMoney(u.adjOutUsd)}), ${u.hold} moved to hold (${fmtMoney(u.holdUsd)})${u.lines ? `, ${u.noReason} of ${u.lines} adjustments with no description` : ""}`);
  lines.push("", "Thank you,");
  _openMailDraft(`Inventory adjustments and hold moves - week ending ${new Date().getMonth() + 1}/${new Date().getDate()}`, lines.join("\n"), { to: [], cc: [] });
}

/* ---------------- drawers ---------------- */

function _iwWhat(f) {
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
function _iwOpenDoc(id) {
  const b = _iwBuild();
  const d = b.docs.find(x => x.id === id);
  if (!d) return;
  const live = d.flags.filter(f => f.status !== "closed");
  IW_STATE.drawer = { type: "doc", id, keys: live.map(f => f.key) };
  const email = InvWatch.emailForDoc(d, { flags: live });
  const cov = (pn) => { const p = b.parts.get(pn); const dd = p ? Number(p.daily) : 0; return (p && dd > 0) ? Math.max(0, Number(p.onHand) || 0) / dd : null; };
  const rows = d.flags.slice().sort((a, c) => ((cov(a.pn) == null ? 1e9 : cov(a.pn)) - (cov(c.pn) == null ? 1e9 : cov(c.pn))) || ((Number(c.value) || 0) - (Number(a.value) || 0)));
  openDrawer(`
    <div class="drawer-head">
      <div class="title-block">
        <div class="pre">${d.kind === "hold" ? "Moved to hold" : "Adjustment"} · ${esc(_iwMd(d.tran_date))} · ${esc(d.created_by || "unknown")}</div>
        <div class="title">${esc(d.ref_nbr)}</div>
        <div class="sub">${d.parts} part${d.parts === 1 ? "" : "s"} · ${fmtNum(d.pieces)} pieces · ${fmtMoney(d.value)}</div>
      </div>
      <button class="drawer-x" data-close>×</button>
    </div>
    <div class="drawer-body">
      <div class="dr-section">Parts on this document</div>
      <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Part</th><th>What</th><th class="right">$</th><th class="right" title="Available ÷ use per workday">Cover (d)</th><th>Status</th></tr></thead><tbody>
        ${rows.map(f => { const c = cov(f.pn); const p = b.parts.get(f.pn) || {}; return `<tr style="cursor:pointer" onclick="_iwOpenPart('${esc(f.pn)}')"><td class="mono">${esc(f.pn)}<div class="dim tiny" style="max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(p.desc || "")}</div></td><td class="tiny">${_iwWhat(f)}</td><td class="right num">${fmtMoney(f.value)}</td><td class="right num ${c != null && c <= 5 ? "text-crit bold" : ""}">${c == null ? "—" : fmtNum(c, 1)}</td><td class="tiny">${_iwFlagStatus(f)}${f.reason ? `<div class="dim">${esc(f.reason)}</div>` : ""}</td></tr>`; }).join("")}
      </tbody></table></div>
      ${_iwAnswerBlock(live, email.body, `_iwDraftDoc('${esc(id)}')`, `_iwDraftDoc('${esc(id)}', true)`)}
    </div>`, { wide: true });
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
function _iwRiskRows(list) {
  return list.map(r => `
    <tr class="${r.level === "out" ? "iw-out" : r.level === "urgent" ? "iw-due" : r.level === "short" ? "iw-short" : ""}" style="cursor:pointer" onclick="_iwOpenPart('${esc(r.pn)}')">
      ${_iwCk("parts", r.pn)}
      <td class="mono">${esc(r.pn)}<div class="dim tiny" style="max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(r.desc)}">${esc(r.desc)}</div></td>
      <td class="right num ${r.avail <= 0 ? "text-crit bold" : ""}">${fmtNum(r.avail)}</td>
      <td class="right num">${fmtNum(r.daily, 1)}</td>
      <td class="right num ${r.rank <= 1 ? "text-crit bold" : r.rank === 2 ? "text-warn" : ""}">${esc(_iwCoverText(r))}</td>
      <td class="right tiny">${_iwPoText(r.nextPo)}</td>
      <td class="right num">${r.leadDays ? fmtNum(r.leadDays / 5, 1) + " wk" : "—"}</td>
      <td class="right num bold">${fmtNum(r.stuck)}<div class="dim tiny">${fmtMoney(r.value)}${r.pct != null ? ` · ${Math.round(r.pct * 100)}% of on hand` : ""}</div></td>
      <td class="right num text-ok">${r.coverIfReleased == null ? "—" : fmtNum(r.coverIfReleased, 1) + " d"}</td>
      <td class="tiny">${r.inHold ? `in hold${r.lastRef ? ` since ${esc(_iwMd(r.lastDate))}<div class="dim"><span class="mono">${esc(r.lastRef)}</span> · ${esc(r.createdBy || "unknown")}</div>` : ""}` : `not in a usable location${r.lastRef ? `<div class="dim">last hold move ${esc(_iwMd(r.lastDate))} <span class="mono">${esc(r.lastRef)}</span></div>` : ""}`}</td>
      <td>${_iwPill(r.standing)}</td>
      <td style="white-space:nowrap"><button class="btn xs" onclick="event.stopPropagation();_iwDraftRisk('${esc(r.pn)}')">${r.standing.sent ? "Draft follow-up" : "Draft email"}</button></td>
    </tr>`).join("");
}
function renderInvWatch() {
  const main = document.getElementById("main");
  if (!main) return;
  if (IW_STATE.flags === null && !IW_STATE.loading) _iwRouteEnter();
  const ready = IW_STATE.flags !== null && !IW_STATE.loading;
  const b = ready ? _iwBuild() : { risks: [], adjIn: [], docs: [], closed: [], open: [], stuckUsd: 0, stuckParts: 0 };
  const c = _iwContacts();
  const inScope = (r) => IW_STATE.scope === "now" ? r.rank <= 1 : IW_STATE.scope === "short" ? r.rank === 2 : true;
  const held = b.risks.filter(r => inScope(r) && _iwMatches(`${r.pn} ${r.desc} ${r.lastRef} ${r.createdBy} ${r.supplier}`));
  const scopeChip = (id, label, n) => `<button class="btn xs ${IW_STATE.scope === id ? "primary" : "ghost"}" onclick="_iwSetScope('${id}')">${label} (${n})</button>`;
  const nOut = b.risks.filter(r => r.level === "out").length, nSoon = b.risks.filter(r => r.level === "urgent").length, nShort = b.risks.filter(r => r.level === "short").length;
  const docsVisible = b.docs.filter(_iwDocVisible);
  const noReasonDocs = b.docs.filter(d => d.noReason > 0).length;
  const adjVisible = b.adjIn.filter(f => _iwMatches(`${f.pn} ${f.desc} ${f.ref_nbr} ${f.created_by} ${f.location}`));
  const thinAdj = b.adjIn.filter(f => f.thin).length;
  const dg = IW_STATE.digest;
  const tab = (id, label, n, hot) => `<button class="btn sm ${IW_STATE.view === id ? "primary" : "ghost"}" onclick="_iwSetView('${id}')">${label}${n == null ? "" : ` <span class="${hot && n ? "text-crit bold" : ""}">(${n})</span>`}</button>`;
  const chip = (id, label, n) => `<button class="btn xs ${IW_STATE.filter === id ? "primary" : "ghost"}" onclick="_iwSetFilter('${id}')">${label}${n == null ? "" : ` (${n})`}</button>`;
  IW_STATE._shown = { parts: held.map(r => r.pn), docs: docsVisible.map(d => d.id), flags: adjVisible.map(f => f.key) };
  const riskHead = `<thead><tr>${_iwCkHead("parts")}<th>Part</th><th class="right">Available</th><th class="right" title="Use per workday">Use / day</th><th class="right" title="Available ÷ use per workday. Open POs are not counted: see the next column.">Days left</th><th class="right" title="The next open PO line for this part">Next PO</th><th class="right">Lead time</th><th class="right" title="On hand in the warehouse but in no usable location">Stuck</th><th class="right" title="Days of use if the stuck stock were usable">If released</th><th>Where it is</th><th>Asked</th><th></th></tr></thead>`;

  let body = "";
  if (ready && IW_STATE.view === "risk") {
    body = `
      ${IW_STATE.stuckError ? `<div class="banner warn tiny" style="margin:8px 0">Stuck stock could not be read: ${esc(IW_STATE.stuckError)}</div>` : ""}
      <div class="iw-bar" style="margin-top:0">${scopeChip("all", "Everything in hold", b.risks.length)}${scopeChip("now", "Out or 5 days or less", nOut + nSoon)}${scopeChip("short", "Under lead time", nShort)}<span class="dim tiny">Worst first: out, then days left, then dollars.</span></div>
      ${held.length === 0 ? `<div class="empty"><div class="empty-title muted">${b.risks.length === 0 ? "Nothing is sitting in hold" : "Nothing here"}</div><div class="empty-msg">${b.risks.length === 0 ? "Every piece on hand is in a usable location." : "No part matches."}</div></div>`
        : `<div class="tbl-wrap"><table class="tbl iw-table">${riskHead}<tbody>${_iwRiskRows(held)}</tbody></table></div>`}
      <div class="dim tiny" style="margin-top:8px">Stuck = on hand in the warehouse minus what is in usable locations, from the inventory sync. Days left = available ÷ use per workday, before any open PO. This page never writes on-hand.</div>`;
  } else if (ready && IW_STATE.view === "adjin") {
    body = adjVisible.length === 0 ? `<div class="empty"><div class="empty-title muted">Nothing here</div><div class="empty-msg">No adjust-in is waiting on a count.</div></div>` : `
      <div class="dim tiny" style="margin:2px 0 6px">The planner is counting on these pieces. If they are not really there, the part runs out sooner than it shows. A count settles it.</div>
      <div class="tbl-wrap"><table class="tbl iw-table"><thead><tr>${_iwCkHead("flags")}<th>Part</th><th>Adjusted in</th><th class="right">Available</th><th class="right" title="Workdays of cover as the planner sees it">Cover now (d)</th><th class="right" title="Workdays of cover if the adjusted-in pieces are not there">If not real (d)</th><th class="right">Lead time</th><th>Asked</th><th></th></tr></thead><tbody>
      ${adjVisible.map(f => `<tr class="${f.thin ? "iw-due" : ""}" style="cursor:pointer" onclick="_iwOpenPart('${esc(f.pn)}')">
        ${_iwCk("flags", f.key)}
        <td class="mono">${esc(f.pn)}<div class="dim tiny" style="max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(f.desc)}</div></td>
        <td>${_iwWhat(f)} <span class="dim tiny">· ${fmtMoney(f.value)}</span><div class="dim tiny"><span class="mono">${esc(f.ref_nbr)}</span> · ${esc(_iwMd(f.tran_date))} · ${esc(f.created_by || "unknown")}</div></td>
        <td class="right num">${f.avail == null ? "—" : fmtNum(f.avail)}</td>
        <td class="right num">${f.cover == null ? "—" : fmtNum(f.cover, 1)}</td>
        <td class="right num ${f.thin ? "text-crit bold" : ""}">${f.without == null ? "—" : fmtNum(f.without, 1)}</td>
        <td class="right num">${f.lead ? fmtNum(f.lead / 5, 1) + " wk" : "—"}</td>
        <td>${_iwPill(_iwStanding([f], b.today, b.cfg))}</td>
        <td style="white-space:nowrap"><button class="btn xs" onclick="event.stopPropagation();_iwDraftFlag('${esc(f.key)}'${f.emailed_at ? ", true" : ""})">${f.emailed_at ? "Draft follow-up" : "Ask for a count"}</button></td>
      </tr>`).join("")}</tbody></table></div>`;
  } else if (ready && IW_STATE.view === "docs") {
    const sm = IW_STATE.summary;
    body = `
      <div class="iw-bar" style="margin-top:0">${chip("open", "All open", b.docs.length)}${chip("notsent", "Not asked", b.docs.filter(d => d.notEmailed).length)}${chip("followup", "No answer", b.docs.filter(d => d.standing.followUp).length)}${chip("answered", "Reason in", b.docs.filter(d => d.standing.reasons > 0).length)}</div>
      ${docsVisible.length === 0 ? `<div class="empty"><div class="empty-title muted">Nothing here</div><div class="empty-msg">${b.docs.length === 0 ? "No open documents." : "No documents match."}</div></div>` : `
      <div class="tbl-wrap"><table class="tbl iw-table"><thead><tr>${_iwCkHead("docs")}<th>Document</th><th>What</th><th class="right">$</th><th class="right" title="Fewest workdays of cover among its parts">Tightest part (d)</th><th>Asked</th><th class="right">Open (d)</th><th></th></tr></thead><tbody>
      ${docsVisible.map(d => `<tr class="${d.standing.followUp ? "iw-due" : ""}" style="cursor:pointer" onclick="_iwOpenDoc('${esc(d.id)}')">
        ${_iwCk("docs", d.id)}
        <td class="mono">${esc(d.ref_nbr)}<div class="dim tiny">${esc(_iwMd(d.tran_date))} · ${esc(d.created_by || "unknown")}</div></td>
        <td>${d.kind === "hold" ? `${d.parts} part${d.parts === 1 ? "" : "s"} moved to ${esc(d.to || "hold")}` : `${d.parts} part${d.parts === 1 ? "" : "s"} adjusted`} <span class="dim tiny">· ${fmtNum(d.pieces)} pcs</span><div class="dim tiny" style="max-width:420px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${d.flags.slice(0, 6).map(f => esc(f.pn)).join(", ")}${d.parts > 6 ? ` +${d.parts - 6}` : ""}</div></td>
        <td class="right num">${fmtMoney(d.value)}</td>
        <td class="right num ${d.minCover != null && d.minCover <= 5 ? "text-crit bold" : ""}">${d.minCover == null ? "—" : fmtNum(d.minCover, 1)}</td>
        <td>${_iwPill(d.standing)}${d.notFixed < d.open ? ` <span class="dim tiny">${d.open - d.notFixed} of ${d.open} fixed</span>` : ""}</td>
        <td class="right num ${d.daysOpen > 7 ? "text-warn" : ""}">${fmtNum(d.daysOpen)}</td>
        <td style="white-space:nowrap"><button class="btn xs" onclick="event.stopPropagation();_iwDraftDoc('${esc(d.id)}'${d.standing.sent ? ", true" : ""})">${d.standing.sent ? "Draft follow-up" : "Draft email"}</button></td>
      </tr>`).join("")}</tbody></table></div>`}
      <div class="dr-section" style="margin-top:18px;cursor:pointer" onclick="_iwToggleSummary()">${IW_STATE.summaryOpen ? "▾" : "▸"} Last 7 days by person</div>
      ${!IW_STATE.summaryOpen ? "" : (!sm ? `<div class="dim tiny">Loading…</div>` : sm.error ? `<div class="dim tiny">Could not load: ${esc(sm.error)}</div>` : `
        ${sm.users.length === 0 ? `<div class="dim tiny">No adjustments or hold moves since ${esc(sm.since)}.</div>` : `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Who</th><th class="right">Adj in</th><th class="right">$ in</th><th class="right">Adj out</th><th class="right">$ out</th><th class="right">To hold</th><th class="right">$ hold</th><th class="right" title="Adjustments with no description on the document">No description</th></tr></thead><tbody>
          ${sm.users.map(u => `<tr><td>${esc(u.user)}</td><td class="right num">${u.adjIn}</td><td class="right num">${fmtMoney(u.adjInUsd)}</td><td class="right num">${u.adjOut}</td><td class="right num">${fmtMoney(u.adjOutUsd)}</td><td class="right num">${u.hold}</td><td class="right num">${fmtMoney(u.holdUsd)}</td><td class="right num ${u.noReason ? "text-warn" : ""}">${u.lines ? `${u.noReason} of ${u.lines}` : "—"}</td></tr>`).join("")}
        </tbody></table></div>`}
        <div class="row gap-sm" style="margin-top:8px"><button class="btn" onclick="_iwDraftSummary()">Draft weekly summary</button></div>`)}`;
  } else if (ready) {
    const cl = b.closed.filter(f => _iwMatches(`${f.pn} ${f.ref_nbr} ${f.created_by} ${f.reason}`));
    body = cl.length === 0 ? `<div class="empty"><div class="empty-title muted">Nothing closed in the last 30 days</div></div>` : `
      <div class="tbl-wrap"><table class="tbl iw-table"><thead><tr><th>Part</th><th>What</th><th>Reason</th><th>Closed</th><th></th></tr></thead><tbody>
      ${cl.map(f => `<tr><td class="mono">${esc(f.pn)}</td><td>${_iwWhat(f)}<div class="dim tiny"><span class="mono">${esc(f.ref_nbr || "")}</span> · ${esc(_iwMd(f.tran_date))} · ${esc(f.created_by || "")}</div></td><td class="tiny" style="max-width:380px">${esc(f.reason || "")}</td><td class="tiny">${esc(_iwMd(f.closed_at))} · ${esc(f.closed_how || "")}</td><td><button class="btn xs" onclick="_iwReopen('${esc(f.key)}')">Reopen</button></td></tr>`).join("")}
      </tbody></table></div>`;
  }

  main.innerHTML = `
    <style>
      .iw-strip { display:flex; gap:12px; flex-wrap:wrap; margin:10px 0; }
      .iw-stat { flex:1 1 150px; min-width:150px; padding:8px 12px; border:1px solid var(--line,#cbd5e1); border-radius:6px; cursor:pointer; }
      .iw-stat-label { font-size:11px; text-transform:uppercase; letter-spacing:.04em; color:var(--dim,#64748b); }
      .iw-stat-value { font-size:20px; font-weight:700; }
      .iw-bar { display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin:10px 0 8px; }
      .iw-table td { vertical-align:top; }
      tr.iw-out td:first-child { box-shadow: inset 4px 0 0 var(--crit,#dc2626); }
      tr.iw-due td:first-child { box-shadow: inset 3px 0 0 var(--warn,#d97706); }
      tr.iw-short td:first-child { box-shadow: inset 2px 0 0 color-mix(in srgb, var(--warn,#d97706) 45%, transparent); }
      .iw-ck { width:28px; text-align:center; }
      .iw-ck input { cursor:pointer; width:15px; height:15px; }
      .iw-selbar { position:sticky; top:0; z-index:4; display:flex; gap:10px; align-items:center; flex-wrap:wrap; padding:8px 12px; margin:4px 0 8px; border:1px solid var(--accent); border-radius:6px; background:var(--bg-2); }
      tr.iw-hit td { background: color-mix(in srgb, var(--warn,#d97706) 14%, transparent); }
    </style>
    <div class="page" data-page="inv-watch">
      <div class="page-head">
        <div>
          <div class="page-title">Adjustments &amp; Holds</div>
          <div class="page-sub">Parts the line needs that are sitting in hold, and every adjustment and hold move since the list started. Nothing closes until inventory says why <strong>and</strong> Acumatica shows the fix.</div>
        </div>
        <div class="page-actions">
          <button class="btn primary" onclick="_iwDraftDigest()" title="The same email the daily send uses: parts the line needs first, then documents">Draft today's email${dg && dg.count ? ` (${dg.count})` : ""}</button>
          <button class="btn" onclick="_iwReload()">Reload</button>
          <button class="btn" onclick="_iwRunNow()">Sync now</button>
          <button class="btn ghost" onclick="_iwProbe()">Check Acumatica feed</button>
          <button class="btn ghost" onclick="navigate('cycle-counts')" title="The old Inventory Reconciliation page: count ledger and flagged counts">Count ledger</button>
        </div>
      </div>
      <div class="tiny" style="margin:2px 0 6px">${_iwSyncLine()}</div>
      ${IW_STATE.error ? _iwSetupHtml() : _iwStaleBanner()}
      ${!ready ? `<div class="empty tiny muted">Loading…</div>` : `
      <div class="iw-strip">
        <div class="iw-stat" onclick="_iwSetScope('now')"><div class="iw-stat-label">Out, with stock stuck</div><div class="iw-stat-value ${nOut ? "text-crit" : ""}">${nOut}</div><div class="dim tiny">0 available, pieces in hold</div></div>
        <div class="iw-stat" onclick="_iwSetScope('now')"><div class="iw-stat-label">5 days or less</div><div class="iw-stat-value ${nSoon ? "text-crit" : ""}">${nSoon}</div><div class="dim tiny">of use left, with stock stuck</div></div>
        <div class="iw-stat" onclick="_iwSetScope('short')"><div class="iw-stat-label">Under lead time</div><div class="iw-stat-value ${nShort ? "text-warn" : ""}">${nShort}</div><div class="dim tiny">less on hand than a reorder takes</div></div>
        <div class="iw-stat" onclick="_iwSetScope('all')"><div class="iw-stat-label">In hold now</div><div class="iw-stat-value">${b.risks.length}</div><div class="dim tiny">parts · ${fmtMoney(b.stuckUsd)} not usable</div></div>
        <div class="iw-stat" onclick="_iwSetView('adjin')"><div class="iw-stat-label">Adjusted in, not counted</div><div class="iw-stat-value ${thinAdj ? "text-warn" : ""}">${b.adjIn.length}</div><div class="dim tiny">${thinAdj} would leave the part thin</div></div>
        <div class="iw-stat" onclick="_iwSetView('docs')"><div class="iw-stat-label">Waiting on a reason</div><div class="iw-stat-value">${noReasonDocs}</div><div class="dim tiny">documents since ${esc(_iwMd((IW_STATE.sync || {}).flagSince) || "the list start")}</div></div>
      </div>
      <div class="iw-bar">
        ${tab("risk", "In hold now", b.risks.length)}${tab("adjin", "Adjusted in, not counted", b.adjIn.length)}${tab("docs", "Documents", b.docs.length)}${tab("closed", "Closed 30d", b.closed.length)}
        <input class="input" placeholder="Part, doc, user, location" value="${esc(IW_STATE.search)}" onchange="_iwSetSearch(this.value)" style="max-width:220px">
        <span class="flex-1"></span>
        <span class="muted tiny">Send to</span><input class="input" style="width:230px" placeholder="inventory@…" value="${esc(c.to.join(", "))}" onchange="_iwSetContacts('to', this.value)">
        <span class="muted tiny">CC</span><input class="input" style="width:170px" value="${esc(c.cc.join(", "))}" onchange="_iwSetContacts('cc', this.value)">
      </div>
      <div id="iw-selbar" class="iw-selbar" style="${_iwSelCount() ? "" : "display:none"}">${_iwSelBarHtml()}</div>
      ${body}`}
    </div>`;
}

if (typeof window !== "undefined") {
  Object.assign(window, { _iwOpenPart, _iwOpenDoc, _iwDraftRisk, _iwDraftDoc, _iwDraftFlag, _iwDraftDigest, _iwAnswer, _iwClose, _iwReopen, _iwRunNow, _iwProbe, _iwReload, _iwSetView, _iwSetFilter, _iwSetSearch, _iwSetContacts, _iwSetScope, _iwToggleSel, _iwSelAll, _iwClearSel, _iwDraftSelected, _iwGoToPart, _iwHoldPill, _iwToggleSummary, _iwDraftSummary });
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
