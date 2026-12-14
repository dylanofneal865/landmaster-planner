// Run:  node --test test/
//
// Engine tests for the Adjustment & Hold Watch. The six part fixtures
// rebuild the SHAPE of what the manual digs found (the facts written in
// each test's comment). Quantities not known from the digs are filled in
// so the ledger balances; the assertions only check what the digs proved.
// The real acceptance check runs against synced data (see README-inv-watch).
const test = require("node:test");
const assert = require("node:assert/strict");
const W = require("../lib/inv-watch-engine.js");

let seq = 0;
function line(pn, o) {
  seq++;
  return Object.assign({
    id: `X::${o.ref_nbr}::${seq}`, pn, line_nbr: String(seq), doc_type: "Issue", tran_type: "", qty: 0, direction: -1,
    unit_cost: 10, ext_cost: null, released: true, source_module: "IN", location: "RMSTOR-LM", to_location: "",
    reason_code: "", line_desc: "", doc_desc: "", pi_ref: "", po_receipt: "", created_by: "someone", created_on: (o.tran_date || "2026-01-01") + "T12:00:00Z",
  }, o);
}
const poRc = (pn, ref, date, qty, loc = "RECEIVING") => line(pn, { ref_nbr: ref, po_receipt: ref, doc_type: "Receipt", source_module: "PO", tran_date: date, qty, direction: 1, location: loc });
const backflush = (pn, ref, date, qty) => line(pn, { ref_nbr: ref, doc_type: "Issue", source_module: "AM", tran_date: date, qty, direction: -1 });
const adj = (pn, ref, date, signed, loc, extra) => line(pn, Object.assign({ ref_nbr: ref, doc_type: "Adjustment", tran_date: date, qty: Math.abs(signed), direction: signed > 0 ? 1 : -1, location: loc, reason_code: "INADJUST" }, extra || {}));
// one-row transfer: the out-line names the To Location
const move1 = (pn, ref, date, qty, from, to, by) => line(pn, { ref_nbr: ref, doc_type: "Transfer", tran_date: date, qty, direction: -1, location: from, to_location: to, created_by: by || "someone" });
// two-row transfer: an out-line and an in-line on the same document
const move2 = (pn, ref, date, qty, from, to, by) => [
  line(pn, { ref_nbr: ref, doc_type: "Transfer", tran_date: date, qty, direction: -1, location: from, to_location: to, created_by: by || "someone" }),
  line(pn, { ref_nbr: ref, doc_type: "Transfer", tran_date: date, qty, direction: 1, location: to, created_by: by || "someone" }),
];
const CFG = { historyComplete: true };
const NOW = new Date(2026, 11, 14, 13, 0, 0);   // Mon Dec 14 2026, 1 PM
function run(lines, key, cfg) {
  const t = W.findTriggers(lines, cfg || CFG).find(x => x.key === key);
  assert.ok(t, `trigger ${key} not found`);
  const inv = W.investigate(t, lines, { cfg: cfg || CFG });
  return Object.assign({}, t, inv);
}

test("18362-2: WIA00001929 added 132 at LM0301 with no receipt behind it", () => {
  const pn = "18362-2";
  const L = [
    poRc(pn, "RC000001000", "2026-08-03", 400), backflush(pn, "WIN0001", "2026-09-15", 85),
    adj(pn, "WIA00001929", "2026-10-13", 132, "LM0301"),
    move1(pn, "WIR000039900", "2026-11-04", 132, "LM0301", "INVHOLD"),
  ];
  const a = run(L, "WIA00001929::18362-2::ADJ");
  assert.equal(a.type, "ADJ_IN");
  assert.equal(a.verdict, "NEVER THERE");
  assert.equal(a.split.unbacked, 132);
  assert.equal(a.evidence.totals.maxPossible, 315);        // 400 received - 85 used
  assert.equal(a.evidence.totals.ledgerOnHand, 447);       // the overstated number the dig found
  const h = run(L, "WIR000039900::18362-2::HOLD");
  assert.equal(h.verdict, "NEVER THERE");
  assert.equal(h.qty, 132);
  assert.equal(h.from_location, "LM0301");
});

