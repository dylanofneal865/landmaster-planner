/* =====================================================
   lib/inv-watch-engine.js -- ADJUSTMENT & HOLD WATCH engine.

   Pure functions, no I/O. Loaded two ways:
     * Node:    require("../../lib/inv-watch-engine.js")  (sync function, tests)
     * Browser: <script src="lib/inv-watch-engine.js">    (window.InvWatch)

   WHAT IT DOES
   Given every inventory transaction line for ONE part (the rows of
   inv_transactions, synced from the "LM Planner Inventory
   Transactions" GI), it:
     1. finds the TRIGGERS: any adjustment (in or out) and any move
        into a hold location;
     2. INVESTIGATES each trigger from the part's own ledger -- what was
        ever received, what was used, what adjustments added or removed,
        the last count, the receipts near it, repeats;
     3. gives a VERDICT with the evidence lines behind it;
     4. writes the EMAIL to inventory in Dylan's wording rules;
     5. checks whether a flag has been FIXED in Acumatica since.

   THE ONE HARD TEST
     max possible = everything received - everything used
   On-hand above that can only have come from adjustments. In ledger
   terms: on-hand - max possible = cumulative net adjustments. So the
   running net-adjustment balance IS the "never there" quantity.

   Never states more than the data shows: when the ledger does not go
   back to go-live (cfg.historyComplete false) every verdict is marked
   low confidence with "history incomplete".
   ===================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.InvWatch = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const DEFAULTS = {
    holdLocations: ["INVHOLD", "LMHOLD"],
    minUsd: 50,             // flag when the value is at least this ...
    minUnits: 5,            // ... or, only when the cost is unknown, at least this many units
    receiptNearDays: 3,     // an adjustment this close to a receipt reads as a receiving error
    repeatWindowDays: 60,
    repeatMin: 3,           // this many same-direction adjustments in the window = a pattern
    followUpWorkdays: 3,
    urgentCoverDays: 5,     // workdays of cover at or under this = needed on the line now
    riskCoverDays: 10,      // short when cover is under the lead time, or under this if the lead time is shorter
    riskMinGainDays: 1,     // stuck stock only matters when releasing it adds at least this many workdays
    urgentMinUse: 0.5,      // a part used less than this over the urgent window is not "needed on the line now"
    ownUsers: [],            // Acumatica user names whose own documents stay off the inventory email
    historyComplete: false, // true once the GI goes back to go-live
    historyStart: null,     // "YYYY-MM-DD" the ledger starts at (for the note)
    // COUNT CHECKS (lib/inv-count-checks.js). The one place to change them.
    countCheck: {
      minPieces: 10,        // ask only when it is off by at least this many pieces ...
      minPct: 0.20,         // ... AND at least this share of the larger number
      windowDays: 45,       // adjustments and hold moves this recent
      maxItems: 15,         // most items under "Please count" in one email
      twiceDays: 3,         // two identical documents this close = posted twice
      pairDays: 3,          // an out and an in this close explain each other
      receiptDays: 3,       // a receipt this long before the stock was put away belongs to it
      skipLocations: ["RMSTOR-LM", "LMSCRAP", "WSCRAP", "RMA"],   // the line (units being built make its count unreliable), scrap and returns
    },
  };

  const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
  const up = (v) => String(v == null ? "" : v).trim().toUpperCase();
  const has = (v) => String(v == null ? "" : v).trim() !== "";
  const round = (n) => Math.round(num(n) * 100) / 100;

  function cfgOf(c) {
    const o = Object.assign({}, DEFAULTS, c || {});
    o.countCheck = Object.assign({}, DEFAULTS.countCheck, (c && c.countCheck) || {});
    o.holdSet = new Set((o.holdLocations || []).map(up).filter(Boolean));
    return o;
  }

  function dayNum(iso) {
    const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return null;
    return Math.round(Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000);
  }
  function daysBetween(a, b) {
    const x = dayNum(a), y = dayNum(b);
    return (x == null || y == null) ? null : y - x;
  }
  function workdaysBetween(aIso, bIso) {
    const a = dayNum(aIso), b = dayNum(bIso);
    if (a == null || b == null || b <= a) return 0;
    let n = 0;
    for (let d = a + 1; d <= b; d++) {
      const dow = new Date(d * 86400000).getUTCDay();
      if (dow !== 0 && dow !== 6) n++;
    }
    return n;
  }

  /* ---------------- classification ---------------- */

  // INRegister.DocType comes through either as the one-letter code or
  // as the display label, depending on how the GI column is set up.
  function normDocType(v) {
    const s = up(v);
    if (s === "A" || s.startsWith("ADJ")) return "adjustment";
    if (s === "T" || s.startsWith("TRANSF")) return "transfer";
    if (s === "R" || s.startsWith("RECEIPT")) return "receipt";
    if (s === "I" || s.startsWith("ISSUE")) return "issue";
    if (s === "P" || s.startsWith("KIT") || s.startsWith("PRODUC") || s.startsWith("ASSEM")) return "assembly";
    if (s === "D" || s.startsWith("DISAS")) return "disassembly";
    return s ? "other" : "";
  }
  function normTranType(v) {
    const s = up(v);
    if (s === "ADJ" || s.startsWith("ADJUST")) return "adjustment";
    if (s === "TRX" || s.startsWith("TRANSF")) return "transfer";
    return "";
  }

  // kind: adjustment | transfer | po | production | sales | manual_receipt | manual_issue
  function classify(line) {
    const dt = normDocType(line.doc_type), tt = normTranType(line.tran_type);
    const mod = up(line.source_module);
    const dir = num(line.direction) >= 0 ? 1 : -1;
    let kind;
    if (dt === "adjustment" || tt === "adjustment") kind = "adjustment";
    else if (dt === "transfer" || tt === "transfer") kind = "transfer";
    else if (mod === "PO" || has(line.po_receipt)) kind = "po";
    else if (mod === "AM") kind = "production";
    else if (mod === "SO" || has(line.so_nbr) || has(line.shipment_nbr)) kind = "sales";
    else kind = dir > 0 ? "manual_receipt" : "manual_issue";
    return { kind, dir, signed: dir * Math.abs(num(line.qty)) };
  }

  function sortLines(lines) {
    return (lines || []).slice().sort((a, b) => {
      const da = String(a.tran_date || ""), db = String(b.tran_date || "");
      if (da !== db) return da < db ? -1 : 1;
      const ca = String(a.created_on || ""), cb = String(b.created_on || "");
      if (ca !== cb) return ca < cb ? -1 : 1;
      const ra = String(a.ref_nbr || ""), rb = String(b.ref_nbr || "");
      if (ra !== rb) return ra < rb ? -1 : 1;
      return num(a.line_nbr) - num(b.line_nbr);
    });
  }

  // Only released lines with a quantity move stock. (Cost-only
  // adjustments carry qty 0.) `released` null = feed did not say; keep.
  function live(lines) {
    return (lines || []).filter(l => l && Math.abs(num(l.qty)) > 0 && l.released !== false);
  }

  /* ---------------- triggers ---------------- */

  // One trigger per (document, part):
  //   ADJ_IN / ADJ_OUT -- the document's NET adjustment for the part.
  //                       A document that nets to zero (out of one rack,
  //                       into another) is a location fix, not a trigger.
  //   HOLD_IN          -- quantity that entered a hold location.
  // A transfer shows either as an out-line carrying To Location, or as
  // an out-line plus an in-line. In-lines win; an out-line is used only
  // when its document has no in-line into hold for the part.
  function findTriggers(lines, cfg) {
    const c = cfgOf(cfg);
    const rows = sortLines(live(lines));
    const adj = new Map(), hold = new Map(), fromHold = new Map(), srcLines = new Map();
    for (const l of rows) {
      const k = classify(l);
      const docKey = `${l.ref_nbr}::${l.pn}`;
      if (k.kind === "adjustment") {
        let a = adj.get(docKey);
        if (!a) { a = { net: 0, gross: 0, value: 0, lines: [], first: l }; adj.set(docKey, a); }
        a.net += k.signed; a.gross += Math.abs(k.signed);
        a.value += Math.abs(num(l.ext_cost)) || Math.abs(k.signed) * num(l.unit_cost);
        a.lines.push(l);
        continue;
      }
      const intoHoldIn = k.dir > 0 && c.holdSet.has(up(l.location));
      const intoHoldOut = k.dir < 0 && c.holdSet.has(up(l.to_location)) && !c.holdSet.has(up(l.location));
      if (intoHoldIn || intoHoldOut) {
        let h = hold.get(docKey);
        if (!h) { h = { inQty: 0, outQty: 0, inVal: 0, outVal: 0, inLines: [], outLines: [] }; hold.set(docKey, h); }
        const q = Math.abs(k.signed), v = Math.abs(num(l.ext_cost)) || q * num(l.unit_cost);
        if (intoHoldIn) { h.inQty += q; h.inVal += v; h.inLines.push(l); }
        else { h.outQty += q; h.outVal += v; h.outLines.push(l); }
      }
      // Stock leaving one hold location on a transfer (LMHOLD -> INVHOLD)
      // was already in hold. It is subtracted from what the same document
      // puts into hold, so a hold-to-hold move is not a trigger.
      if (k.kind === "transfer" && k.dir < 0 && c.holdSet.has(up(l.location))) fromHold.set(docKey, (fromHold.get(docKey) || 0) + Math.abs(k.signed));
      if (k.kind === "transfer" && k.dir < 0 && !c.holdSet.has(up(l.location))) { if (!srcLines.has(docKey)) srcLines.set(docKey, []); srcLines.get(docKey).push(l); }
    }
    const out = [];
    for (const [docKey, a] of adj) {
      const net = round(a.net);
      if (net === 0) continue;
      const side = a.lines.filter(l => classify(l).dir === (net > 0 ? 1 : -1));
      const main = side.sort((x, y) => Math.abs(num(y.qty)) - Math.abs(num(x.qty)))[0] || a.first;
      const qty = Math.abs(net);
      const unit = a.gross > 0 ? a.value / a.gross : num(main.unit_cost);
      out.push(baseTrigger(`${docKey}::ADJ`, net > 0 ? "ADJ_IN" : "ADJ_OUT", main, qty, qty * unit, {
        location: main.location || "", from_location: "", to_location: "",
        locations: Array.from(new Set(side.map(l => l.location).filter(Boolean))),
      }));
    }
    const holdInSeen = [];
    const pending = [];
    for (const [docKey, h] of hold) {
      if (h.inQty > 0) {
        const main = h.inLines[0];
        const net = round(h.inQty - (fromHold.get(docKey) || 0));
        if (net <= 0) continue;                       // hold -> hold
        const src = srcLines.get(docKey) || [];
        const from = (src[0] && src[0].location) || "";
        const t = baseTrigger(`${docKey}::HOLD`, "HOLD_IN", main, net, h.inVal * (net / h.inQty), {
          location: main.location || "", from_location: from, to_location: main.location || "",
        });
        out.push(t); holdInSeen.push(t);
      } else if (h.outQty > 0) pending.push({ docKey, h });
    }
    // Out-line-only documents: a two-step transfer's receiving side lives
    // on another document. Drop the out side when the same part/qty landed
    // in hold within two days; otherwise it is the only record of the move.
    for (const { docKey, h } of pending) {
      const main = h.outLines[0];
      const dup = holdInSeen.some(t => t.pn === main.pn && round(t.qty) === round(h.outQty)
        && Math.abs(daysBetween(t.tran_date, main.tran_date) || 0) <= 2);
      if (dup) continue;
      out.push(baseTrigger(`${docKey}::HOLD`, "HOLD_IN", main, round(h.outQty), h.outVal, {
        location: main.to_location || "", from_location: main.location || "", to_location: main.to_location || "",
      }));
    }
    return out.sort((a, b) => (a.tran_date < b.tran_date ? -1 : a.tran_date > b.tran_date ? 1 : 0));
  }

  function baseTrigger(key, type, l, qty, value, extra) {
    return Object.assign({
      key, type, pn: l.pn, ref_nbr: l.ref_nbr, tran_date: l.tran_date || null,
      created_on: l.created_on || null, created_by: l.created_by || "",
      qty: round(qty), value: round(value),
      reason_code: l.reason_code || "", line_desc: l.doc_desc || "", pi_ref: l.pi_ref || "",
    }, extra);
  }

  // Worth a flag by DOLLARS. Units alone let cheap hardware through: on the
  // first live load, 50 tie wraps worth $6 sat at the top of the list.
  // Units only decide when the cost is unknown.
  function isMaterial(t, cfg) {
    const c = cfgOf(cfg);
    const v = num(t.value);
    return v > 0 ? v >= c.minUsd : num(t.qty) >= c.minUnits;
  }

  // Dollars are the wrong test for a part the line is about to run out of:
  // 100 clips are worth $22 and can still stop a unit. A move into hold or
  // an adjust-out also counts when the part is thin (cover under the lead
  // time) and the quantity is at least a day of use.
  //   part -- { onHand, daily, ltWeeks } from the planner, or null
  function isMaterialOrNeeded(t, cfg, part) {
    if (isMaterial(t, cfg)) return true;
    if (!part || (t.type !== "HOLD_IN" && t.type !== "ADJ_OUT")) return false;
    const c = cfgOf(cfg);
    const daily = num(part.daily);
    if (!(daily > 0) || num(t.qty) / daily < c.riskMinGainDays) return false;
    return Math.max(0, num(part.onHand)) / daily <= Math.max(Math.round(num(part.ltWeeks) * 5), c.riskCoverDays);
  }

  /* ---------------- the ledger ---------------- */

  // Walk every line once. Transfers net to zero inside the warehouse
  // scope: a document with both sides sums naturally, an out-line that
  // names a To Location is the whole move on one row.
  function ledger(lines, cfg, uptoKeyDoc) {
    const c = cfgOf(cfg);
    const rows = sortLines(live(lines));
    const transferSides = new Map();
    for (const l of rows) {
      if (classify(l).kind !== "transfer") continue;
      const s = transferSides.get(l.ref_nbr) || { in: 0, out: 0 };
      if (classify(l).dir > 0) s.in++; else s.out++;
      transferSides.set(l.ref_nbr, s);
    }
    const L = {
      receivedPo: 0, manualReceipts: 0, transfersNet: 0,
      usedProduction: 0, usedSales: 0, usedOther: 0,
      adjIn: 0, adjOut: 0, netAdj: 0,
      holdIn: 0, holdOut: 0,
      firstDate: rows.length ? rows[0].tran_date : null,
      lastCount: null, receipts: [], adjDocs: [], balanceAt: new Map(),
      netAdjBefore: null, netAdjAfter: null, lineCount: rows.length,
      // UNBACKED STOCK, BY LOCATION. Stock an adjustment added above what
      // was received sits where it was keyed (132 adjusted in at LM0301)
      // and travels with transfers out of that location, unbacked first:
      // paper stock is the part of a rack's balance nobody can pick, so it
      // is what is left to move when someone clears the rack. Backflush
      // and issues take real stock first; the unbacked amount is only cut
      // down when a location's balance falls below it.
      phantomAt: new Map(), phantomBefore: null, phantomMovedByDoc: new Map(), holdBefore: null,
    };
    const inTransit = new Map();
    const pGet = (loc) => L.phantomAt.get(loc) || 0;
    const pSet = (loc, v) => { if (v > 0.0001) L.phantomAt.set(loc, round(v)); else L.phantomAt.delete(loc); };
    const pTotal = () => { let t = 0; for (const v of L.phantomAt.values()) t += v; return t; };
    const pTakeAnywhere = (q) => {                    // largest pile first
      let left = q;
      for (const [loc, v] of [...L.phantomAt.entries()].sort((x, y) => y[1] - x[1])) { if (left <= 0) break; const t = Math.min(v, left); pSet(loc, v - t); left -= t; }
    };
    const adjByDoc = new Map();
    for (const l of rows) {
      const k = classify(l), q = k.signed;
      const isTriggerDoc = uptoKeyDoc && l.ref_nbr === uptoKeyDoc;
      if (isTriggerDoc && L.netAdjBefore === null) {
        L.netAdjBefore = round(L.netAdj);
        L.phantomBefore = new Map(L.phantomAt);
        L.holdBefore = round(L.holdIn - L.holdOut);
      }
      if (has(l.pi_ref)) {
        if (!L.lastCount || String(l.tran_date) >= String(L.lastCount.date)) L.lastCount = { pi_ref: l.pi_ref, ref_nbr: l.ref_nbr, date: l.tran_date };
      }
      if (k.kind === "adjustment") {
        if (q > 0) L.adjIn += q; else L.adjOut += -q;
        L.netAdj += q;
        let d = adjByDoc.get(l.ref_nbr);
        if (!d) { d = { ref_nbr: l.ref_nbr, date: l.tran_date, net: 0, location: l.location || "", created_by: l.created_by || "", pi_ref: l.pi_ref || "", reason_code: l.reason_code || "", line_desc: l.doc_desc || "" }; adjByDoc.set(l.ref_nbr, d); L.adjDocs.push(d); }
        d.net += q;
        if (q > 0 && Math.abs(q) >= Math.abs(d._big || 0)) { d._big = q; d.location = l.location || d.location; }
      } else if (k.kind === "transfer") {
        const s = transferSides.get(l.ref_nbr);
        const oneRow = s && s.in === 0 && has(l.to_location);
        if (!oneRow) L.transfersNet += q;
      } else if (k.kind === "po") {
        L.receivedPo += q;
        if (q > 0) L.receipts.push({ ref: l.po_receipt || l.ref_nbr, date: l.tran_date, qty: q, location: l.location || "" });
      } else if (k.kind === "production") {
        L.usedProduction += -q;
      } else if (k.kind === "sales") {
        L.usedSales += -q;
      } else if (k.kind === "manual_receipt") {
        L.manualReceipts += q;
        L.receipts.push({ ref: l.ref_nbr, date: l.tran_date, qty: q, location: l.location || "", manual: true });
      } else {
        L.usedOther += -q;
      }
      // Hold balance, by location.
      const s2 = transferSides.get(l.ref_nbr);
      const oneRowXfer = k.kind === "transfer" && s2 && s2.in === 0 && has(l.to_location);
      if (c.holdSet.has(up(l.location))) { if (q > 0) L.holdIn += q; else L.holdOut += -q; }
      if (oneRowXfer && q < 0 && c.holdSet.has(up(l.to_location)) && !c.holdSet.has(up(l.location))) L.holdIn += -q;
      // Per-location running balance (what the ledger says is where).
      const bump = (loc, d) => { if (!has(loc)) return; L.balanceAt.set(loc, round((L.balanceAt.get(loc) || 0) + d)); };
      const netAdjPrev = L.netAdj - (k.kind === "adjustment" ? q : 0);
      bump(l.location, q);
      if (oneRowXfer && q < 0) bump(l.to_location, -q);
      // --- unbacked stock by location ---
      const loc = l.location || "";
      if (k.kind === "adjustment") {
        if (q > 0) {
          const add = Math.max(0, Math.min(q, L.netAdj) - Math.max(0, netAdjPrev));   // only what lifts net adjustments above zero
          if (add > 0) pSet(loc, pGet(loc) + add);
        } else if (q < 0) {
          const cut = Math.max(0, Math.max(0, netAdjPrev) - Math.max(0, L.netAdj));
          const here = Math.min(pGet(loc), cut);
          pSet(loc, pGet(loc) - here);
          if (cut - here > 0) pTakeAnywhere(cut - here);
        }
      } else if (k.kind === "transfer") {
        const docKeyP = l.ref_nbr;
        if (q < 0) {
          const moved = Math.min(pGet(loc), -q);
          pSet(loc, pGet(loc) - moved);
          if (moved > 0) L.phantomMovedByDoc.set(docKeyP, round((L.phantomMovedByDoc.get(docKeyP) || 0) + moved));
          if (oneRowXfer) pSet(l.to_location, pGet(l.to_location) + moved);
          else inTransit.set(docKeyP, (inTransit.get(docKeyP) || 0) + moved);
        } else if (q > 0) {
          const land = Math.min(inTransit.get(docKeyP) || 0, q);
          if (land > 0) { pSet(loc, pGet(loc) + land); inTransit.set(docKeyP, (inTransit.get(docKeyP) || 0) - land); }
        }
      }
      // A rack cannot hold more unbacked stock than its whole balance. Only
      // enforced when the ledger goes back to go-live: with history missing
      // the rack balances here leave out opening stock, and the cap would
      // wipe unbacked stock that is really still there (18328 on the first
      // live load: used 87 against 40 received since 1/1).
      if (c.historyComplete && has(loc) && pGet(loc) > Math.max(0, L.balanceAt.get(loc) || 0)) pSet(loc, Math.max(0, L.balanceAt.get(loc) || 0));
      if (isTriggerDoc) L.netAdjAfter = round(L.netAdj);
    }
    for (const k of ["receivedPo", "manualReceipts", "transfersNet", "usedProduction", "usedSales", "usedOther", "adjIn", "adjOut", "netAdj", "holdIn", "holdOut"]) L[k] = round(L[k]);
    for (const d of L.adjDocs) { d.net = round(d.net); delete d._big; }
    L.received = round(L.receivedPo + L.manualReceipts + L.transfersNet);
    L.used = round(L.usedProduction + L.usedSales + L.usedOther);
    L.maxPossible = round(L.received - L.used);
    L.ledgerOnHand = round(L.maxPossible + L.netAdj);
    L.holdBalance = round(L.holdIn - L.holdOut);
    if (L.netAdjBefore === null) L.netAdjBefore = L.netAdj;
    if (L.netAdjAfter === null) L.netAdjAfter = L.netAdj;
    if (L.phantomBefore === null) L.phantomBefore = new Map(L.phantomAt);
    if (L.holdBefore === null) L.holdBefore = L.holdBalance;
    L.phantomTotal = round(pTotal());
    return L;
  }

  /* ---------------- investigation + verdict ---------------- */

  const VERDICTS = {
    NEVER_THERE: "NEVER THERE",
    SHOULD_BE_HERE: "SHOULD BE HERE",
    USED_NOT_RECORDED: "USED, NOT RECORDED",
    RECEIVING_ERROR: "RECEIVING ERROR",
    COUNT_BACKED: "COUNT-BACKED",
    CORRECTION: "CORRECTION",
    NEEDS_A_LOOK: "NEEDS A LOOK",
  };
  // Verdicts that never open a flag (logged only).
  const QUIET = new Set([VERDICTS.COUNT_BACKED, VERDICTS.CORRECTION]);

  function investigate(trigger, lines, ctx) {
    const x = ctx || {};
    const c = cfgOf(x.cfg);
    const L = ledger(lines, c, trigger.ref_nbr);
    const t = trigger;
    const ev = [];           // plain evidence sentences, in the order a person would check them
    const priorAdjIns = L.adjDocs.filter(d => d.net > 0 && d.ref_nbr !== t.ref_nbr && String(d.date) <= String(t.tran_date));
    const receiptsBefore = L.receipts.filter(r => String(r.date) <= String(t.tran_date));
    const lastReceipt = receiptsBefore.length ? receiptsBefore[receiptsBefore.length - 1] : null;
    const near = L.receipts.filter(r => !r.manual && Math.abs(daysBetween(r.date, t.tran_date) ?? 999) <= c.receiptNearDays)
      .sort((a, b) => Math.abs(daysBetween(a.date, t.tran_date)) - Math.abs(daysBetween(b.date, t.tran_date)));
    const dirSign = t.type === "ADJ_OUT" ? -1 : 1;
    const sameDir = L.adjDocs.filter(d => Math.sign(d.net) === dirSign && d.ref_nbr !== t.ref_nbr
      && (daysBetween(d.date, t.tran_date) ?? -1) >= 0 && daysBetween(d.date, t.tran_date) <= c.repeatWindowDays);

    const since = c.historyComplete ? "" : ` since ${c.historyStart || L.firstDate || "the ledger starts"}`;
    ev.push(`Received ${L.received}${since} (PO ${L.receivedPo}${L.manualReceipts ? `, no-PO receipts ${L.manualReceipts}` : ""}${L.transfersNet ? `, transfers in ${L.transfersNet}` : ""}), used ${L.used}.${L.maxPossible >= 0 ? ` Most that can exist from that: ${L.maxPossible}.` : " More was used than received in that stretch, so stock from before it is in play."}`);
    ev.push(`Adjustments have added ${L.adjIn} and removed ${L.adjOut} (net ${L.netAdj > 0 ? "+" : ""}${L.netAdj}).`);
    if (L.lastCount) ev.push(`Last count on file: ${L.lastCount.pi_ref} on ${L.lastCount.date}.`);
    else ev.push("No count on file for this part.");

    let verdict, ask, split = null, confidence = "high";
    const note = [];
    // On the live feed every adjustment carries the default reason code
    // (INADJUST) and the line description is just the item name, so
    // neither says WHY. The document description is the only place a
    // reason is ever written.
    const paperworkMissing = !has(t.line_desc);

    if (t.type === "ADJ_IN") {
      const unbacked = Math.min(t.qty, Math.max(0, L.netAdjAfter));
      if (near.length && !has(t.pi_ref) && t.qty <= 2 * near[0].qty) {
        const r = near[0];
        verdict = VERDICTS.RECEIVING_ERROR;
        ask = "Check the receipt against the packing slip";
        ev.push(`${r.ref} received ${r.qty} on ${r.date}, ${Math.abs(daysBetween(r.date, t.tran_date))} day(s) from this adjustment.`);
      } else if (has(t.pi_ref) && unbacked <= 0) {
        verdict = VERDICTS.COUNT_BACKED;
        ask = "";
      } else if (L.netAdjBefore < 0 && L.netAdjAfter <= 0) {
        verdict = VERDICTS.NEEDS_A_LOOK;
        ask = "Say why it was adjusted out and then back in";
        ev.push(`This puts back stock that earlier adjustments took out (net was ${L.netAdjBefore} before it).`);
      } else if (unbacked > 0) {
        verdict = VERDICTS.NEVER_THERE;
        ask = "Count it and say why it was adjusted in";
        ev.push(`${unbacked} of the ${t.qty} put on-hand above the most that can exist.${has(t.pi_ref) ? ` It is tied to count ${t.pi_ref}, which does not clear it.` : " No receipt or transfer is behind them."}`);
      } else {
        verdict = VERDICTS.NEEDS_A_LOOK;
        ask = "Say why it was adjusted in";
      }
      split = { unbacked: round(unbacked), backed: round(t.qty - unbacked) };
    } else if (t.type === "ADJ_OUT") {
      const cancels = Math.min(t.qty, Math.max(0, L.netAdjBefore));
      if (cancels >= t.qty) {
        verdict = VERDICTS.CORRECTION;
        ask = "";
        ev.push(`This takes back out stock that earlier adjustments added (net was +${L.netAdjBefore} before it).`);
      } else if (sameDir.length + 1 >= c.repeatMin) {
        verdict = VERDICTS.USED_NOT_RECORDED;
        ask = "BOM or backflush problem. This one goes to purchasing, not inventory";
        ev.push(`Adjusted out ${sameDir.length + 1} times in ${c.repeatWindowDays} days (${round(sameDir.reduce((s, d) => s + Math.abs(d.net), 0) + t.qty)} total). Parts are being used without being recorded.`);
      } else if (near.length && !has(t.pi_ref) && t.qty <= 2 * near[0].qty) {
        const r = near[0];
        verdict = VERDICTS.RECEIVING_ERROR;
        ask = "Check the receipt against the packing slip";
        ev.push(`${r.ref} received ${r.qty} on ${r.date}, ${Math.abs(daysBetween(r.date, t.tran_date))} day(s) from this adjustment.`);
      } else if (has(t.pi_ref)) {
        verdict = VERDICTS.NEEDS_A_LOOK;
        ask = "The count came up short. Say why";
        ev.push(`Count ${t.pi_ref} found ${t.qty} fewer than the system had. Receipts cover them and nothing on record used them.`);
      } else {
        verdict = VERDICTS.SHOULD_BE_HERE;
        ask = "Go find it before it is written off, and say why it was adjusted out";
        ev.push("Receipts cover these and nothing on record used them.");
      }
      split = { unbacked: round(cancels), backed: round(t.qty - cancels) };
    } else { // HOLD_IN
      // What this document carried into hold from racks where unbacked
      // stock was sitting. Traced by location, not guessed from the total.
      const unbacked = Math.min(t.qty, Math.max(0, num(L.phantomMovedByDoc.get(t.ref_nbr))));
      split = { unbacked: round(unbacked), backed: round(t.qty - unbacked) };
      if (unbacked >= t.qty) {
        verdict = VERDICTS.NEVER_THERE;
        ask = "Confirm they are not there and say why they were moved";
      } else if (unbacked > 0) {
        verdict = VERDICTS.NEVER_THERE;
        ask = `Find the ${split.backed} that are real, confirm the other ${split.unbacked} are not there, and say why they were moved`;
      } else {
        verdict = VERDICTS.SHOULD_BE_HERE;
        ask = "Go find them and say why they were moved";
        ev.push("Receipts cover these.");
      }
      if (unbacked > 0) {
        const big = priorAdjIns.slice().sort((a, b) => b.net - a.net)[0];
        const at = priorAdjIns.filter(d => d.location && d.location === t.from_location).sort((a, b) => b.net - a.net)[0];
        const one = (d) => `${d.ref_nbr} on ${d.date}, +${d.net} at ${d.location || "no location"}`;
        ev.push(`${unbacked} of the ${t.qty} trace back to stock that adjustments added with no receipt${big ? ` (largest: ${one(big)}${at && at.ref_nbr !== big.ref_nbr ? `; keyed at this same rack: ${one(at)}` : (at ? ", keyed at this same rack" : "")})` : ""}.`);
      } else if (L.netAdjBefore > 0) {
        ev.push(`Adjustments have added ${L.netAdjBefore} more than they removed on this part, but none of it traces to ${t.from_location || "the rack these came from"}.`);
      }
      if (lastReceipt) ev.push(`Last receipt before the move: ${lastReceipt.ref}, ${lastReceipt.qty} on ${lastReceipt.date}.`);
    }

    if (priorAdjIns.length && t.type !== "HOLD_IN") {
      ev.push(`Earlier adjust-ins on this part: ${priorAdjIns.slice(-4).map(d => `${d.ref_nbr} ${d.date} +${d.net}${d.location ? " at " + d.location : ""}`).join("; ")}.`);
    }
    if (sameDir.length && t.type !== "HOLD_IN" && verdict !== VERDICTS.USED_NOT_RECORDED) ev.push(`${sameDir.length} other adjustment(s) the same direction on this part in the last ${c.repeatWindowDays} days.`);
    if (t.type !== "HOLD_IN") ev.push(paperworkMissing ? "No description on the document saying why." : `Description on the document: "${t.line_desc}"`);
    if (t.type === "HOLD_IN") ev.push(`Hold balance for this part per the ledger: ${L.holdBalance}.`);

    if (!c.historyComplete) {
      confidence = "low";
      note.push(`History incomplete: the ledger starts ${c.historyStart || L.firstDate || "partway"}, so stock and adjustments before that are not counted.`);
    }
    if (L.maxPossible < 0) {
      confidence = "low";
      note.push("More was used than was received inside the loaded history, so opening stock is missing from the math.");
    }

    // Where to look: where it came from, where it last landed, and the
    // racks the ledger still shows a balance in.
    const look = [];
    const add = (s) => { if (has(s) && !c.holdSet.has(up(s)) && !look.includes(s)) look.push(s); };
    add(t.from_location);
    if (near.length || (lastReceipt && (daysBetween(lastReceipt.date, t.tran_date) ?? 99) <= 7)) add("RECEIVING");
    if (lastReceipt && (daysBetween(lastReceipt.date, t.tran_date) ?? 99) <= 7) add(lastReceipt.location);
    for (const [loc, bal] of L.balanceAt) if (bal > 0) add(loc);
    if (t.type !== "HOLD_IN") add(t.location);

    return {
      verdict, confidence, ask, quiet: QUIET.has(verdict), split,
      evidence: {
        lines: ev, notes: note, whereToLook: look.slice(0, 6),
        totals: {
          received: L.received, receivedPo: L.receivedPo, manualReceipts: L.manualReceipts, transfersNet: L.transfersNet,
          used: L.used, usedProduction: L.usedProduction, usedSales: L.usedSales, usedOther: L.usedOther,
          adjIn: L.adjIn, adjOut: L.adjOut, netAdj: L.netAdj, netAdjBefore: L.netAdjBefore, netAdjAfter: L.netAdjAfter,
          maxPossible: L.maxPossible, ledgerOnHand: L.ledgerOnHand, holdBalance: L.holdBalance, lineCount: L.lineCount,
        },
        lastCount: L.lastCount, lastReceipt, nearReceipt: near[0] || null,
        priorAdjIns: priorAdjIns.slice(-8), repeats: sameDir.length,
        paperworkMissing, historyComplete: !!c.historyComplete, firstDate: L.firstDate,
      },
    };
  }

  /* ---------------- has it been fixed? ---------------- */

  // A flag is fixed when Acumatica shows it:
  //   HOLD_IN  -- that much has left hold since (moved back or adjusted out);
  //   ADJ_IN   -- NEVER THERE: later adjustments took it back out;
  //               any other verdict: a count posted after it;
  //   ADJ_OUT  -- a count posted after it, or it was adjusted back in.
  // Everything that touched the part afterwards is returned as activity.
  function checkFixed(flag, lines, cfg) {
    const c = cfgOf(cfg);
    const after = sortLines(live(lines)).filter(l => l.ref_nbr !== flag.ref_nbr && (
      String(l.tran_date) > String(flag.tran_date) ||
      (String(l.tran_date) === String(flag.tran_date) && String(l.created_on || "") > String(flag.created_on || ""))));
    let leftHold = 0, adjNet = 0, adjNetHere = 0, counted = null;
    const activity = [];
    const perDoc = new Map();                          // net exit from hold per document
    for (const l of after) {
      const k = classify(l);
      const inHold = c.holdSet.has(up(l.location));
      if (inHold) { const d = perDoc.get(l.ref_nbr) || { out: 0, in: 0 }; if (k.signed < 0) d.out += -k.signed; else d.in += k.signed; perDoc.set(l.ref_nbr, d); }
      if (k.kind === "adjustment") { adjNet += k.signed; if (up(l.location) === up(flag.location)) adjNetHere += k.signed; }
      if (has(l.pi_ref)) counted = { pi_ref: l.pi_ref, date: l.tran_date };
      if (k.kind === "adjustment" || has(l.pi_ref) || inHold || c.holdSet.has(up(l.to_location))) {
        activity.push({ ref_nbr: l.ref_nbr, date: l.tran_date, kind: k.kind, qty: k.signed, location: l.location || "", to_location: l.to_location || "", created_by: l.created_by || "", pi_ref: l.pi_ref || "" });
      }
    }
    // A document that takes stock out of one hold location and puts it in
    // another has not taken it out of hold.
    for (const d of perDoc.values()) leftHold += Math.max(0, d.out - d.in);
    let fixed = false, how = "";
    const q = num(flag.qty);
    if (flag.type === "HOLD_IN") {
      if (leftHold >= q) { fixed = true; how = `${round(leftHold)} left hold since`; }
    } else if (flag.type === "ADJ_IN") {
      if (flag.verdict === VERDICTS.NEVER_THERE && -adjNet >= num((flag.split && flag.split.unbacked) || q)) { fixed = true; how = `adjusted back out (${round(adjNet)})`; }
      else if (counted) { fixed = true; how = `counted ${counted.pi_ref} on ${counted.date}`; }
    } else {
      if (has(flag.pi_ref)) { fixed = true; how = `already counted (${flag.pi_ref}); needs a reason only`; }
      else if (counted) { fixed = true; how = `counted ${counted.pi_ref} on ${counted.date}`; }
      else if (adjNetHere >= q) { fixed = true; how = `adjusted back in at ${flag.location || "the same rack"} (+${round(adjNetHere)})`; }
    }
    return { fixed, how, activity: activity.slice(-12), leftHold: round(leftHold), adjNet: round(adjNet), counted };
  }

  /* ---------------- email ---------------- */

  // Wording rules (Dylan's): time-of-day greeting, no name to a group,
  // key fact first, one ask, every email asks why, full document
  // numbers, ends "Thank you," with nothing under it.
  function greeting(now) {
    const d = now instanceof Date ? now : new Date();
    return d.getHours() < 12 ? "Good morning," : "Good afternoon,";
  }
  function whenText(iso, now) {
    const d = now instanceof Date ? now : new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    if (String(iso).slice(0, 10) === today) return "today";
    const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `on ${+m[2]}/${+m[3]}` : "";
  }
  function listText(arr) {
    const a = (arr || []).filter(Boolean);
    if (a.length <= 1) return a[0] || "";
    return a.slice(0, -1).join(", ") + " and " + a[a.length - 1];
  }

  function wasWere(q) { return num(q) === 1 ? "was" : "were"; }
  function itThey(q) { return num(q) === 1 ? "it was" : "they were"; }

  // HOW THE EMAILS READ (12/15 rework, after Dylan's "plz locate them").
  // The ask comes first, once, at the top: locate it, count it, or say
  // why. Then each item is the part number and description (so it can be
  // found on the shelf) and one line of facts: how many, from where, to
  // where, when, on which document, and how much is left to use. No
  // verdicts, no "our system flagged".
  function shortDesc(desc) {
    const t = String(desc || "").replace(/\s+/g, " ").trim();
    if (t.length <= 40) return t;
    const cut = t.slice(0, 40), sp = cut.lastIndexOf(" ");
    return (sp > 20 ? cut.slice(0, sp) : cut).replace(/[,\s-]+$/, "");
  }
  function partHead(pn, desc) { const d = shortDesc(desc); return d ? `${pn} - ${d}` : String(pn); }
  function kindOf(f) { return f.type === "COUNT_CHECK" ? "count" : f.type === "ADJ_IN" ? "adjin" : f.type === "ADJ_OUT" ? "adjout" : "locate"; }
  // One line of facts about a flag.
  function moveText(f, now) {
    const w = whenText(f.tran_date, now);
    if (f.type === "COUNT_CHECK") return countText(f);
    if (f.type === "HOLD_IN") return `${f.qty} moved ${f.from_location ? `from ${f.from_location} ` : ""}to ${f.to_location || f.location || "hold"} ${w} on ${f.ref_nbr}.`;
    if (f.type === "STUCK") return `${f.qty} on hand but not in a usable location.`;
    return `${f.qty} adjusted ${f.type === "ADJ_IN" ? "in" : "out"}${f.location ? ` at ${f.location}` : ""} ${w} on ${f.ref_nbr}.`;
  }
  function flagBlock(f, now) { return `${partHead(f.pn, f.desc)}\n${moveText(f, now)}`; }
  // COUNT CHECKS. What a flag from lib/inv-count-checks.js asks for. The
  // sentences are written when the flag is made and kept in its evidence:
  // what the system shows, what happened, and the ask. Never what the
  // count is expected to be.
  function countOf(f) { return (f && f.evidence && f.evidence.count) || { rows: [], happened: "" }; }
  // Double counts, mix-ups and hold mistakes first. An adjust-out to zero is
  // always "100% off", so removals (and total_off) go after them; inside
  // each group the biggest percent off leads, then pieces.
  function countOrder(a, b) {
    const last = (f) => (/^(removed|total_off)$/.test(countOf(f).check) ? 1 : 0);
    return (last(a) - last(b)) || (num(countOf(b).pct) - num(countOf(a).pct)) || (num(b.qty) - num(a.qty)) || (a.pn < b.pn ? -1 : 1);
  }
  function countText(f) {
    const c = countOf(f), rows = c.rows || [];
    const shows = rows.length > 4 ? "" : listText(rows.map(r => `${r.location} shows ${r.system}`)) + ".";
    const list = rows.map(r => r.location);
    const ask = list.length > 1
      ? `Please count ${rows.length > 4 ? rows.map(r => `${r.location} (shows ${r.system})`).join(", ") : listText(list)} and reply with the quantity for each location.`
      : `Please count ${list[0] || "it"} and reply with what is there.`;
    return [shows, c.happened, ask].filter(Boolean).join(" ") + (f.emailed_at ? ` Asked before, on ${mdText(f.emailed_at)}.` : "");
  }
  function mdText(iso) {
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return "";
    return new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "numeric", day: "numeric" }).format(new Date(t));
  }
  // Older name, kept for callers: the part and what happened, on one line.
  function factSentence(f, now) { return `${partHead(f.pn, f.desc)}: ${moveText(f, now)}`; }
  // The one ask at the top of an email, by what is in it.
  function introFor(kinds, n) {
    const k = [...new Set(kinds)];
    const one = n === 1;
    if (k.length === 1 && k[0] === "locate") return one
      ? "Can you please locate the part below and let me know why it was moved? If it is located, move it back so it shows as available."
      : "Can you please locate the parts below and let me know why they were moved? If they are located, move them back so they show as available.";
    if (k.length === 1 && k[0] === "adjin") return one
      ? "Can you please count the location below and let me know why it was adjusted in?"
      : "Can you please count the locations below and let me know why they were adjusted in?";
    if (k.length === 1 && k[0] === "count") return one ? "Can you please count the part below?" : "Can you please count the parts below?";
    if (k.length === 1 && k[0] === "adjout") return one
      ? "Can you please let me know why the part below was adjusted out?"
      : "Can you please let me know why the parts below were adjusted out?";
    return "Can you please look into the items below and let me know why each one was moved or adjusted? Locate anything in hold, and if it is located, move it back so it shows as available. Count anything adjusted in.";
  }
  const AUTO = "This is an automated message.";
  const COUNT_HOW = "For anything under Please count, reply with the item number and the quantity for each location. If a location is empty, put 0.";
  // Kept for older callers and tests.
  const AUTO_ONE = AUTO, AUTO_MANY = AUTO;
  function opening(now, kinds, n, followUp) {
    return [greeting(now), "", `${AUTO}${followUp ? " Following up on this one." : ""} ${introFor(kinds, n)}`];
  }
  function subjectFor(f) {
    if (f.type === "HOLD_IN") return `Please locate ${f.pn} - ${f.qty} moved to ${f.to_location || f.location || "hold"}`;
    if (f.type === "STUCK") return `Please locate ${f.pn} - ${f.qty} not in a usable location`;
    if (f.type === "COUNT_CHECK") return `Please count ${f.pn} at ${listText((countOf(f).rows || []).map(r => r.location))}`;
    if (f.type === "ADJ_IN") return `Please count ${f.pn} - ${f.qty} adjusted in${f.location ? " at " + f.location : ""}`;
    return `${f.pn} - ${f.qty} adjusted out${f.location ? " at " + f.location : ""}`;
  }
  function emailFor(f, opts) {
    const o = opts || {};
    const lines = opening(o.now, [kindOf(f)], 1, o.followUp).concat(["", flagBlock(f, o.now), "", "Thank you,"]);
    return { subject: (o.followUp ? "Follow up: " : "") + subjectFor(f), body: lines.join("\n") };
  }

  /* ---------------- run-out risk (pure) ---------------- */

  // THE POINT OF THE PAGE. Stock that is in the building but not in a
  // usable location does not count as available, so the planner (and the
  // line) see a shortage that is not real.
  //   part  -- { onHand: available now, daily: use per workday, ltWeeks }
  //   stuck -- pieces on hand that are in no usable location (hold etc.)
  // Cover is in WORKDAYS. Levels, worst first:
  //   out     nothing available, and the stuck stock would put some back
  //   urgent  runs out within urgentCoverDays
  //   short   runs out before a new order could arrive (lead time), so the
  //           stuck stock is the only thing that can cover it
  function riskOf(part, stuck, cfg) {
    const c = cfgOf(cfg);
    const p = part || {};
    const daily = num(p.daily), avail = num(p.onHand), s = Math.max(0, num(stuck));
    const leadDays = Math.round(num(p.ltWeeks) * 5);
    if (!(daily > 0)) return { level: null, rank: 9, avail, daily, stuck: s, cover: null, coverIfReleased: null, leadDays };
    const cover = Math.max(0, avail) / daily;
    const coverIfReleased = Math.max(0, avail + s) / daily;
    let level = null;
    if (s > 0 && coverIfReleased - cover >= c.riskMinGainDays) {
      if (avail <= 0) level = "out";
      else if (cover <= c.urgentCoverDays) level = "urgent";
      else if (cover <= Math.max(leadDays, c.riskCoverDays)) level = "short";
      // A part the line touches a few times a year can be at zero without anyone waiting on it today.
      if ((level === "out" || level === "urgent") && daily * c.urgentCoverDays < c.urgentMinUse) level = "short";
    }
    const r1 = (n) => Math.round(n * 10) / 10;
    return { level, rank: level === "out" ? 0 : level === "urgent" ? 1 : level === "short" ? 2 : 9, avail, daily, stuck: s, cover: r1(cover), coverIfReleased: r1(coverIfReleased), leadDays };
  }
  // The same question the other way round: stock that was adjusted IN and
  // never counted is being relied on. How long does the part last if those
  // pieces are not really there?
  function coverWithout(part, qty) {
    const p = part || {};
    const daily = num(p.daily);
    if (!(daily > 0)) return null;
    return Math.round((Math.max(0, num(p.onHand) - num(qty)) / daily) * 10) / 10;
  }
  // One sentence for a part the line needs. r is a riskOf result plus
  // { pn, inHold (true when the ledger puts the stuck stock in a hold
  // location), lastRef, lastDate }.
  // A part with stock in hold: where it is, then what is left to use.
  // It does not say when the part "runs out", because an open PO may land
  // first. "Needed today" only when nothing is available and the line uses it.
  function haveText(r) {
    const days = (r.cover == null || !(r.daily > 0)) ? null : Math.max(1, Math.round(r.cover));
    if (!(r.avail > 0)) return r.daily > 0 ? "0 available, needed today." : "0 available.";
    const base = days == null ? `${r.avail} available` : `${r.avail} available, about ${days} day${days === 1 ? "" : "s"} of use`;
    return r.level === "urgent" ? `${base}, needed this week.` : `${base}.`;
  }
  function riskWhere(r, now) {
    const q = r.stuck;
    if (r.inHold && r.lastRef) return `${q} in ${r.lastTo || "hold"}, moved ${r.lastFrom ? `from ${r.lastFrom} ` : ""}${whenText(r.lastDate, now)} on ${r.lastRef}.`;
    if (r.inHold) return `${q} in hold.`;
    return `${q} on hand but not in a usable location.`;
  }
  function riskBlock(r, now) { return `${partHead(r.pn, r.desc)}\n${riskWhere(r, now)} ${haveText(r)}`; }
  function riskSentence(r, now) { return riskBlock(r, now); }
  function emailForRisk(r, opts) {
    const o = opts || {};
    const lines = opening(o.now, ["locate"], 1, o.followUp).concat(["", riskBlock(r, o.now), "", "Thank you,"]);
    return { subject: `Please locate ${r.pn} - ${r.stuck} ${r.inHold ? "in hold" : "not usable"}, ${Math.max(0, num(r.avail))} available`, body: lines.join("\n") };
  }

  /* ---------------- documents (pure) ---------------- */

  // One row per document: a transfer into hold with 44 parts is one thing
  // to ask about, not 44. Hold moves and adjustments on the same reference
  // number stay separate. STUCK flags have no document and are left out.
  function groupDocs(flags) {
    const by = new Map();
    for (const f of flags || []) {
      if (f.type === "STUCK" || f.type === "COUNT_CHECK" || !has(f.ref_nbr)) continue;
      const kind = f.type === "HOLD_IN" ? "hold" : "adjustment";
      const k = `${f.ref_nbr}::${kind}`;
      if (!by.has(k)) by.set(k, { id: k, ref_nbr: f.ref_nbr, kind, tran_date: f.tran_date, created_by: f.created_by || "", to: f.to_location || f.location || "", flags: [] });
      const d = by.get(k);
      d.flags.push(f);
      if (String(f.tran_date) < String(d.tran_date)) d.tran_date = f.tran_date;
    }
    const out = [...by.values()];
    for (const d of out) {
      d.parts = d.flags.length;
      d.pieces = round(d.flags.reduce((s, f) => s + num(f.qty), 0));
      d.value = round(d.flags.reduce((s, f) => s + num(f.value), 0));
      d.open = d.flags.filter(f => f.status !== "closed").length;
      d.notEmailed = d.flags.filter(f => f.status === "open").length;
      d.noReason = d.flags.filter(f => f.status !== "closed" && !has(f.reason)).length;
      d.notFixed = d.flags.filter(f => f.status !== "closed" && !f.fixed_at).length;
    }
    return out;
  }
  // How a document reads in an email: the document, then each part with
  // its description (up to maxParts, most urgent first as passed in).
  function docKinds(doc, flags) { return doc.kind === "hold" ? ["locate"] : [...new Set((flags || doc.flags).map(kindOf))]; }
  function docLines(doc, flags, now, maxParts) {
    const fl = flags || doc.flags;
    const w = whenText(doc.tran_date, now);
    const n = fl.length, max = maxParts || 12;
    if (n === 1) return { head: partHead(fl[0].pn, fl[0].desc), items: [moveText(fl[0], now)], more: 0 };
    const types = [...new Set(fl.map(f => f.type))];
    const oneWay = doc.kind !== "hold" && types.length === 1 ? (types[0] === "ADJ_IN" ? "in" : "out") : "";
    const head = doc.kind === "hold" ? `${doc.ref_nbr} - ${n} parts moved to ${doc.to || "hold"} ${w}` : `${doc.ref_nbr} - ${n} parts adjusted${oneWay ? " " + oneWay : ""} ${w}`;
    const items = fl.slice(0, max).map(f => {
      const d = shortDesc(f.desc);
      const what = `${f.qty} of ${f.pn}${d ? ` (${d})` : ""}`;
      if (doc.kind === "hold") return `${what}${f.from_location ? ` from ${f.from_location}` : ""}`;
      return `${what}${oneWay ? "" : ` adjusted ${f.type === "ADJ_IN" ? "in" : "out"}`}${f.location ? ` at ${f.location}` : ""}`;
    });
    return { head, items, more: Math.max(0, n - max) };
  }
  function docText(doc, flags, now, maxParts) {
    const t = docLines(doc, flags, now, maxParts);
    return [t.head].concat(t.items, t.more ? [`and ${t.more} more part${t.more === 1 ? "" : "s"} on the same document`] : []).join("\n");
  }
  function emailForDoc(doc, opts) {
    const o = opts || {};
    const fl = o.flags || doc.flags.filter(f => f.status !== "closed");
    const kinds = docKinds(doc, fl);
    const lines = opening(o.now, kinds, fl.length, o.followUp).concat(["", docText(doc, fl, o.now, 40), "", "Thank you,"]);
    const nP = `${fl.length} part${fl.length === 1 ? "" : "s"}`;
    const subject = doc.kind === "hold" ? `Please locate - ${doc.ref_nbr} - ${nP} moved to ${doc.to || "hold"}`
      : kinds.length === 1 && kinds[0] === "adjin" ? `Please count - ${doc.ref_nbr} - ${nP} adjusted in` : `${doc.ref_nbr} - ${nP} adjusted`;
    return { subject: `${o.followUp ? "Follow up: " : ""}${subject}`, body: lines.join("\n") };
  }

  /* ---------------- the daily email ---------------- */

  // One message, numbered straight through so a reply can say
  // "3: found at LM0404". Sections, in order:
  //   urgent     parts the line is out of (or about to be) with stock stuck
  //   countChecks  locations to count (lib/inv-count-checks.js). A part that
  //              is also under urgent carries its count on that item.
  // The daily email sends urgent and countChecks only. The rest are still
  // built here for callers that pass them:
  //   fresh      documents not yet sent to inventory
  //   followUps  sent, no reason back after the follow-up window
  //   notFixed   a reason came back but Acumatica still shows it
  // Returns { subject, body, count, lines: [{ n, section, action, keys,
  // items: [{ key, pn }], key, pn, ref_nbr }] }. `action` is what to
  // record for every key once the email has gone: "emailed" the first
  // time, "followup" after that.
  function buildDigest(sections, opts) {
    const o = opts || {};
    const d = o.now instanceof Date ? o.now : new Date();
    const s = sections || {};
    const urgent = s.urgent || [], fresh = s.fresh || [], followUps = s.followUps || [], notFixed = s.notFixed || [], counts = s.countChecks || [];
    const total = urgent.length + counts.length + fresh.length + followUps.length + notFixed.length;
    const kinds = urgent.length ? ["locate"] : [];
    for (const it of fresh.concat(followUps, notFixed)) kinds.push(...docKinds(it.doc, it.flags));
    if (!kinds.length && counts.length) kinds.push("count");
    const out = opening(d, kinds.length ? kinds : ["locate"], Math.max(total, 2), false);
    if (counts.length || urgent.some(r => r.count)) out[out.length - 1] += " " + COUNT_HOW;
    const map = [], sheet = [];
    let n = 0;
    // This email can sit in Drafts overnight before it goes out, so it
    // always gives the date and never says "today".
    const dated = new Date(0);
    const add = (section, item, text) => {
      n++;
      const keys = item.keys || (item.flags ? item.flags.map(f => f.key) : []);
      // Which part each key is, so an answer about one part of a document can be filed on that part alone.
      const items = item.flags ? item.flags.map(f => ({ key: f.key, pn: f.pn })) : keys.map(k => ({ key: k, pn: item.pn || null }));
      map.push({ n, section, items, action: item.action || (section === "fresh" ? "emailed" : "followup"), keys, key: keys[0] || null, pn: item.pn || (item.flags && item.flags.length === 1 ? item.flags[0].pn : null), ref_nbr: item.ref_nbr || (item.doc && item.doc.ref_nbr) || item.lastRef || null });
      out.push("", `${n}. ${text}`);
    };
    const onSheet = (f) => { const c = countOf(f); sheet.push({ n, pn: f.pn, desc: shortDesc(f.desc), key: f.key, asked: f.emailed_at ? mdText(f.emailed_at) : null, rows: (c.rows || []).map(r => ({ location: r.location, system: r.system, check: r.check || c.short || "" })) }); };
    if (urgent.length) { out.push("", "Needed on the line:"); for (const r of urgent) { add("urgent", r, riskBlock(r, dated) + (r.count ? `\n${countText(r.count)}` : "")); if (r.count) onSheet(r.count); } }
    if (counts.length) { out.push("", "Please count:"); for (const f of counts) { add("countChecks", { keys: [f.key], pn: f.pn, ref_nbr: f.ref_nbr, action: f.emailed_at ? "followup" : "emailed" }, flagBlock(f, dated)); onSheet(f); } }
    const holds = fresh.filter(it => it.doc.kind === "hold"), adjs = fresh.filter(it => it.doc.kind !== "hold");
    if (holds.length) { out.push("", "Moved to hold:"); for (const it of holds) add("fresh", it, docText(it.doc, it.flags, dated, o.maxParts)); }
    if (adjs.length) { out.push("", "Adjusted:"); for (const it of adjs) add("fresh", it, docText(it.doc, it.flags, dated, o.maxParts)); }
    if (followUps.length) { out.push("", "Still waiting on a reason:"); for (const it of followUps) add("followUps", it, docText(it.doc, it.flags, dated, o.maxParts)); }
    if (notFixed.length) {
      out.push("", "Answered, but Acumatica still shows it:");
      for (const it of notFixed) add("notFixed", it, `${docText(it.doc, it.flags, dated, o.maxParts)}\nCan you let me know why this is still showing?`);
    }
    out.push("", "Thank you,");
    return { subject: `Adjustments and hold moves to look into - ${d.getMonth() + 1}/${d.getDate()}`, body: out.join("\n"), lines: map, count: total, sheet };
  }

  // AN EMAIL OF HAND-PICKED ITEMS (the tab's "Draft selected"). Same
  // shape as the daily email, so a reply files the same way:
  //   parts  -- riskOf results with pn, desc, inHold, lastRef, lastDate,
  //             lastFrom, lastTo, keys
  //   docs   -- { doc, flags } (groupDocs rows and their open flags)
  //   flags  -- single flags (adjusted in, not counted)
  // A flag already covered by a selected document is not asked twice.
  // The subject carries the time so a reply can be told apart from the
  // daily email's.
  function buildSelection(sel, opts) {
    const o = opts || {};
    const d = o.now instanceof Date ? o.now : new Date();
    const s = sel || {};
    const parts = s.parts || [], docs = s.docs || [];
    const inDocs = new Set(docs.flatMap(it => (it.flags || []).map(f => f.key)));
    const singles = (s.flags || []).filter(f => !inDocs.has(f.key));
    const total = parts.length + docs.length + singles.length;
    const kinds = (parts.length ? ["locate"] : []).concat(...docs.map(it => docKinds(it.doc, it.flags)), singles.map(kindOf));
    const out = opening(d, kinds.length ? kinds : ["locate"], total, false);
    const map = [];
    let n = 0;
    const dated = new Date(0);
    const add = (section, keys, items, text, ref, pn, action) => {
      n++;
      map.push({ n, section, action, keys, items, key: keys[0] || null, pn: pn || null, ref_nbr: ref || null });
      out.push("", `${total > 1 ? n + ". " : ""}${text}`);
    };
    const head = (t) => { if (total > 1) out.push("", t); };
    if (parts.length) {
      head("Parts in hold:");
      for (const r of parts) add("parts", r.keys || [], (r.keys || []).map(k => ({ key: k, pn: r.pn })), riskBlock(r, dated), r.lastRef || null, r.pn, r.action || "emailed");
    }
    const addDoc = (it) => add("docs", it.flags.map(f => f.key), it.flags.map(f => ({ key: f.key, pn: f.pn })), docText(it.doc, it.flags, dated, o.maxParts || 40), it.doc.ref_nbr, it.flags.length === 1 ? it.flags[0].pn : null, it.flags.every(f => f.emailed_at) ? "followup" : "emailed");
    const hd = docs.filter(it => it.doc.kind === "hold"), ad = docs.filter(it => it.doc.kind !== "hold");
    if (hd.length) { head("Moved to hold:"); hd.forEach(addDoc); }
    if (ad.length || singles.length) head("Adjusted:");
    ad.forEach(addDoc);
    if (singles.length) {
      for (const f of singles) add("flags", [f.key], [{ key: f.key, pn: f.pn }], flagBlock(f, dated), f.ref_nbr, f.pn, f.emailed_at ? "followup" : "emailed");
    }
    out.push("", "Thank you,");
    const h = d.getHours(), mm = String(d.getMinutes()).padStart(2, "0");
    const at = `${d.getMonth() + 1}/${d.getDate()} ${h % 12 || 12}:${mm} ${h < 12 ? "AM" : "PM"}`;
    const allLocate = kinds.length > 0 && kinds.every(k => k === "locate");
    const nParts = parts.length + docs.reduce((a, it) => a + (it.flags || []).length, 0) + singles.length;
    return { subject: allLocate ? `Please locate - ${nParts} part${nParts === 1 ? "" : "s"} in hold - ${at}` : `Adjustments and hold moves to look into - ${at}`, body: out.join("\n"), lines: map, count: n };
  }

  // Words Dylan never uses in his own emails. The test suite runs every
  // generated email through this.
  const BANNED = [/\bassembl(y|ies)\b/i, /\bhaha\b/i, /just say the word/i, /the good news is/i, /\bshould\b/i, /that one is on us/i, /^hi\b/im];
  function emailViolations(body) {
    const out = [];
    for (const re of BANNED) if (re.test(body)) out.push(String(re));
    if (!/^Good (morning|afternoon),/.test(body)) out.push("greeting");
    if (!/Thank you,\s*$/.test(body)) out.push("closing");
    if ((body.match(/thank/gi) || []).length !== 1) out.push("thanks-count");
    if (!/\bwhy\b/i.test(body)) out.push("no-why");
    return out;
  }

  // Most urgent first: fewest days of cover (unknown last), then dollars.
  function rankFlags(flags, coverByPn) {
    const cov = (f) => { const v = coverByPn && coverByPn[f.pn]; return (v == null || !Number.isFinite(Number(v))) ? 1e9 : Number(v); };
    return (flags || []).slice().sort((a, b) => (cov(a) - cov(b)) || (num(b.value) - num(a.value)));
  }
  // What goes in today's email. Pure: the caller supplies today's date,
  // days of cover per part, and the risk list (riskOf results carrying
  // pn, keys, inHold, lastRef, lastDate, createdBy).
  function pickDigest(flags, opts) {
    const o = opts || {};
    const c = cfgOf(o.cfg);
    const today = o.todayIso;
    const max = o.max || 10;
    const all = (flags || []).filter(f => f.status !== "closed");
    // Documents purchasing entered itself are not sent to inventory to explain.
    const own = new Set((c.ownUsers || []).map(u => String(u).toLowerCase()));
    const mine = (f) => own.has(String(f.created_by || "").toLowerCase());
    const live = all.filter(f => !mine(f) && f.type !== "COUNT_CHECK");
    const byKey = new Map(all.map(f => [f.key, f]));
    const cov = (f) => { const v = o.coverByPn && o.coverByPn[f.pn]; return (v == null || !Number.isFinite(Number(v))) ? 1e9 : Number(v); };

    // 1. The line needs it: every day until it is fixed, whatever was sent before.
    const urgent = [];
    const urgentKeys = new Set();
    for (const r of (o.risks || []).slice().sort((a, b) => (a.rank - b.rank) || (num(a.cover) - num(b.cover)) || (b.daily - a.daily))) {
      if (r.level !== "out" && r.level !== "urgent") continue;
      const fl = (r.keys || []).map(k => byKey.get(k)).filter(f => f && !f.fixed_at && !mine(f));
      if (!fl.length) continue;
      if (urgent.length >= (o.maxUrgent || 15)) break;
      for (const f of fl) urgentKeys.add(f.key);
      urgent.push(Object.assign({}, r, { keys: fl.map(f => f.key), action: fl.every(f => f.emailed_at) ? "followup" : "emailed" }));
    }

    // Locations to count: everything not answered yet, new or asked before,
    // in countOrder. One the line needs too goes on that item.
    const toCount = all.filter(f => f.type === "COUNT_CHECK" && !has(f.reason) && !f.fixed_at)
      .sort(countOrder);
    for (const r of urgent) {
      const f = toCount.find(x => x.pn === r.pn);
      if (!f) continue;
      r.count = f; r.keys = r.keys.concat(f.key);
      if (f.emailed_at) r.action = "followup";
    }
    const merged = new Set(urgent.filter(r => r.count).map(r => r.count.key));
    const waiting = toCount.filter(f => !merged.has(f.key));
    const countChecks = waiting.slice(0, c.countCheck.maxItems);

    // 2-4. Documents, most urgent part first inside each, then by dollars.
    const rest = live.filter(f => !urgentKeys.has(f.key) && f.type !== "STUCK");
    const asItems = (pred) => groupDocs(rest.filter(pred))
      .map(doc => ({ doc, flags: doc.flags.slice().sort((a, b) => (cov(a) - cov(b)) || (num(b.value) - num(a.value))) }))
      .sort((a, b) => (cov(a.flags[0]) - cov(b.flags[0])) || (b.doc.value - a.doc.value))
      .slice(0, max);
    const fresh = asItems(f => f.status === "open" && !f.fixed_at && f.verdict !== VERDICTS.USED_NOT_RECORDED);
    const followUps = asItems(f => needsFollowUp(f, today, c) && !has(f.reason) && num(f.followup_count) < 2);
    // Answered but Acumatica still shows it: ask again a week after the
    // answer, and then once a week (a re-ask moves emailed_at forward).
    const lastTouch = (f) => [f.answered_at, f.emailed_at].map(x => String(x || "").slice(0, 10)).sort().pop();
    const notFixed = asItems(f => f.status === "answered" && !f.fixed_at && lastTouch(f) && (daysBetween(lastTouch(f), today) ?? 0) >= (o.notFixedDays || 7));
    // What comes to purchasing instead of inventory: two follow-ups with
    // no reason, BOM-type flags, and purchasing's own documents.
    const forOwner = live.filter(f => !urgentKeys.has(f.key) && ((!has(f.reason) && num(f.followup_count) >= 2 && needsFollowUp(f, today, c)) || (f.status === "open" && f.verdict === VERDICTS.USED_NOT_RECORDED)))
      .concat(all.filter(f => mine(f) && !has(f.reason) && f.type !== "COUNT_CHECK"));
    return { urgent, countChecks, countsWaiting: waiting.length - countChecks.length, fresh, followUps, notFixed, forOwner };
  }

  /* ---------------- status helpers ---------------- */

  function daysOpen(flag, nowIso) { return Math.max(0, daysBetween(flag.tran_date, nowIso) || 0); }
  function needsFollowUp(flag, nowIso, cfg) {
    const c = cfgOf(cfg);
    if (flag.status !== "emailed" || !flag.emailed_at) return false;
    return workdaysBetween(String(flag.emailed_at).slice(0, 10), nowIso) >= c.followUpWorkdays;
  }
  // Both must be true to close on the normal path.
  function canClose(flag) { return has(flag.reason) && !!flag.fixed_at; }

  return {
    DEFAULTS, VERDICTS, QUIET, cfgOf, classify, normDocType, sortLines, live,
    findTriggers, isMaterial, ledger, investigate, checkFixed,
    emailFor, emailForDoc, emailForRisk, buildDigest, buildSelection, pickDigest, rankFlags, emailViolations, subjectFor, greeting,
    riskOf, coverWithout, riskSentence, riskBlock, flagBlock, partHead, shortDesc, introFor, countText, countOf, countOrder, groupDocs, docText, isMaterialOrNeeded,
    daysOpen, needsFollowUp, canClose, daysBetween, workdaysBetween,
  };
});
