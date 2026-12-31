/* =====================================================
   lib/inv-count-checks.js -- COUNT CHECKS for Adjustments & Holds.

   Pure functions, no I/O. Looks at recent adjustments and hold moves and
   finds balances that are most likely wrong in Acumatica, so inventory can
   be asked to count the location. Seven checks:

     posted_twice   same part, location, quantity and direction on two documents
     counted_on_top an adjust-in equal to what was already in the location
     swapped        two or more parts at one location ended up with each
                    other's quantities on the same document
     hold_found     moved to hold from a location, then the same quantity
                    adjusted back in there, and hold never came down
     two_locations  the same quantity adjusted in at one location while it
                    still sits at another, with no receipt for both
     removed        a large adjust-out with nothing that explains it
     total_off      the warehouse total does not fit received less used

   HOW BALANCES ARE BUILT. The 2026 transaction ledger does not know what
   was on the shelf on 1/1, so summing it gives the wrong location balance
   for about 4 parts in 10. Balances here start from the location
   quantities Acumatica shows NOW (part_locations) and walk BACK through
   the released lines. The full ledger is only used for total_off, and only
   for a part whose ledger adds up to the warehouse total.

   Nothing here says what the count will be. The numbers in `rows` are what
   the system shows.
   ===================================================== */
"use strict";

const Engine = require("./inv-watch-engine.js");

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const up = (v) => String(v == null ? "" : v).trim().toUpperCase();
const round = (n) => Math.round(num(n) * 100) / 100;
const same = (a, b) => Math.abs(num(a) - num(b)) < 0.005;
const DAY = 86400000;
const ms = (iso) => { const t = Date.parse(iso); return Number.isFinite(t) ? t : 0; };

const _et = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
function easternDate(iso) { const t = ms(iso); return t ? _et.format(new Date(t)) : null; }

// Clearest reason first. A part that hits more than one check is asked
// about once, for the first of these.
const ORDER = ["posted_twice", "counted_on_top", "swapped", "hold_found", "two_locations", "removed", "total_off"];

function settings(cfg) { return Object.assign({}, Engine.DEFAULTS.countCheck, (cfg && cfg.countCheck) || {}); }

// Way off: enough pieces AND enough of the larger number.
function wayOff(diff, larger, s) {
  const d = Math.abs(num(diff)), l = Math.abs(num(larger));
  return d >= s.minPieces && l > 0 && d / l >= s.minPct;
}
function pctOff(diff, larger) { return num(larger) ? Math.min(1, Math.abs(num(diff)) / Math.abs(num(larger))) : 0; }

// One movement per (document, location): net pieces, with the balance
// before and after it.
//   lines  -- inv_transactions rows for one part
//   locNow -- { location: qty } usable locations, as shown now
//   total  -- the warehouse row
function partView(pn, lines, locNow, total, cfg) {
  const c = Engine.cfgOf(cfg);
  const rows = Engine.live(lines);                      // released lines only, line by line
  const uoms = new Set(rows.map(l => up(l.uom) || "EA"));
  const sidesIn = new Set();
  for (const l of rows) if (Engine.classify(l).kind === "transfer" && num(l.direction) > 0) sidesIn.add(l.ref_nbr);
  const by = new Map();
  const put = (l, loc, q, kind) => {
    const k = `${l.ref_nbr}::${loc}::${kind}`;
    let e = by.get(k);
    if (!e) { e = { pn, ref: l.ref_nbr, loc, kind, net: 0, at: ms(l.created_on) || ms(l.tran_date), created_on: l.created_on || l.tran_date, desc: l.doc_desc || "", po: 0 }; by.set(k, e); }
    e.net += q;
  };
  let ledger = 0;
  for (const l of rows) {
    const k = Engine.classify(l);
    ledger += k.signed;
    put(l, up(l.location), k.signed, k.kind);
    if (k.kind === "transfer" && k.signed < 0 && !sidesIn.has(l.ref_nbr) && up(l.to_location)) { put(l, up(l.to_location), -k.signed, k.kind); ledger -= k.signed; }
  }
  const ev = [...by.values()].map(e => Object.assign(e, { net: round(e.net) })).filter(e => e.net !== 0).sort((a, b) => a.at - b.at);
  const bal = {};
  for (const [l, q] of Object.entries(locNow || {})) bal[up(l)] = (bal[up(l)] || 0) + num(q);
  const now = Object.assign({}, bal);
  for (let i = ev.length - 1; i >= 0; i--) {
    const e = ev[i];
    e.after = round(bal[e.loc] || 0);
    e.before = round(e.after - e.net);
    bal[e.loc] = e.before;
  }
  // An adjustment undone by an equal and opposite one at the same location.
  const adj = ev.filter(e => e.kind === "adjustment");
  for (let i = 0; i < adj.length; i++) {
    if (adj[i].undone) continue;
    const j = adj.findIndex((x, n) => n > i && !x.undone && x.loc === adj[i].loc && same(x.net, -adj[i].net));
    if (j > 0) { adj[i].undone = adj[j].undone = true; }
  }
  const usable = Object.values(now).reduce((a, b) => a + b, 0);
  return { pn, ev, adj, now, total: total == null ? null : num(total), hold: total == null ? null : round(num(total) - usable), ledger: round(ledger), holdSet: c.holdSet, oneUom: uoms.size <= 1 };
}