test("18328: 81 added by CIA00000896 and CIA00001960, 27 moved from the line to INVHOLD", () => {
  // Live data 12/14/2026: +68 at LM0407 (4/30), +13 at LM0403 (10/7), -48 in January,
  // WIR000039381 moved 27 RMSTOR-LM -> INVHOLD on 11/2. Rack-to-line moves filled in.
  const pn = "18328";
  const L = [
    poRc(pn, "RC000002000", "2026-02-10", 45), poRc(pn, "RC000002001", "2026-02-11", 45),
    line(pn, { ref_nbr: "RT000000010", po_receipt: "RT000000010", doc_type: "Issue", source_module: "PO", tran_date: "2026-02-12", qty: 45, direction: -1, location: "RECEIVING" }),
    ...move2(pn, "WIR000010000", "2026-02-13", 45, "RECEIVING", "RMSTOR-LM"),
    adj(pn, "CIA00000896", "2026-04-30", 68, "LM0407"),
    ...move2(pn, "WIR000020000", "2026-05-02", 68, "LM0407", "RMSTOR-LM"),
    backflush(pn, "WIN0002", "2026-08-20", 60),
    adj(pn, "CIA00001960", "2026-10-07", 13, "LM0403"),
    ...move2(pn, "WIR000035000", "2026-10-08", 13, "LM0403", "RMSTOR-LM"),
    backflush(pn, "WIN0003", "2026-10-20", 27),
    ...move2(pn, "WIR000039381", "2026-11-02", 27, "RMSTOR-LM", "INVHOLD"),
  ];
  assert.equal(W.ledger(L, CFG).receivedPo, 45, "duplicate receipt nets out against its return");
  const a1 = run(L, "CIA00000896::18328::ADJ");
  assert.equal(a1.verdict, "NEVER THERE");
  assert.equal(a1.split.unbacked, 68);
  assert.equal(run(L, "CIA00001960::18328::ADJ").verdict, "NEVER THERE");
  const h = run(L, "WIR000039381::18328::HOLD");
  assert.equal(h.qty, 27, "two-row transfer counted once");
  assert.equal(h.from_location, "RMSTOR-LM");
  assert.equal(h.verdict, "NEVER THERE");
  assert.equal(h.split.unbacked, 27, "the unbacked stock travelled rack -> line -> hold");
  assert.equal(h.evidence.totals.adjIn, 81);
  assert.equal(h.evidence.totals.ledgerOnHand, 39);        // 27 in hold + 12 at the line, as the dig found
  assert.equal(W.findTriggers(L, CFG).filter(t => t.type === "HOLD_IN").length, 1, "rack-to-line moves are not triggers");
});

test("stock moved to hold a few days after its receipt, with no adjustments, reads as real (the shape first assumed for 18175)", () => {
  const pn = "18175";
  const L = [
    poRc(pn, "RC000005000", "2026-06-01", 300), backflush(pn, "WIN0004", "2026-10-30", 185),
    poRc(pn, "RC000006213", "2026-11-12", 170),
    move1(pn, "WIR000040984", "2026-11-17", 172, "RMSTOR-LM", "INVHOLD"),
  ];
  const h = run(L, "WIR000040984::18175::HOLD");
  assert.equal(h.verdict, "SHOULD BE HERE");
  assert.equal(h.evidence.lastReceipt.ref, "RC000006213");
  assert.equal(h.evidence.lastReceipt.qty, 170);
  assert.ok(h.evidence.whereToLook.includes("RMSTOR-LM"));
  assert.ok(h.evidence.whereToLook.includes("RECEIVING"));
  const e = W.emailFor(h, { now: NOW });
  assert.match(e.body, /^Good afternoon,\n\nThis is an automated message\. Our system flagged the item below and needs a reason for it\.\n\n172 of 18175 went to INVHOLD on 11\/17 on WIR000040984\. 170 came in on RC000006213, so these are here somewhere\./);
  assert.match(e.body, /let me know why they were moved\?\n\nThank you,$/);
});

