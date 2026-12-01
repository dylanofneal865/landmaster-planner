/* =====================================================
   02-utils.js
   Sections: UTILITIES
   ===================================================== */

/* ============================================================
   UTILITIES
   ============================================================ */
// BOOT LOG -- v-boot-guard. One line per boot stage, stamped with ms
// since this file ran. Lives here (second script loaded) so every later
// file, including initApp in js/17, can use it. When the planner comes
// up blank the first question is "how far did boot get?" -- an empty
// console used to mean the answer was unknowable. Filter the console
// on "[boot]" to read the sequence.
const _BOOT_T0 = Date.now();
function _bootLog(stage, extra) {
  const ms = String(Date.now() - _BOOT_T0).padStart(6, " ");
  if (extra === undefined) console.log(`[boot] +${ms}ms ${stage}`);
  else console.log(`[boot] +${ms}ms ${stage}`, extra);
}
_bootLog("scripts loading");

const $ = (sel, ctx=document) => ctx.querySelector(sel);
const $$ = (sel, ctx=document) => Array.from(ctx.querySelectorAll(sel));
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, m => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[m]));
const fmtNum = (n, d=0) => {
  if (n === null || n === undefined || isNaN(n)) return "—";
  return Number(n).toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d });
};
const fmtMoney = (n) => {
  if (n === null || n === undefined || isNaN(n)) return "—";
  return "$" + Number(n).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 });
};
const fmtMoneyDec = (n) => {
  if (n === null || n === undefined || isNaN(n)) return "—";
  return "$" + Number(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};
const fmtDate = (d) => {
  if (!d) return "—";
  let dt;
  // Bare "YYYY-MM-DD" strings (from the Acumatica PO sync) must be parsed as
  // a local calendar date — `new Date("2026-05-27")` treats it as UTC midnight,
  // which shifts back one day for US users at render time.
  if (typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d)) {
    const [y, m, day] = d.split("-").map(Number);
    dt = new Date(y, m - 1, day);
  } else {
    dt = (d instanceof Date) ? d : new Date(d);
  }
  if (isNaN(dt.getTime())) return "—";
  return dt.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "2-digit" });
};
const fmtDateLong = (d) => {
  if (!d) return "—";
  const dt = (d instanceof Date) ? d : new Date(d);
  if (isNaN(dt)) return "—";
  return dt.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
};
const fmtTime = (d) => {
  const dt = (d instanceof Date) ? d : new Date(d);
  return dt.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
};
// Projected stockout date string for a parts-with-status daysOfCover value.
// Returns M/D/YY in local time, or a phrase for edge cases:
//   Infinity         → ""             (caller decides whether to render)
//   0                → "STOCKED OUT"
//   > 365 (finite)   → ">1yr"
//   NaN / negative   → "?"
// Date is built via addDays(TODAY, ...) so it never goes through ISO/UTC —
// no off-by-one shift at the day boundary.
const stockoutDateStr = (daysOfCover) => {
  if (daysOfCover === Infinity) return "";
  if (typeof daysOfCover !== "number" || isNaN(daysOfCover) || daysOfCover < 0) return "?";
  if (daysOfCover === 0) return "STOCKED OUT";
  if (daysOfCover > 365) return ">1yr";
  const d = addDays(TODAY, daysOfCover);
  return `${d.getMonth() + 1}/${d.getDate()}/${String(d.getFullYear()).slice(-2)}`;
};
const isoDate = (d) => {
  const dt = (d instanceof Date) ? d : new Date(d);
  return dt.toISOString().slice(0,10);
};
const addDays = (d, n) => { const r = new Date(d); r.setDate(r.getDate() + n); return r; };
// Parse a date value to a LOCAL midnight Date. Bare "YYYY-MM-DD" strings (date
// inputs, the Acumatica feed) are parsed as a local calendar date — NOT UTC
// midnight, which `new Date("2026-09-01")` would give and which shifts back a
// day for US users. Same rule fmtDate uses. Returns null for empty/invalid.
const parseDateLocal = (d) => {
  if (!d) return null;
  let dt;
  if (typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d)) {
    const [y, m, day] = d.split("-").map(Number);
    dt = new Date(y, m - 1, day);
  } else {
    dt = (d instanceof Date) ? new Date(d) : new Date(d);
  }
  if (isNaN(dt.getTime())) return null;
  dt.setHours(0, 0, 0, 0);
  return dt;
};
// Normalized JOIN key for supplier names. Feeds format the same
// supplier differently — the parts feed ships "FASTENAL COMPANY"
// while the POs feed ships "Fastenal" — so any code that keys on
// the RAW p.supplier / po.supplier drops the join and produces
// silent zeros. This helper folds casing, strips punctuation, and
// removes common legal suffixes so both spellings collapse to the
// same key.
//
// FOR JOINING ONLY. Never display this string — the original raw
// name stays on the record (and on aggregates, as `.name`) for
// display. Consumers that need to render a supplier keep using
// the original.
function supplierKey(name) {
  if (!name) return "";
  const key = String(name)
    .toLowerCase()
    .replace(/[.,''`]/g, "")                                     // punctuation
    .replace(/\b(inc|llc|l l c|corp|corporation|co|company|ltd|limited)\b/g, "")   // legal suffixes
    .replace(/\s+/g, " ")
    .trim();
  // A name that is nothing but a legal suffix ("Co.") strips to "".
  // Fall back to the plain folded name so it still gets a key of its own.
  return key || String(name).toLowerCase().replace(/\s+/g, " ").trim();
}

/* ── One vendor, one name (v-supplier-key) ─────────────────────────
   The parts table and the pos table spell the same vendor differently
   ("MOR-RYDE INTERNATIONAL, INC" vs "Mor-Ryde International, Inc").
   Everything that GROUPS or MATCHES by supplier goes through
   supplierKey(); everything that LABELS a group goes through
   supplierDisplayName(). Display and grouping only: the stored
   p.supplier / po.supplier strings are never rewritten.

   Display rule: the PO table's spelling when any PO exists for that
   vendor, otherwise the parts spelling. When one table has several
   spellings under a key, the one on the most rows wins (alphabetical
   on a tie) so the label is stable from render to render. */
let _supplierNameIdx = null;
function _supplierNameIndex() {
  const hasDB = (typeof DB !== "undefined" && DB);
  const parts = (hasDB && Array.isArray(DB.parts)) ? DB.parts : [];
  const pos = (hasDB && Array.isArray(DB.pos)) ? DB.pos : [];
  const ver = (typeof _statusCacheVer !== "undefined") ? _statusCacheVer : 0;
  const c = _supplierNameIdx;
  if (c && c.parts === parts && c.pos === pos && c.nParts === parts.length && c.nPos === pos.length && c.ver === ver) return c.map;
  const tally = new Map();   // key → { po: Map(name → rows), part: Map(name → rows) }
  const add = (name, side) => {
    const raw = String(name == null ? "" : name).trim();
    if (!raw) return;
    const k = supplierKey(raw);
    if (!k) return;
    let t = tally.get(k);
    if (!t) { t = { po: new Map(), part: new Map() }; tally.set(k, t); }
    t[side].set(raw, (t[side].get(raw) || 0) + 1);
  };
  for (const po of pos) if (po) add(po.supplier, "po");
  for (const p of parts) if (p) add(p.supplier, "part");
  const pick = (m) => {
    let best = null, bestN = -1;
    for (const [name, n] of m) {
      if (n > bestN || (n === bestN && name < best)) { best = name; bestN = n; }
    }
    return best;
  };
  const map = new Map();
  for (const [k, t] of tally) map.set(k, t.po.size ? pick(t.po) : pick(t.part));
  _supplierNameIdx = { parts, pos, nParts: parts.length, nPos: pos.length, ver, map };
  return map;
}

// The one name to show for a vendor, whichever spelling the caller has.
// Unknown names (free text, "—", one-off suppliers) come back as typed.
function supplierDisplayName(name) {
  const raw = String(name == null ? "" : name).trim();
  if (!raw) return "";
  return _supplierNameIndex().get(supplierKey(raw)) || raw;
}

// Distinct vendors from a list of raw names: one display name per
// supplierKey, sorted A→Z ignoring case. Feeds every supplier dropdown.
function supplierNameList(names) {
  const byKey = new Map();
  for (const n of (names || [])) {
    const k = supplierKey(n);
    if (k && !byKey.has(k)) byKey.set(k, supplierDisplayName(n));
  }
  return [...byKey.values()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }) || (a < b ? -1 : a > b ? 1 : 0));
}

// True when two names are the same vendor under supplierKey().
function sameSupplier(a, b) {
  const k = supplierKey(a);
  return !!k && k === supplierKey(b);
}

const ucFirst = s => s ? s.charAt(0).toUpperCase() + s.slice(1) : "";
const round = (n, d=0) => Math.round(n * Math.pow(10,d)) / Math.pow(10,d);
const clamp = (n, mn, mx) => Math.max(mn, Math.min(mx, n));
const displayBuyer = (po) => (po && po.buyer) ? po.buyer : "";

// Shared gate for all destructive actions (delete part / delete PO / remove
// PO line / delete usage / clear audit log / reset DB / delete supplier),
// plus the page-access gate on the Usage screens. Single password, one
// helper — change DELETE_PIN to rotate.
const DELETE_PIN = "4616";
function gateDelete() {
  const v = prompt("Enter delete password:");
  if (v === null) return false;
  if (v === DELETE_PIN) return true;
  showToast("Incorrect password", "warn");
  return false;
}

// Edit-action gate (daily-use edits, inline rate edits, bulk-apply paths,
// part drawer Save changes). Same 4616 as gateDelete, but with:
//   - neutral prompt text — these aren't deletes; the prompt shouldn't
//     read "delete password" when the user just clicked Save changes.
//   - session-based unlock via sessionStorage — reuses the SAME key
//     ("usage_unlocked") that _usageGate (js/19-page-usage.js) writes,
//     so entering 4616 anywhere (page-lock OR edit-gate) covers both
//     for the rest of the browser session. Closing the tab re-locks
//     both. Wrong password still blocks (returns false).
//
// Deliberately a separate function from gateDelete — deletes stay
// per-action / prompt-every-time with their original "Enter delete
// password:" text. They never read or write the session flag.
function gateEdit() {
  try {
    if (sessionStorage.getItem("usage_unlocked") === "1") return true;
  } catch (e) {}
  const v = prompt("Enter password to save changes:");
  if (v === null) return false;
  if (v === DELETE_PIN) {
    try { sessionStorage.setItem("usage_unlocked", "1"); } catch (e) {}
    return true;
  }
  showToast("Incorrect password", "warn");
  return false;
}

function uid(prefix="id") {
  return prefix + "_" + Date.now().toString(36) + Math.random().toString(36).slice(2,7);
}

function nextPONumber() {
  const n = DB.poNum || (DB.settings.poNumStart || 10001);
  DB.poNum = n + 1;
  return DB.settings.poPrefix + n;
}