// Has the location been put right since? Adjustments the other way that
// take back at least half of it.
function corrected(v, e) {
  let back = 0;
  for (const x of v.adj) if (x.loc === e.loc && x.at > e.at && x.ref !== e.ref) back += x.net;
  return e.net > 0 ? -back >= e.net / 2 : back >= -e.net / 2;
}

const COUNTED = /\bcount(s|ed)?\b/i, NOT_COUNTED = /\bnot counted\b/i;
const countBacked = (e) => COUNTED.test(e.desc) && !NOT_COUNTED.test(e.desc);

/* Run every check.
     views   -- Map pn -> partView
     opts    -- { cfg, nowIso, only: Set of pns to report }
   Returns { found: [finding], skippedTotal: [{pn, ledger, total}] }
   finding: { pn, check, ref, refs, at, diff, pct, rows: [{ location, system }], ev, why } */
function runChecks(views, opts) {
  const o = opts || {}, cfg = Engine.cfgOf(o.cfg), s = settings(o.cfg);
  const nowMs = ms(o.nowIso) || Date.now(), since = nowMs - s.windowDays * DAY;
  const skip = new Set((s.skipLocations || []).map(up));
  const want = (pn) => !o.only || o.only.has(pn);
  const out = [], skippedTotal = [];
  const inScope = (v, e) => e.at >= since && e.at <= nowMs && !e.undone && !skip.has(e.loc) && !v.holdSet.has(e.loc) && e.loc;
  const sys = (v, loc) => ({ location: loc, system: round(v.now[loc] || 0) });
  const add = (v, check, e, f) => out.push(Object.assign({ pn: v.pn, check, ref: e.ref, refs: [e.ref], created_on: e.created_on, date: easternDate(e.created_on), location: e.loc }, f));

  // Adjustments by document + location, and by location, across parts.
  const byDocLoc = new Map(), byLoc = new Map();
  for (const v of views.values()) for (const e of v.adj) {
    if (!inScope(v, e)) continue;
    const k = `${e.ref}::${e.loc}`;
    if (!byDocLoc.has(k)) byDocLoc.set(k, []);
    byDocLoc.get(k).push({ v, e });
    if (!byLoc.has(e.loc)) byLoc.set(e.loc, []);
    byLoc.get(e.loc).push(e);
  }

  // Stock moved from one part number to another at the same location (20037
  // relabeled to 18486): out of one, into the other, same quantity.
  const relabeled = (e) => (byLoc.get(e.loc) || []).some(x => x.pn !== e.pn && Math.abs(x.at - e.at) <= s.pairDays * DAY && same(x.net, -e.net));

  // swapped: follow "this part now has what that part had" around the
  // document until it comes back to where it started.
  for (const list of byDocLoc.values()) {
    if (list.length < 2) continue;
    const used = new Set();
    const live = list.filter(x => x.e.before > 0 && x.e.after > 0 && !corrected(x.v, x.e));
    for (const start of live) {
      if (used.has(start)) continue;
      const path = [start]; let cur = start, closed = false;
      while (path.length <= live.length) {
        const next = live.find(x => !used.has(x) && (x === start || !path.includes(x)) && x !== cur && same(x.e.before, cur.e.after));
        if (!next) break;
        if (next === start) { closed = true; break; }
        path.push(next); cur = next;
      }
      if (!closed || path.length < 2) continue;
      for (const x of path) used.add(x);
      for (const x of path) {
        const larger = Math.max(x.e.before, x.e.after);
        if (!want(x.v.pn) || !wayOff(x.e.net, larger, s)) continue;
        add(x.v, "swapped", x.e, { diff: Math.abs(x.e.net), pct: pctOff(x.e.net, larger), rows: [sys(x.v, x.e.loc)], before: x.e.before, after: x.e.after, others: path.filter(y => y !== x).map(y => y.v.pn) });
      }
    }
  }

  for (const v of views.values()) {
    if (!want(v.pn)) continue;
    const mine = v.adj.filter(e => inScope(v, e));
    if (!v.oneUom) { skippedTotal.push({ pn: v.pn, why: "more than one unit of measure" }); continue; }
    for (const e of mine) {
      const now = v.now[e.loc] || 0, qty = Math.abs(e.net);
      if (corrected(v, e)) continue;
      const larger = Math.max(e.before, e.after);

      // posted twice
      const twin = mine.find(x => x !== e && x.ref !== e.ref && x.loc === e.loc && same(x.net, e.net) && x.at <= e.at && e.at - x.at <= s.twiceDays * DAY && (x.at < e.at || x.ref < e.ref));
      if (twin && wayOff(qty, larger, s) && (e.net < 0 || now > twin.before)) add(v, "posted_twice", e, { refs: [twin.ref, e.ref], firstDate: easternDate(twin.created_on), diff: qty, pct: pctOff(qty, larger), rows: [sys(v, e.loc)], net: e.net });

      if (e.net > 0) {
        // counted on top
        if (e.before > 0 && same(e.net, e.before) && now > e.before && wayOff(qty, e.after, s)) add(v, "counted_on_top", e, { diff: qty, pct: pctOff(qty, e.after), rows: [sys(v, e.loc)], net: e.net, before: e.before });

        // found but still in hold: the move must have come from this location
        const move = v.ev.find(m => m.kind === "transfer" && m.at < e.at && m.loc === e.loc && m.net < 0 && same(-m.net, qty)
          && v.ev.some(h => h.ref === m.ref && v.holdSet.has(h.loc) && h.net >= qty - 0.005));
        if (move && qty >= s.minPieces) {
          let left = 0;
          const doc = new Map();
          for (const h of v.ev) if (v.holdSet.has(h.loc) && h.at > move.at && h.ref !== move.ref && !h.undone) doc.set(h.ref, (doc.get(h.ref) || 0) + h.net);
          for (const n of doc.values()) if (n < 0) left += -n;
          if (left < qty / 2 && v.hold != null && v.hold >= qty - 0.005 && now > 0) add(v, "hold_found", e, { diff: qty, pct: pctOff(qty, v.hold), rows: [sys(v, e.loc)], net: e.net, moveRef: move.ref, moveDate: easternDate(move.created_on), hold: v.hold });
        }

        // same stock in two locations
        const took = v.adj.some(x => x !== e && !x.undone && x.net < 0 && x.loc !== e.loc && Math.abs(x.at - e.at) <= s.pairDays * DAY && same(-x.net, qty));
        if (!took && now >= qty && wayOff(qty, now, s)) {
          const other = Object.keys(v.now).find(l => l !== e.loc && !skip.has(l) && !v.holdSet.has(l) && same(v.now[l], qty)
            && !v.ev.some(x => x.loc === l && x.at > e.at));
          if (other) {
            const arr = v.ev.filter(x => x.loc === other && x.net > 0 && x.at <= e.at).pop();
            const from = arr ? arr.at - s.receiptDays * DAY : 0;
            const got = v.ev.filter(x => (x.kind === "po" || x.kind === "manual_receipt") && x.net > 0 && x.at >= from && x.at <= e.at).reduce((a, x) => a + x.net, 0);
            if (got < 2 * qty - 0.005) add(v, "two_locations", e, { diff: qty, pct: pctOff(qty, 2 * qty), rows: [sys(v, e.loc), sys(v, other)], net: e.net, other });
          }
        }
      } else {
        // removed with nothing behind it
        const near = (x) => Math.abs(x.at - e.at) <= s.pairDays * DAY;
        const elsewhere = v.adj.filter(x => x.net > 0 && !x.undone && x.loc !== e.loc && near(x)).reduce((a, x) => a + x.net, 0);
        const moved = v.ev.some(x => x.kind !== "adjustment" && x.loc === e.loc && x.net < 0 && near(x) && same(-x.net, qty));
        // It takes back out what an earlier adjustment put in at the same location.
        const putBack = v.adj.some(x => x !== e && !x.undone && x.loc === e.loc && x.at < e.at && x.net > 0 && Math.abs(x.net - qty) <= Math.max(1, qty * 0.05));
        const written = String(e.desc || "").trim() !== "";
        if (!relabeled(e) && !moved && !putBack && !written && elsewhere < qty / 2 && wayOff(qty, larger, s)) add(v, "removed", e, { diff: qty, pct: pctOff(qty, larger), rows: [sys(v, e.loc)], net: e.net });
      }
    }

    // more (or far less) than can exist: warehouse total only
    if (v.total != null && mine.length) {
      if (!same(v.ledger, v.total)) skippedTotal.push({ pn: v.pn, ledger: v.ledger, total: v.total, why: "ledger does not tie to the warehouse total" });
      else {
        const loose = v.adj.filter(e => !e.undone && !skip.has(e.loc) && !v.holdSet.has(e.loc) && !countBacked(e) && !relabeled(e) && e.at <= nowMs);
        const off = round(loose.reduce((a, e) => a + e.net, 0));
        const expect = round(v.total - off);
        // The recent adjustments have to be enough on their own: +5 last week
        // on a part that has been off since spring is not a new problem.
        const newOnes = mine.filter(e => Math.sign(e.net) === Math.sign(off) && !countBacked(e) && !relabeled(e) && !corrected(v, e)).sort((a, b) => Math.abs(b.net) - Math.abs(a.net));
        const recent = newOnes[0], recentSum = newOnes.reduce((a, e) => a + e.net, 0);
        if (recent && wayOff(off, Math.max(v.total, expect), s) && wayOff(recentSum, Math.max(v.total, expect), s)) {
          const locs = [...new Set(newOnes.map(e => e.loc))].concat(Object.keys(v.now).filter(l => v.now[l] > 0 && !skip.has(l) && !v.holdSet.has(l) && !newOnes.some(e => e.loc === l)));
          add(v, "total_off", recent, { diff: Math.abs(off), pct: pctOff(off, Math.max(v.total, expect)), rows: locs.map(l => sys(v, l)), net: recent.net, total: v.total, more: off > 0 });
        }
      }
    }
  }
  return { found: out, skippedTotal };
}