test("18199-2: 26 moved LM0101 -> INVHOLD by JMyers are covered by receipts, and fixed once moved back", () => {
  // Live data 12/14/2026: no net adjustments on this part; WIR000042277 moved 26 on 11/30.
  const pn = "18199-2";
  const L = [
    poRc(pn, "RC000007912", "2026-09-03", 100), ...move2(pn, "WIR000032000", "2026-09-04", 100, "RECEIVING", "LM0101"),
    backflush(pn, "WIN0005", "2026-11-20", 40),
    ...move2(pn, "WIR000042277", "2026-11-30", 26, "LM0101", "INVHOLD", "JMyers"),
  ];
  const h = run(L, "WIR000042277::18199-2::HOLD");
  assert.equal(h.verdict, "SHOULD BE HERE");
  assert.deepEqual(h.split, { unbacked: 0, backed: 26 });
  assert.equal(h.created_by, "JMyers");
  assert.ok(h.evidence.whereToLook.includes("LM0101"));
  assert.equal(W.checkFixed(h, L, CFG).fixed, false);
  const back = L.concat(move2(pn, "WIR000043000", "2026-12-03", 26, "INVHOLD", "LM0101"));
  assert.equal(W.checkFixed(h, back, CFG).fixed, true);
});

test("a hold move that mixes unbacked and real stock is split, and the email says so", () => {
  const pn = "P20";
  const L = [
    poRc(pn, "RC000007000", "2026-05-05", 200), ...move2(pn, "WIR1", "2026-05-06", 200, "RECEIVING", "LM0101"),
    backflush(pn, "WIN5", "2026-07-01", 120),                                 // from the line; LM0101 untouched
    adj(pn, "CIA00001200", "2026-07-14", 18, "LM0101", { pi_ref: "PI000123" }),
    ...move2(pn, "WIR000041500", "2026-11-30", 44, "LM0101", "INVHOLD", "JMyers"),
  ];
  assert.equal(run(L, "CIA00001200::P20::ADJ").verdict, "NEVER THERE", "a count reference alone does not clear stock above max possible");
  const h = run(L, "WIR000041500::P20::HOLD");
  assert.equal(h.verdict, "NEVER THERE");
  assert.deepEqual(h.split, { unbacked: 18, backed: 26 });
  assert.ok(h.evidence.lines.some(x => /largest: CIA00001200 on 2026-07-14, \+18 at LM0101, keyed at this same rack/.test(x)));
  assert.match(W.emailFor(h, { now: NOW }).body, /18 of these trace back to adjustments with no receipt behind them, and 26 are covered by receipts\./);
});

test("unbacked stock keyed at one rack is not blamed on a hold move from another rack", () => {
  const pn = "P21";
  const L = [
    poRc(pn, "RC1", "2026-09-01", 300), ...move2(pn, "WIR1", "2026-09-02", 300, "RECEIVING", "LM0312"),
    adj(pn, "WIA00001929", "2026-10-13", 132, "LM0301"),
    ...move2(pn, "WIR000039670", "2026-11-04", 16, "LM0312", "INVHOLD"),
    ...move2(pn, "WIR000039708", "2026-11-04", 132, "LM0301", "INVHOLD"),
  ];
  const a = run(L, "WIR000039670::P21::HOLD");
  assert.equal(a.verdict, "SHOULD BE HERE");
  assert.ok(a.evidence.lines.some(x => /none of it traces to LM0312/.test(x)));
  const b = run(L, "WIR000039708::P21::HOLD");
  assert.equal(b.verdict, "NEVER THERE"); assert.equal(b.split.unbacked, 132);
});

