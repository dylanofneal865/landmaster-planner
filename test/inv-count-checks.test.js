// Run:  node --test test/
// Count checks. Shapes from the 12/31/2026 physical inventory.
const test = require("node:test");
const assert = require("node:assert/strict");
const C = require("../lib/inv-count-checks.js");
const NOW = "2026-12-31T17:00:00Z";
let n = 0;
const ln = (pn, kind, ref, loc, signed, at, o) => Object.assign({ id: `L${++n}`, pn, kind, doc_type: { adjustment: "Adjustment", transfer: "Transfer", po: "Receipt", production: "Issue" }[kind], source_module: kind === "po" ? "PO" : kind === "production" ? "AM" : "IN", ref_nbr: ref, line_nbr: String(n), location: loc, qty: Math.abs(signed), direction: signed > 0 ? 1 : -1, uom: "EA", released: true, created_on: at + "T18:00:00Z", tran_date: at, doc_desc: "" }, o || {});
const adj = (pn, ref, loc, q, at, o) => ln(pn, "adjustment", ref, loc, q, at, o);
const move = (pn, ref, a, b, q, at) => [ln(pn, "transfer", ref, a, -q, at, { to_location: b }), ln(pn, "transfer", ref, b, q, at)];
function run(parts, cfg) {                        // { pn: { lines, loc, total } }
  const views = new Map(Object.entries(parts).map(([pn, p]) => [pn, C.partView(pn, p.lines, p.loc, p.total == null ? Object.values(p.loc).reduce((a, b) => a + b, 0) : p.total, cfg)]));
  const r = C.runChecks(views, { cfg, nowIso: NOW });
  return Object.assign(r, { views, one: C.onePerPart(r.found), of: (pn) => C.onePerPart(r.found).find(f => f.pn === pn) || null });
}
test("counted on top: the add equals what was there", () => {
  const f = run({ P: { lines: [adj("P", "WIA1", "SP0202", 345, "2026-12-30")], loc: { SP0202: 690 } } }).of("P");
  assert.equal(f.check, "counted_on_top");
  assert.match(C.happened(f), /^345 was added on 12\/30 on WIA1, and 345 was already there\.$/);
  assert.equal(run({ P: { lines: [adj("P", "WIA1", "SP0202", 300, "2026-12-30")], loc: { SP0202: 690 } } }).of("P"), null);
});
test("swapped: two parts, and a three-way swap; a relabel is not a swap", () => {
  const two = run({ A: { lines: [adj("A", "W", "LM0302", -19, "2026-12-30")], loc: { LM0302: 21 } }, B: { lines: [adj("B", "W", "LM0302", 19, "2026-12-30")], loc: { LM0302: 40 } } });
  assert.deepEqual(two.one.map(f => [f.pn, f.check]).sort(), [["A", "swapped"], ["B", "swapped"]]);
  const three = run({ A: { lines: [adj("A", "W", "LM0309", 288, "2026-12-30")], loc: { LM0309: 352 } }, B: { lines: [adj("B", "W", "LM0309", 56, "2026-12-30")], loc: { LM0309: 64 } }, C: { lines: [adj("C", "W", "LM0309", -344, "2026-12-30")], loc: { LM0309: 8 } } });
  assert.deepEqual(three.one.map(f => f.check), ["swapped", "swapped", "swapped"]);
  const relabel = run({ OLD: { lines: [adj("OLD", "W2", "SP0130", -80, "2026-12-30")], loc: {} }, NEW: { lines: [adj("NEW", "W1", "SP0130", 80, "2026-12-30")], loc: { SP0130: 80 } } });
  assert.deepEqual(relabel.found, []);
});
test("same stock in two locations asks for both and calls neither empty; a receipt for both clears it", () => {
  const base = [ln("P", "po", "R1", "ALTSTG", 480, "2026-11-17"), adj("P", "WIA1", "ALT0806", 480, "2026-12-30")];
  const f = run({ P: { lines: base, loc: { ALTSTG: 480, ALT0806: 480 } } }).of("P");
  assert.equal(f.check, "two_locations");
  assert.deepEqual(f.rows.map(r => r.location).sort(), ["ALT0806", "ALTSTG"]);
  assert.ok(!/empty/i.test(C.happened(f) + C.shortNote(f)));
  assert.equal(run({ P: { lines: base.concat(ln("P", "po", "R2", "RECEIVING", 480, "2026-12-20")), loc: { ALTSTG: 480, ALT0806: 480 } } }).of("P"), null);
});
test("posted twice within 3 days; not when one was reversed", () => {
  const l = [adj("P", "W1", "LM0417B", 60, "2026-12-30"), adj("P", "W2", "LM0417B", 60, "2026-12-31", { created_on: "2026-12-31T15:00:00Z" })];
  assert.equal(run({ P: { lines: l, loc: { LM0417B: 201 } } }).of("P").check, "posted_twice");
  assert.equal(run({ P: { lines: l.concat(adj("P", "W3", "LM0417B", -60, "2026-12-31", { created_on: "2026-12-31T16:00:00Z" })), loc: { LM0417B: 141 } } }).of("P"), null);
});
test("removed: flagged with nothing behind it; not when it moved, was put back, or the document says why", () => {
  const out = adj("P", "W1", "LM0418", -519, "2026-12-30");
  assert.equal(run({ P: { lines: [out], loc: { LM0418: 1 } } }).of("P").check, "removed");
  assert.equal(run({ P: { lines: [out, adj("P", "W2", "LM0101", 519, "2026-12-30")], loc: { LM0418: 1, LM0101: 519 } } }).of("P"), null);
  assert.equal(run({ P: { lines: [adj("P", "W0", "LM0418", 519, "2026-12-17"), out], loc: { LM0418: 1 } } }).of("P"), null);
  assert.equal(run({ P: { lines: [Object.assign({}, out, { doc_desc: "Scraping out parts" })], loc: { LM0418: 1 } } }).of("P"), null);
  assert.equal(run({ P: { lines: [out, adj("P", "W9", "LM0418", 519, "2026-12-31", { created_on: "2026-12-31T16:00:00Z" })], loc: { LM0418: 520 } } }).of("P"), null);
});
test("found but still in hold: the move must have come from that location, and hold must not have come down", () => {
  const L = [...move("P", "WIR1", "LM0301", "INVHOLD", 18, "2026-12-21"), adj("P", "WIA1", "LM0301", 18, "2026-12-30")];
  assert.equal(run({ P: { lines: L, loc: { LM0301: 18 }, total: 43 } }).of("P").check, "hold_found");
  assert.equal(run({ P: { lines: [...move("P", "WIR1", "LM0999", "INVHOLD", 18, "2026-12-21"), adj("P", "WIA1", "LM0301", 18, "2026-12-30")], loc: { LM0301: 18 }, total: 43 } }).of("P"), null);
  assert.equal(run({ P: { lines: L.concat(move("P", "WIR2", "INVHOLD", "LM0400", 18, "2026-12-28")), loc: { LM0301: 18, LM0400: 18 }, total: 61 } }).found.filter(f => f.check === "hold_found").length, 0);
});
test("the 12/15 hold pair, unreleased lines, the line, and small differences are ignored", () => {
  assert.deepEqual(run({ P: { lines: [adj("P", "WIA00002324", "INVHOLD", 520, "2026-12-15"), adj("P", "WIA00002325", "INVHOLD", -520, "2026-12-15"), adj("P", "WIA00002326", "INVHOLD", -520, "2026-12-15", { released: false })], loc: { LM0418: 520 } } }).found, []);
  assert.deepEqual(run({ P: { lines: [adj("P", "W", "SP0202", 345, "2026-12-30", { released: false })], loc: { SP0202: 690 } } }).found, []);
  assert.deepEqual(run({ P: { lines: [adj("P", "W", "RMSTOR-LM", 345, "2026-12-30")], loc: { "RMSTOR-LM": 690 } } }).found, []);
  assert.deepEqual(run({ P: { lines: [adj("P", "W", "SP0202", 9, "2026-12-30")], loc: { SP0202: 18 } } }).found, []);
  assert.equal(run({ P: { lines: [adj("P", "W", "SP0202", 9, "2026-12-30")], loc: { SP0202: 18 } } }, { countCheck: { minPieces: 5 } }).of("P").check, "counted_on_top");
});
test("total check: only when the ledger ties; otherwise the part is listed as skipped", () => {
  const L = [ln("P", "po", "R1", "LM0417", 100, "2026-10-01"), adj("P", "WIA1", "LM0500", 70, "2026-12-20")];
  assert.equal(run({ P: { lines: L, loc: { LM0417: 100, LM0500: 70 } } }).of("P").check, "total_off");
  const r = run({ P: { lines: L, loc: { LM0417: 130, LM0500: 70 } } });
  assert.equal(r.of("P"), null);
  assert.deepEqual(r.skippedTotal.map(x => x.pn), ["P"]);
});
test("flags: one per part; a closed or answered one stays so until a newer document", () => {
  const r = run({ P: { lines: [adj("P", "WIA1", "SP0202", 345, "2026-12-30")], loc: { SP0202: 690 } } });
  const args = (existing) => ({ pn: "P", finding: r.of("P"), existing, view: r.views.get("P"), cfg: {}, nowIso: NOW });
  const ins = C.planCounts(args([])).inserts;
  assert.equal(ins[0].key, "WIA1::P::COUNT");
  const human = Object.assign({}, ins[0], { status: "closed", closed_by: "Dylan", closed_at: "2026-12-31T16:00:00Z", closed_how: "explained", reason: "ok" });
  assert.deepEqual(C.planCounts(args([human])), { inserts: [], updates: [] });
  assert.deepEqual(C.planCounts(args([{ key: "WIA1::P::ADJ", type: "ADJ_IN", ref_nbr: "WIA1", status: "answered", reason: "counted" }])).inserts, [], "answered on the tab");
  assert.equal(C.planCounts(args([Object.assign({}, ins[0], { status: "closed", closed_by: "sync", closed_how: "withdrawn" })])).updates[0].reopen, true);
});
test("two findings on one part: each location on the count sheet gets its own note", () => {
  const f = run({ P: { lines: [adj("P", "W1", "BBFLOOR", 21, "2026-12-29"), adj("P", "W2", "LM0302", 19, "2026-12-30")], loc: { BBFLOOR: 42, LM0302: 19, LM0303: 19 } } }).of("P");
  assert.equal(f.check, "counted_on_top");
  const plan = C.planCounts({ pn: "P", finding: f, existing: [], view: null, cfg: {}, nowIso: NOW });
  const note = Object.fromEntries(plan.inserts[0].evidence.count.rows.map(r => [r.location, r.check]));
  assert.match(note.BBFLOOR, /^21 added 12\/29 on top/);
  assert.match(note.LM0302, /^Same quantity shows at/);
  assert.match(note.LM0303, /^Same quantity shows at/);
});