// One finding per part: the clearest reason, then the largest difference.
// Locations from the part's other findings of the same check are added.
function onePerPart(found) {
  const by = new Map();
  for (const f of found) { if (!by.has(f.pn)) by.set(f.pn, []); by.get(f.pn).push(f); }
  const out = [];
  for (const list of by.values()) {
    list.sort((a, b) => (ORDER.indexOf(a.check) - ORDER.indexOf(b.check)) || (b.diff - a.diff));
    const main = Object.assign({}, list[0], { rows: list[0].rows.slice(), also: [] });
    for (const f of list.slice(1)) {
      if (f.ref === main.ref && f.location === main.location) continue;
      if (f.check === "total_off") continue;
      const fresh = f.rows.filter(r => !main.rows.some(x => x.location === r.location));
      if (!fresh.length) continue;
      main.rows.push(...fresh); main.also.push(f);
    }
    out.push(main);
  }
  return out.sort((a, b) => (b.pct - a.pct) || (b.diff - a.diff) || (a.pn < b.pn ? -1 : 1));
}

/* ---------------- wording ---------------- */

const mdy = (iso) => { const m = String(iso || "").match(/^\d{4}-(\d{2})-(\d{2})/); return m ? `${+m[1]}/${+m[2]}` : ""; };
const q = (n) => String(round(Math.abs(num(n))));
const list = (a) => (a.length < 2 ? a[0] || "" : a.slice(0, -1).join(", ") + " and " + a[a.length - 1]);