test("with history missing, unbacked stock is not wiped when a rack's loaded balance runs below it", () => {
  // Opening stock before the ledger starts is unknown, so the line's balance here is understated.
  const pn = "P23";
  const L = [
    adj(pn, "CIA1", "2026-04-30", 20, "LM0407"), ...move2(pn, "WIR1", "2026-05-02", 20, "LM0407", "RMSTOR-LM"),
    backflush(pn, "WIN1", "2026-08-20", 60),                                   // more used than the loaded history received
    ...move2(pn, "WIR2", "2026-11-02", 15, "RMSTOR-LM", "INVHOLD"),
  ];
  const open = run(L, "WIR2::P23::HOLD", { historyComplete: false, historyStart: "2026-01-01" });
  assert.equal(open.verdict, "NEVER THERE"); assert.equal(open.split.unbacked, 15); assert.equal(open.confidence, "low");
  // With full history the same lines mean the unbacked stock was consumed on paper.
  assert.equal(run(L, "WIR2::P23::HOLD", { historyComplete: true }).verdict, "SHOULD BE HERE");
});

test("a hold-to-hold move (LMHOLD -> INVHOLD) is not a trigger and does not count as leaving hold", () => {
  const pn = "P22";
  const L = [
    poRc(pn, "RC1", "2026-08-01", 100), ...move2(pn, "WIR1", "2026-08-02", 100, "RECEIVING", "LM0101"),
    ...move2(pn, "WIR000030386", "2026-08-21", 60, "LM0101", "LMHOLD"),
    ...move2(pn, "WIR000033837", "2026-09-18", 60, "LMHOLD", "INVHOLD"),
  ];
  const t = W.findTriggers(L, CFG);
  assert.deepEqual(t.map(x => x.key), ["WIR000030386::P22::HOLD"]);
  const h = run(L, "WIR000030386::P22::HOLD");
  const fx = W.checkFixed(h, L, CFG);
  assert.equal(fx.fixed, false); assert.equal(fx.leftHold, 0);
  assert.equal(W.ledger(L, CFG).holdBalance, 60);
  // An adjust-out AT the hold location does take it out of hold.
  assert.equal(W.checkFixed(h, L.concat([adj(pn, "CIA9", "2026-10-01", -60, "INVHOLD")]), CFG).fixed, true);
});

test("19797: 13 in INVHOLD, about 4 real", () => {
  const pn = "19797";
  const L = [
    poRc(pn, "RC000008000", "2026-03-02", 60), backflush(pn, "WIN0007", "2026-09-01", 43),
    adj(pn, "WIA00001500", "2026-09-20", 9, "BB0202"),
    ...move2(pn, "WIR000041600", "2026-12-01", 13, "BB0202", "INVHOLD"),
  ];
  const h = run(L, "WIR000041600::19797::HOLD");
  assert.equal(h.verdict, "NEVER THERE");
  assert.deepEqual(h.split, { unbacked: 9, backed: 4 });
});

test("18391: stock in hold with no adjustments behind it reads as real", () => {
  const pn = "18391";
  const L = [poRc(pn, "RC000009000", "2026-09-10", 112), backflush(pn, "WIN0008", "2026-11-01", 51), move1(pn, "WIR000040100", "2026-11-05", 9, "RMSTOR-LM", "INVHOLD")];
  const h = run(L, "WIR000040100::18391::HOLD");
  assert.equal(h.verdict, "SHOULD BE HERE");
  assert.equal(h.evidence.totals.ledgerOnHand, 61);
});

test("an adjustment that nets to zero across racks is not a trigger", () => {
  const L = [poRc("P1", "RC1", "2026-10-01", 50), adj("P1", "WIA1", "2026-11-01", -20, "LM0101"), adj("P1", "WIA1", "2026-11-01", 20, "LM0102")];
  assert.equal(W.findTriggers(L, CFG).length, 0);
});

test("adjust-out that takes back an earlier adjust-in is a correction, not a flag", () => {
  const L = [poRc("P2", "RC1", "2026-09-01", 50), adj("P2", "WIA1", "2026-10-01", 30, "LM0101"), adj("P2", "WIA2", "2026-11-01", -30, "LM0101")];
  const r = run(L, "WIA2::P2::ADJ");
  assert.equal(r.verdict, "CORRECTION");
  assert.equal(r.quiet, true);
  // ...and it fixes the earlier flag.
  const first = run(L, "WIA1::P2::ADJ");
  const fx = W.checkFixed(first, L, CFG);
  assert.equal(fx.fixed, true);
});

