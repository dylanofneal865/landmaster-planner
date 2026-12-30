/* =====================================================
   lib/order-rules.js -- SUPPLIER ORDER RULES (pure, no DOM, no DB)

   Rules a supplier puts on a whole PO, which a single part's MOQ and
   pack size can't express. Used by the queue (js/03-calc.js, per-part
   rounding) and the Draft Order drawer (js/20-draft-order.js, whole-PO
   check). Everything here only ever RAISES a quantity.

   Source for Spencer: their MOQ workbook ("Whisper.xlsx": Non-Family
   tools, Family tools, Hoods). Keys are supplierKey() values.

   single   { moq, skid }            meet the MOQ, ship full skids
   equal    { each }                 one shot makes both parts: equal qtys,
                                     at least `each` of each
   combined { total, step, minEach } any mix, `total` per PO, whole steps,
                                     at least minEach of each part ordered
   ===================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.OrderRules = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const RULES = {
    "spencer industries": {
      name: "Spencer",
      single: {
        "18072":   { moq: 250, skid: 52 },
        "18075":   { moq: 300, skid: 150 },
        "18168":   { moq: 500, skid: 50 },
        "18215":   { moq: 150, skid: 25 },
        "18542":   { moq: 100, skid: 100 },
        "18793":   { moq: 50,  skid: 50 },
        "19451":   { moq: 300, skid: 24 },
        "19453":   { moq: 240, skid: 120 },
        "19517":   { moq: 150, skid: 25 },
        "2-18337": { moq: 150, skid: 300 },
      },
      groups: [
        { type: "equal", name: "Fender tops",        pns: ["18508", "18509"], each: 150 },
        { type: "equal", name: "Rear fenders 56",    pns: ["18162", "18163"], each: 75 },
        { type: "equal", name: "Front fenders 56",   pns: ["18166", "18167"], each: 150 },
        { type: "equal", name: "CVT covers 18792/19959", pns: ["18792", "19959"], each: 50 },
        // On the Family tab with no MOQ filled in: equal sets only.
        { type: "equal", name: "CVT covers L5",      pns: ["18901", "18796"], each: 0,
          note: "Spencer's sheet has no MOQ for these" },
        // The sheet says equal sets, but past POs were not equal and XL
        // use is a fraction of standard. Hold the 500 total, not the split.
        { type: "combined", name: "Seat surrounds",  pns: ["19450", "19602"], total: 500, step: 10, unit: "boxes", minEach: {},
          note: "Confirm the mix with Spencer: their sheet says equal sets" },
        { type: "combined", name: "Hoods", pns: ["18428", "18431", "18434", "19630", "CP00011"], total: 252, step: 18,
          minEach: { "18428": 72, "18431": 72, "18434": 108, "19630": 72, "CP00011": 72 } },
      ],
    },
  };

  const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const up = (q, step) => Math.ceil(q / step - 1e-9) * step;

  function forSupplier(key) { return key && has(RULES, key) ? RULES[key] : null; }

  // Per-part floor + rounding for the queue's suggested qty. 0 stays 0.
  function roundPart(key, pn, qty) {
    const r = forSupplier(key);
    const q = num(qty);
    if (!r || q <= 0) return qty;
    if (has(r.single, pn)) return up(Math.max(q, r.single[pn].moq), r.single[pn].skid);
    const g = r.groups.find(x => x.pns.includes(pn));
    if (!g) return qty;
    if (g.type === "equal") return Math.max(q, g.each);
    return up(Math.max(q, num(g.minEach[pn])), g.step);
  }

  // Workdays of supply (on hand + on PO + this order). null when no usage.
  function cover(stat, qty) {
    const d = num(stat && stat.daily);
    return d > 0 ? (num(stat.onHand) + num(stat.onPO) + num(qty)) / d : null;
  }

  // Lowest cover first; the mix whose first part to run out lasts longest
  // wins, then the second, and so on.
  function better(a, b) {
    for (let i = 0; i < a.length; i++) {
      if (Math.abs(a[i] - b[i]) > 1e-9) return a[i] > b[i];
    }
    return false;
  }

  // Try every legal mix that brings the group to its minimum and keep the
  // one that buys the least, then pushes the next forced order out furthest.
  function fillCombined(g, base, stats) {
    const sum = g.pns.reduce((s, pn) => s + num(base[pn]), 0);
    if (sum >= g.total) return { ...base };
    const usable = g.pns.filter(pn => stats[pn] && stats[pn].canFill && num(stats[pn].daily) > 0);
    if (!usable.length) return null;
    let bestMix = null, bestScore = null, bestTotal = Infinity;
    const mix = { ...base };
    const walk = (i, left) => {
      if (i === usable.length) {
        if (left > 0) return;
        const score = usable.map(pn => cover(stats[pn], mix[pn])).sort((x, y) => x - y);
        const total = g.pns.reduce((s, pn) => s + num(mix[pn]), 0);
        if (total < bestTotal || (total === bestTotal && better(score, bestScore))) {
          bestTotal = total; bestScore = score; bestMix = { ...mix };
        }
        return;
      }
      const pn = usable[i], b = num(base[pn]);
      const top = up(Math.max(left, b > 0 ? 0 : num(g.minEach[pn])), g.step);
      for (let add = 0; add <= top; add += g.step) {
        if (add > 0 && b + add < num(g.minEach[pn])) continue;
        // Never overshoot by more than opening this part requires.
        if (add > 0 && add > left && !(b === 0 && add === up(num(g.minEach[pn]), g.step))) continue;
        mix[pn] = b + add;
        walk(i + 1, Math.max(0, left - add));
      }
      mix[pn] = b;
    };
    walk(0, g.total - sum);
    return bestMix;
  }

  /* Check one supplier's PO.
     qtys  { pn: qty }  lines on the PO
     stats { pn: { daily, onHand, onPO, canFill } }
     -> null when the supplier has no rules, else
        { name, issues: [{ text, pns }], notes: [text], changes: [{ pn, from, to, coverDays }], unfixable } */
  function check(key, qtys, stats) {
    const r = forSupplier(key);
    if (!r) return null;
    const st = stats || {};
    const q = pn => num(qtys[pn]);
    const issues = [], notes = [], want = {};
    let unfixable = false;

    for (const pn of Object.keys(r.single)) {
      if (q(pn) <= 0) continue;
      const { moq, skid } = r.single[pn];
      const to = roundPart(key, pn, q(pn));
      if (to === q(pn)) continue;
      const why = [];
      if (q(pn) < moq) why.push(`under the ${moq} MOQ`);
      if (q(pn) % skid !== 0) why.push(`not full skids of ${skid}`);
      issues.push({ pns: [pn], text: `${pn}: ${q(pn)} is ${why.join(" and ")}` });
      want[pn] = to;
    }

    for (const g of r.groups) {
      const on = g.pns.filter(pn => q(pn) > 0);
      if (!on.length) continue;
      if (g.note) notes.push(`${g.name}: ${g.note}`);
      if (g.type === "equal") {
        const to = Math.max(g.each, ...g.pns.map(q));
        if (g.pns.every(pn => q(pn) === to)) continue;
        const uneven = g.pns.some(pn => q(pn) !== q(g.pns[0]));
        const low = Math.max(...g.pns.map(q)) < g.each;
        issues.push({ pns: g.pns, text: `${g.name}: ${g.pns.map(pn => `${pn} × ${q(pn)}`).join(", ")}`
          + (uneven ? ". Must be equal sets" : "") + (low ? `. Needs ${g.each} of each` : "") });
        for (const pn of g.pns) want[pn] = to;
      } else {
        const base = {};
        for (const pn of on) {
          base[pn] = roundPart(key, pn, q(pn));
          if (base[pn] === q(pn)) continue;
          const why = [];
          if (q(pn) < num(g.minEach[pn])) why.push(`under the ${g.minEach[pn]} minimum`);
          if (q(pn) % g.step !== 0) why.push(`not full ${g.unit || "skids"} of ${g.step}`);
          issues.push({ pns: [pn], text: `${pn}: ${q(pn)} is ${why.join(" and ")}` });
        }
        const sum = on.reduce((s, pn) => s + q(pn), 0);
        if (sum < g.total) issues.push({ pns: on, text: `${g.name}: ${sum} total, needs ${g.total} per PO` });
        const mix = fillCombined(g, base, st);
        if (!mix) unfixable = true;
        Object.assign(want, mix || base);
      }
    }

    const changes = Object.keys(want).filter(pn => want[pn] > q(pn))
      .map(pn => ({ pn, from: q(pn), to: want[pn], coverDays: cover(st[pn], want[pn]) }));
    return { name: r.name, issues, notes, changes, unfixable };
  }

  // Every part a supplier's PO-level rules can touch.
  function partsFor(key) {
    const r = forSupplier(key);
    return r ? [...new Set(Object.keys(r.single).concat(...r.groups.map(g => g.pns)))] : [];
  }

  return { RULES, forSupplier, partsFor, roundPart, check, cover };
});