// What happened, in a sentence or two. States quantities that moved and
// what was there before an add; never what the count is expected to be.
function happened(f) {
  const d = mdy(f.date), at = f.location;
  if (f.check === "counted_on_top") return `${q(f.net)} was added${f.rows.length > 1 ? ` at ${at}` : ""} on ${d} on ${f.ref}, and ${q(f.before)} was already there.`;
  if (f.check === "posted_twice") {
    const word = f.net > 0 ? "added" : "removed", d1 = mdy(f.firstDate);
    return d1 === d ? `${q(f.net)} was ${word} twice at ${at} on ${d}, on ${f.refs[0]} and ${f.refs[1]}.` : `${q(f.net)} was ${word} at ${at} on ${d1} on ${f.refs[0]}, and again on ${d} on ${f.refs[1]}.`;
  }
  if (f.check === "swapped") return `${q(f.diff)} was ${f.after > f.before ? "added" : "removed"} on ${d} on ${f.ref}. ${list(f.others)} ${f.others.length > 1 ? "were" : "was"} changed at the same location on the same document, and the quantities look mixed up.`;
  if (f.check === "hold_found") return `${q(f.net)} was moved from ${at} to hold on ${mdy(f.moveDate)} on ${f.moveRef}, then ${q(f.net)} was added back at ${at} on ${d} on ${f.ref}. Hold still shows ${q(f.hold)}.`;
  if (f.check === "two_locations") return `${q(f.net)} was added at ${at} on ${d} on ${f.ref}.`;
  if (f.check === "removed") return `${q(f.net)} was removed${f.rows.length > 1 ? ` from ${at}` : ""} on ${d} on ${f.ref}.`;
  return f.more
    ? `${q(f.net)} was added at ${at} on ${d} on ${f.ref}. The warehouse shows more than what was received and used.`
    : `${q(f.net)} was removed at ${at} on ${d} on ${f.ref}. The warehouse shows less than what was received and used.`;
}
// The same thing for the "What to check" box on the count sheet.
function shortNote(f) {
  const d = mdy(f.date);
  if (f.check === "counted_on_top") return `${q(f.net)} added ${d} on top of what was there. Count all of it.`;
  if (f.check === "posted_twice") return `${q(f.net)} ${f.net > 0 ? "added" : "removed"} twice. Count all of it.`;
  if (f.check === "swapped") return `May be mixed up with ${list(f.others)}. Check the part number.`;
  if (f.check === "hold_found") return `Moved to hold ${mdy(f.moveDate)}, added back ${d}. Count what is here.`;
  if (f.check === "two_locations") return `Same quantity shows at ${list(f.rows.map(r => r.location))}. Count both.`;
  if (f.check === "removed") return `${q(f.net)} removed ${d}. See if they are still here.`;
  return `${q(f.net)} ${f.more ? "added" : "removed"} at ${f.location} ${d}. ${f.rows.length > 1 ? "Count every location listed for this item." : "Count all of it."}`;
}