test("three adjust-outs in 60 days read as used, not recorded", () => {
  const L = [poRc("P3", "RC1", "2026-08-01", 500), adj("P3", "WIA1", "2026-10-01", -12, "RMSTOR-LM"), adj("P3", "WIA2", "2026-10-20", -9, "RMSTOR-LM"), adj("P3", "WIA3", "2026-11-10", -15, "RMSTOR-LM")];
  assert.equal(run(L, "WIA3::P3::ADJ").verdict, "USED, NOT RECORDED");
  assert.equal(run(L, "WIA1::P3::ADJ").verdict, "SHOULD BE HERE");
});

test("adjustment two days after a receipt reads as a receiving error", () => {
  const L = [poRc("P4", "RC000000777", "2026-11-10", 100), adj("P4", "WIA9", "2026-11-12", 20, "RECEIVING")];
  const r = run(L, "WIA9::P4::ADJ");
  assert.equal(r.verdict, "RECEIVING ERROR");
  assert.match(W.emailFor(r, { now: NOW }).body, /RC000000777 received 100 on 11\/10\./);
});

test("count-backed adjust-in under max possible is quiet; count-backed adjust-out still asks why", () => {
  const L = [poRc("P5", "RC1", "2026-08-01", 100), adj("P5", "WIA1", "2026-09-01", -10, "LM0101"), adj("P5", "CIA2", "2026-10-01", 6, "LM0101", { pi_ref: "PI9" })];
  assert.equal(run(L, "CIA2::P5::ADJ").verdict, "COUNT-BACKED");
  const L2 = [poRc("P6", "RC1", "2026-08-01", 100), adj("P6", "CIA3", "2026-10-01", -25, "LM0101", { pi_ref: "PI10" })];
  const r = run(L2, "CIA3::P6::ADJ");
  assert.equal(r.verdict, "NEEDS A LOOK");
  assert.match(W.emailFor(r, { now: NOW }).body, /Count PI10 came up 25 short\. Can you let me know why\?/);
  assert.equal(W.checkFixed(r, L2, CFG).fixed, true, "already counted: it only needs a reason");
});

test("the reason is the document description; the default reason code and the item name are not one", () => {
  const L = [poRc("P12", "RC1", "2026-08-01", 100),
    adj("P12", "CIA7", "2026-10-01", -25, "LM0101", { pi_ref: "PI10", reason_code: "INADJUST", line_desc: "TIE WRAP, FIR TREE" }),
    adj("P12", "WIA8", "2026-11-15", -6, "LM0101", { reason_code: "INADJUST", line_desc: "TIE WRAP, FIR TREE", doc_desc: "Scrapped, water damage" })];
  const a = run(L, "CIA7::P12::ADJ");
  assert.equal(a.evidence.paperworkMissing, true);
  assert.equal(a.line_desc, "");
  const b = run(L, "WIA8::P12::ADJ");
  assert.equal(b.evidence.paperworkMissing, false);
  assert.equal(b.line_desc, "Scrapped, water damage");
  assert.ok(b.evidence.lines.some(x => x.includes('"Scrapped, water damage"')));
});

test("materiality: $50 and up; units only decide when the cost is unknown", () => {
  assert.equal(W.isMaterial({ qty: 1, value: 50 }), true);
  assert.equal(W.isMaterial({ qty: 1, value: 758.45 }), true, "one engine");
  assert.equal(W.isMaterial({ qty: 50, value: 6.38 }), false, "50 tie wraps");
  assert.equal(W.isMaterial({ qty: 5, value: 0 }), true);
  assert.equal(W.isMaterial({ qty: 4, value: 0 }), false);
});

test("unreleased and zero-qty lines never move the ledger", () => {
  const L = [poRc("P7", "RC1", "2026-08-01", 10), Object.assign(adj("P7", "WIA1", "2026-09-01", 99, "LM0101"), { released: false }), adj("P7", "COST1", "2026-09-02", 0, "LM0101")];
  assert.equal(W.findTriggers(L, CFG).length, 0);
  assert.equal(W.ledger(L, CFG).ledgerOnHand, 10);
});

test("hold flag is fixed only when that much has left hold", () => {
  const pn = "P8";
  const L = [poRc(pn, "RC1", "2026-10-01", 100), move1(pn, "WIR1", "2026-11-01", 40, "LM0101", "INVHOLD")];
  const h = run(L, "WIR1::P8::HOLD");
  assert.equal(W.checkFixed(h, L, CFG).fixed, false);
  const L2 = L.concat([move1(pn, "WIT2", "2026-11-05", 15, "INVHOLD", "LM0101")]);
  assert.equal(W.checkFixed(h, L2, CFG).fixed, false);
  const L3 = L2.concat([move1(pn, "WIT3", "2026-11-06", 25, "INVHOLD", "LM0101")]);
  const fx = W.checkFixed(h, L3, CFG);
  assert.equal(fx.fixed, true);
  assert.equal(fx.leftHold, 40);
  assert.equal(W.canClose(Object.assign({}, h, { fixed_at: "x", reason: "" })), false, "no reason, no close");
  assert.equal(W.canClose(Object.assign({}, h, { fixed_at: "x", reason: "moved for QC" })), true);
});

test("history incomplete downgrades every verdict to low confidence", () => {
  const L = [poRc("P9", "RC1", "2026-10-01", 100), adj("P9", "WIA1", "2026-11-01", 30, "LM0101")];
  const r = run(L, "WIA1::P9::ADJ", { historyComplete: false, historyStart: "2026-01-01" });
  assert.equal(r.verdict, "NEVER THERE");
  assert.equal(r.confidence, "low");
  assert.match(r.evidence.notes.join(" "), /History incomplete/);
});

test("follow-up is due 3 workdays after the email, weekends not counted", () => {
  const f = { status: "emailed", emailed_at: "2026-12-10T15:00:00Z" };       // Thursday
  assert.equal(W.needsFollowUp(f, "2026-12-14"), false);                      // Fri, Mon = 2 workdays
  assert.equal(W.needsFollowUp(f, "2026-12-15"), true);
});

test("every generated email follows the wording rules", () => {
  const pn = "P10";
  const L = [
    poRc(pn, "RC000000900", "2026-10-01", 200), adj(pn, "WIA1", "2026-10-20", 40, "LM0101"),
    move1(pn, "WIR1", "2026-11-01", 60, "LM0101", "INVHOLD"), adj(pn, "WIA2", "2026-11-20", -7, "LM0102"),
    adj(pn, "WIA3", "2026-12-14", -11, "LM0102"), adj(pn, "WIA4", "2026-12-14", -8, "LM0103"),
  ];
  const flags = W.findTriggers(L, CFG).map(t => Object.assign({}, t, W.investigate(t, L, { cfg: CFG })));
  assert.ok(flags.length >= 5);
  assert.equal(flags.filter(f => f.verdict === "CORRECTION").length, 3, "adjust-outs that take back the phantom 40 are corrections");
  for (const f of flags) {
    for (const followUp of [false, true]) {
      const e = W.emailFor(f, { now: NOW, followUp });
      assert.deepEqual(W.emailViolations(e.body), [], `${f.key}: ${e.body}`);
      assert.ok(e.body.includes(f.ref_nbr), "full document number in the body");
      assert.ok(e.subject.includes(f.pn));
    }
  }
  const L2 = [poRc("P11", "RC000000901", "2026-09-01", 90), adj("P11", "WIA3", "2026-12-14", -11, "LM0102")];
  const today = W.findTriggers(L2, CFG).map(t => Object.assign({}, t, W.investigate(t, L2, { cfg: CFG })));
  const all = W.emailForList(flags.filter(f => !f.quiet).concat(today), { now: new Date(2026, 11, 14, 9, 0) });
  assert.deepEqual(W.emailViolations(all.body), []);
  assert.match(all.body, /^Good morning,/);
  assert.match(all.body, /adjusted out at LM0102 today on WIA3/);
});