/* ---------------- flags (pure) ---------------- */

// Turn one part's finding into the flag to open, and look after the one it
// already has.
//   finding   -- the part's finding from onePerPart, or null
//   existing  -- every flag stored for the part, any type and status
//   view      -- the part's partView
// Rules: one open COUNT_CHECK per part. It closes only when a later
// adjustment or transfer fixed the balance (or a person closes it). A
// reply never closes it. One nobody has been asked about is withdrawn when
// the reason for it is gone. Something a person closed or answered stays
// that way until a newer document makes it wrong again.
function planCounts({ pn, finding, existing, view, cfg, nowIso }) {
  const inserts = [], updates = [];
  const nowMs = ms(nowIso), s = settings(cfg);
  const has = (v) => String(v == null ? "" : v).trim() !== "";
  const mine = (existing || []).filter(f => f.type === "COUNT_CHECK");
  const open = mine.find(f => f.status !== "closed") || null;
  const touched = (f) => !!f.emailed_at || has(f.reason);
  const settled = (existing || []).filter(f => (f.status === "closed" && f.closed_by !== "sync") || has(f.reason));
  let f = finding;
  if (f && settled.some(x => f.refs.includes(x.ref_nbr) || (x.type === "COUNT_CHECK" && ms(x.closed_at || x.answered_at) >= ms(f.created_on)))) f = null;

  if (f) {
    // One "what to check" per location: a second finding on the part speaks for its own.
    const all = [f].concat(f.also || []);
    const rows = f.rows.map(r => { const src = all.find(x => x.location === r.location) || (f.also || []).find(x => x.rows.some(y => y.location === r.location)) || f; return { location: r.location, system: r.system, check: shortNote(src) }; });
    const story = [happened(f)].concat((f.also || []).map(x => happened(Object.assign({}, x, { rows: [1, 2] })))).join(" ");
    const core = {
      pn, type: "COUNT_CHECK", ref_nbr: f.ref, tran_date: f.date, created_on: f.created_on, qty: round(f.diff), value: null,
      location: f.rows.map(r => r.location).join(", ").slice(0, 200), from_location: "", to_location: "", verdict: null, confidence: null, ask: "", split: {},
      evidence: { count: { check: f.check, pct: Math.round(f.pct * 1000) / 1000, refs: f.refs, rows, happened: story, short: shortNote(f) } }, updated_at: nowIso,
    };
    if (open) {
      if (!has(open.reason)) updates.push({ key: open.key, patch: core });
    } else {
      const key = `${f.ref}::${pn}::COUNT`;
      const old = mine.find(x => x.key === key);
      if (!old) inserts.push(Object.assign({ key, status: "open" }, core));
      else if (old.closed_how === "withdrawn") updates.push({ key, reopen: true, patch: Object.assign({ status: "open", closed_at: null, closed_by: null, closed_how: null }, core) });
    }
    return { inserts, updates };
  }
  if (!open) return { inserts, updates };
  // Nothing wrong any more. Did a later document put it right?
  const locs = new Set((((open.evidence || {}).count || {}).rows || []).map(r => up(r.location)));
  const fix = view && view.ev.filter(e => (e.kind === "adjustment" || e.kind === "transfer") && e.at > ms(open.created_on) && e.ref !== open.ref_nbr && (locs.has(e.loc) || (view.holdSet.has(e.loc) && e.net < 0))).pop();
  const aged = ms(open.created_on) < nowMs - s.windowDays * DAY;
  if (!finding && fix && !aged) updates.push({ key: open.key, patch: { fixed_at: nowIso, fixed_how: `${fix.ref} on ${mdy(easternDate(fix.created_on))}`, status: "closed", closed_at: nowIso, closed_by: "sync", closed_how: "fixed", updated_at: nowIso } });
  else if (!touched(open) && !aged) updates.push({ key: open.key, patch: { status: "closed", closed_at: nowIso, closed_by: "sync", closed_how: "withdrawn", updated_at: nowIso } });
  return { inserts, updates };
}

module.exports = { happened, shortNote, planCounts, ORDER, settings, wayOff, partView, runChecks, onePerPart, easternDate, countBacked };