test("every email opens by saying it is automated, and still passes the wording rules", () => {
  const f = { key: "K", pn: "18175", ref_nbr: "WIR000040984", trigger: "HOLD_IN", verdict: W.VERDICTS.NEVER_THERE, qty: 172, value: 500, tran_date: "2026-12-01", location: "INVHOLD",
    from_location: "LM0404", created_by: "JMyers", split: { unbacked: 145, backed: 27 }, evidence: {} };
  const now = new Date(2026, 11, 14, 8, 0, 0);
  for (const m of [W.emailFor(f, { now }), W.emailFor(f, { now, followUp: true }), W.emailForList([f, f], { now }), W.buildDigest({ fresh: [f], followUps: [f], notFixed: [f] }, { now })]) {
    assert.match(m.body, /^Good morning,\n\nThis is an automated message\./);
    assert.deepEqual(W.emailViolations(m.body), [], m.body);
  }
  const d = W.buildDigest({ fresh: [f], followUps: [], notFixed: [f] }, { now });
  assert.equal(d.subject, "Adjustments and hold moves to look into - 12/14");
  assert.deepEqual(d.lines.map(l => [l.n, l.section]), [[1, "fresh"], [2, "notFixed"]]);
  assert.ok(d.body.includes("WIR000040984"));
  const sameDay = W.buildDigest({ fresh: [Object.assign({}, f, { tran_date: "2026-12-14" })] }, { now });
  assert.ok(sameDay.body.includes("on 12/14 on WIR000040984") && !/\btoday\b/.test(sameDay.body));   // may be sent a day late
});

test("picking the daily email: new first by cover, follow-ups after 3 workdays, weekly re-ask, two strikes go to purchasing", () => {
  const today = "2026-12-14";   // Monday
  const fl = (o) => Object.assign({ key: "k", pn: "P", status: "open", value: 100, followup_count: 0, verdict: W.VERDICTS.NEVER_THERE }, o);
  const flags = [
    fl({ key: "n1", pn: "LOW", value: 60 }), fl({ key: "n2", pn: "HIGH", value: 5000 }),
    fl({ key: "fixed", fixed_at: "2026-12-10T00:00:00Z" }),
    fl({ key: "bom", verdict: W.VERDICTS.USED_NOT_RECORDED }),
    fl({ key: "f_due", status: "emailed", emailed_at: "2026-12-09T12:00:00Z" }),      // Wed -> Mon = 3 workdays
    fl({ key: "f_notyet", status: "emailed", emailed_at: "2026-12-10T12:00:00Z" }),   // Thu -> Mon = 2 workdays
    fl({ key: "f_twice", status: "emailed", emailed_at: "2026-12-01T12:00:00Z", followup_count: 2 }),
    fl({ key: "a_due", status: "answered", reason: "r", answered_at: "2026-12-07T12:00:00Z", emailed_at: "2026-12-01T12:00:00Z" }),
    fl({ key: "a_reasked", status: "answered", reason: "r", answered_at: "2026-11-20T12:00:00Z", emailed_at: "2026-12-10T12:00:00Z" }),
    fl({ key: "closed", status: "closed" }),
  ];
  const p = W.pickDigest(flags, { todayIso: today, coverByPn: { LOW: 1.5, HIGH: 40 } });
  assert.deepEqual(p.fresh.map(f => f.key), ["n1", "n2"]);
  assert.deepEqual(p.followUps.map(f => f.key), ["f_due"]);
  assert.deepEqual(p.notFixed.map(f => f.key), ["a_due"]);
  assert.deepEqual(p.forOwner.map(f => f.key).sort(), ["bom", "f_twice"]);
  assert.equal(W.pickDigest(Array.from({ length: 30 }, (_, i) => fl({ key: "x" + i })), { todayIso: today }).fresh.length, 10);
});
