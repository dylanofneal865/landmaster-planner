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
  // The email states what moved and asks why. The verdict stays behind the scenes.
  assert.match(e.body, /^Good afternoon,\n\nThis is an automated message\. Can you please locate the part below and let me know why it was moved\? If it is located, move it back so it shows as available\.\n\n18175\n172 moved (from \S+ )?to INVHOLD on 11\/17 on WIR000040984\.\n\nThank you,$/);
  assert.equal(e.subject, "Please locate 18175 - 172 moved to INVHOLD");
  assert.ok(!/came in on|here somewhere/.test(e.body));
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
  assert.match(W.emailFor(h, { now: NOW }).body, /P20\n44 moved (from \S+ )?to INVHOLD on \d+\/\d+ on WIR000041500\./);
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
  assert.match(W.emailFor(r, { now: NOW }).body, /count the location below and let me know why it was adjusted in\?\n\nP4\n20 adjusted in at RECEIVING on 11\/12 on WIA9\./);
});

test("count-backed adjust-in under max possible is quiet; count-backed adjust-out still asks why", () => {
  const L = [poRc("P5", "RC1", "2026-08-01", 100), adj("P5", "WIA1", "2026-09-01", -10, "LM0101"), adj("P5", "CIA2", "2026-10-01", 6, "LM0101", { pi_ref: "PI9" })];
  assert.equal(run(L, "CIA2::P5::ADJ").verdict, "COUNT-BACKED");
  const L2 = [poRc("P6", "RC1", "2026-08-01", 100), adj("P6", "CIA3", "2026-10-01", -25, "LM0101", { pi_ref: "PI10" })];
  const r = run(L2, "CIA3::P6::ADJ");
  assert.equal(r.verdict, "NEEDS A LOOK");
  assert.match(W.emailFor(r, { now: NOW }).body, /let me know why the part below was adjusted out\?\n\nP6\n25 adjusted out at LM0101 on 10\/1 on CIA3\./);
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
  const docs = W.groupDocs(flags.filter(f => !f.quiet).concat(today).map(f => Object.assign({ status: "open" }, f)));
  assert.ok(docs.length >= 2);
  for (const d of docs) {
    for (const followUp of [false, true]) {
      const e = W.emailForDoc(d, { now: new Date(2026, 11, 14, 9, 0), followUp });
      assert.deepEqual(W.emailViolations(e.body), [], e.body);
      assert.match(e.body, /^Good morning,/);
      assert.ok(e.body.includes(d.ref_nbr) && e.subject.includes(d.ref_nbr));
    }
  }
  assert.match(W.emailForDoc(docs.find(d => d.ref_nbr === "WIA3"), { now: new Date(2026, 11, 14, 9, 0) }).body, /P11\n11 adjusted out at LM0102 today on WIA3\./);
});

const HF = (o) => Object.assign({ key: "K", pn: "18175", ref_nbr: "WIR000040984", type: "HOLD_IN", status: "open", qty: 172, value: 500, tran_date: "2026-12-01", location: "INVHOLD",
  to_location: "INVHOLD", from_location: "LM0404", created_by: "JMyers", followup_count: 0 }, o);

test("run-out risk: out, this week, short of lead time, and nothing when the stuck stock would not help", () => {
  assert.equal(W.riskOf({ onHand: 0, daily: 4.4, ltWeeks: 1.5 }, 600).level, "out");                 // 53U00001 on 12/15
  const r = W.riskOf({ onHand: 81, daily: 28.265, ltWeeks: 18 }, 260);                                // 2-11167 on 12/15
  assert.deepEqual([r.level, r.cover, r.coverIfReleased, r.leadDays], ["urgent", 2.9, 12.1, 90]);
  assert.equal(W.riskOf({ onHand: 198, daily: 17.6, ltWeeks: 4 }, 700).level, "short");                // 11 days of cover, 20-day lead
  assert.equal(W.riskOf({ onHand: 198, daily: 17.6, ltWeeks: 1 }, 700).level, null);                   // 11 days, could be bought in 5
  assert.equal(W.riskOf({ onHand: 26, daily: 2.309, ltWeeks: 2 }, 0).level, null);                     // nothing stuck
  assert.equal(W.riskOf({ onHand: 0, daily: 10, ltWeeks: 4 }, 5).level, null);                         // half a day: releasing it changes nothing
  assert.equal(W.riskOf({ onHand: 0, daily: 0, ltWeeks: 4 }, 100).level, null);                        // not used
  assert.equal(W.riskOf({ onHand: 0, daily: 0.022, ltWeeks: 4 }, 1).level, "short");                   // used about once every two months: not "needed now"
  assert.equal(W.riskOf({ onHand: -8, daily: 0.32, ltWeeks: 4 }, 30).level, "out");
  assert.equal(W.coverWithout({ onHand: 30, daily: 2 }, 16), 7);
  assert.equal(W.coverWithout({ onHand: 10, daily: 2 }, 16), 0);
});

test("a cheap part the line is thin on is still flagged; a cheap part with plenty is not", () => {
  const t = { type: "HOLD_IN", qty: 100, value: 22 };
  assert.equal(W.isMaterial(t, CFG), false);
  assert.equal(W.isMaterialOrNeeded(t, CFG, { onHand: 40, daily: 20, ltWeeks: 2 }), true);     // 2 days of cover left
  assert.equal(W.isMaterialOrNeeded(t, CFG, { onHand: 4000, daily: 20, ltWeeks: 2 }), false);  // 200 days of cover
  assert.equal(W.isMaterialOrNeeded(t, CFG, null), false);
  assert.equal(W.isMaterialOrNeeded({ type: "ADJ_IN", qty: 100, value: 22 }, CFG, { onHand: 40, daily: 20, ltWeeks: 2 }), false);   // stock added, not taken away
  assert.equal(W.isMaterialOrNeeded({ type: "HOLD_IN", qty: 5, value: 22 }, CFG, { onHand: 40, daily: 20, ltWeeks: 2 }), false);    // a quarter of a day
});

test("documents: one row per transfer, hold moves and adjustments kept apart", () => {
  const flags = [HF({ key: "a", pn: "A", ref_nbr: "WIR1", qty: 10, value: 100 }), HF({ key: "b", pn: "B", ref_nbr: "WIR1", qty: 5, value: 50, status: "emailed", emailed_at: "2026-12-10T12:00:00Z" }),
    HF({ key: "c", pn: "C", ref_nbr: "WIA1", type: "ADJ_IN", location: "LM0101", qty: 3, value: 30 }), HF({ key: "d", pn: "D", ref_nbr: "WIA1", type: "ADJ_OUT", location: "LM0102", qty: 2, value: 20, status: "closed" }),
    HF({ key: "s", pn: "S", type: "STUCK", ref_nbr: "" })];
  const docs = W.groupDocs(flags);
  assert.deepEqual(docs.map(d => [d.ref_nbr, d.kind, d.parts, d.pieces, d.value, d.open, d.notEmailed]), [["WIR1", "hold", 2, 15, 150, 2, 1], ["WIA1", "adjustment", 2, 5, 50, 1, 1]]);
  const e = W.emailForDoc(docs[0], { now: new Date(2026, 11, 14, 8, 0, 0) });
  assert.equal(e.subject, "Please locate - WIR1 - 2 parts moved to INVHOLD");
  assert.match(e.body, /Can you please locate the parts below and let me know why they were moved\? If they are located, move them back so they show as available\.\n\nWIR1 - 2 parts moved to INVHOLD on 12\/1\n10 of A from LM0404\n5 of B from LM0404\n\nThank you,$/);
  assert.deepEqual(W.emailViolations(e.body), []);
  const many = W.groupDocs(Array.from({ length: 20 }, (_, i) => HF({ key: "k" + i, pn: "P" + i, ref_nbr: "WIR9" })))[0];
  assert.match(W.docText(many, many.flags, new Date(0), 12), /\n172 of P11 from LM0404\nand 8 more parts on the same document$/);
});

test("every email opens by saying it is automated, and still passes the wording rules", () => {
  const f = HF({});
  const now = new Date(2026, 11, 14, 8, 0, 0);
  const doc = W.groupDocs([f, HF({ key: "K2", pn: "18328" })])[0];
  const risk = Object.assign(W.riskOf({ onHand: 0, daily: 4.4, ltWeeks: 1.5 }, 600), { pn: "53U00001", inHold: true, lastRef: "WIR000043929", lastDate: "2026-12-14", keys: ["K"] });
  const loose = Object.assign(W.riskOf({ onHand: 2, daily: 1, ltWeeks: 4 }, 8), { pn: "19719", inHold: false, lastRef: "", keys: ["K"] });
  const it = { doc, flags: doc.flags };
  for (const m of [W.emailFor(f, { now }), W.emailFor(f, { now, followUp: true }), W.emailFor(HF({ type: "STUCK", ref_nbr: "" }), { now }), W.emailForDoc(doc, { now }), W.emailForRisk(risk, { now }), W.emailForRisk(loose, { now }),
    W.buildDigest({ urgent: [risk, loose], fresh: [it], followUps: [it], notFixed: [it] }, { now })]) {
    assert.match(m.body, /^Good morning,\n\nThis is an automated message\./);
    assert.deepEqual(W.emailViolations(m.body), [], m.body);
  }
  const re = W.emailForRisk(Object.assign({}, risk, { desc: "CLIP, 5/8 E-CLIP STEERING SHAFT", lastFrom: "LM0417", lastTo: "INVHOLD" }), { now });
  assert.equal(re.subject, "Please locate 53U00001 - 600 in hold, 0 available");
  assert.match(re.body, /Can you please locate the part below and let me know why it was moved\? If it is located, move it back so it shows as available\.\n\n53U00001 - CLIP, 5\/8 E-CLIP STEERING SHAFT\n600 in INVHOLD, moved from LM0417 today on WIR000043929\. 0 available, needed today\.\n\nThank you,$/);
  // Without the from-location the line still reads.
  assert.match(W.emailForRisk(risk, { now }).body, /\n\n53U00001\n600 in hold, moved today on WIR000043929\. 0 available, needed today\./);
  assert.match(W.emailForRisk(loose, { now }).body, /\n\n19719\n8 on hand but not in a usable location\. 2 available, about 2 days of use, needed this week\./);
  // A part with stock in hold that the line is not short of yet: same facts, no "today".
  const calm = Object.assign(W.riskOf({ onHand: 198, daily: 17.6, ltWeeks: 2 }, 700), { pn: "16U00002", inHold: true, lastRef: "WIR000043929", lastDate: "2026-12-14" });
  assert.equal(calm.level, null);
  const ce = W.emailForRisk(calm, { now });
  assert.match(ce.body, /\n\n16U00002\n700 in hold, moved today on WIR000043929\. 198 available, about 11 days of use\.\n\nThank you,$/);
  assert.deepEqual(W.emailViolations(ce.body), []);
  const unused = Object.assign(W.riskOf({ onHand: 40, daily: 0, ltWeeks: 2 }, 5), { pn: "X1", inHold: true, lastRef: "" });
  assert.match(W.emailForRisk(unused, { now }).body, /\n\nX1\n5 in hold\. 40 available\.\n/);
  const d = W.buildDigest({ urgent: [risk], fresh: [it], notFixed: [it] }, { now });
  assert.equal(d.subject, "Adjustments and hold moves to look into - 12/14");
  assert.deepEqual(d.lines.map(l => [l.n, l.section, l.action, l.keys, l.ref_nbr]), [[1, "urgent", "followup", ["K"], "WIR000043929"], [2, "fresh", "emailed", ["K", "K2"], "WIR000040984"], [3, "notFixed", "followup", ["K", "K2"], "WIR000040984"]]);
  assert.deepEqual(d.lines[1].items, [{ key: "K", pn: "18175" }, { key: "K2", pn: "18328" }]);
  assert.deepEqual(d.lines[0].items, [{ key: "K", pn: "53U00001" }]);
  assert.match(d.body, /\n\nNeeded on the line:\n\n1\. 53U00001\n600 in hold, moved on 12\/14 on WIR000043929\. 0 available, needed today\./);   // dated, never "today": it may be sent a day late
  assert.ok(!/\btoday on\b/.test(d.body));
  assert.match(d.body, /\n\nMoved to hold:\n\n2\. WIR000040984 - 2 parts moved to INVHOLD on 12\/1\n172 of 18175 from LM0404\n172 of 18328 from LM0404\n/);
  assert.match(d.body, /\n\n3\. WIR000040984 - 2 parts moved to INVHOLD on 12\/1\n172 of 18175 from LM0404\n172 of 18328 from LM0404\nCan you let me know why this is still showing\?\n\nPlease reply with the number and the reason\.\n\nThank you,$/);
});

test("picking the daily email: the line's needs first and every day, then documents, follow-ups after 3 workdays, weekly re-ask, two strikes go to purchasing", () => {
  const today = "2026-12-14";   // Monday
  const fl = (o) => HF(Object.assign({ key: "k", pn: "P", ref_nbr: "DOC-" + (o.key || "k"), value: 100, verdict: W.VERDICTS.NEVER_THERE }, o));
  const flags = [
    fl({ key: "n1", pn: "LOW", value: 60 }), fl({ key: "n2", pn: "HIGH", value: 5000 }), fl({ key: "n3", pn: "HIGH2", value: 10, ref_nbr: "DOC-n2" }),
    fl({ key: "fixed", fixed_at: "2026-12-10T00:00:00Z" }),
    fl({ key: "bom", verdict: W.VERDICTS.USED_NOT_RECORDED, type: "ADJ_OUT" }),
    fl({ key: "f_due", status: "emailed", emailed_at: "2026-12-09T12:00:00Z" }),      // Wed -> Mon = 3 workdays
    fl({ key: "f_notyet", status: "emailed", emailed_at: "2026-12-10T12:00:00Z" }),   // Thu -> Mon = 2 workdays
    fl({ key: "f_twice", status: "emailed", emailed_at: "2026-12-01T12:00:00Z", followup_count: 2 }),
    fl({ key: "a_due", status: "answered", reason: "r", answered_at: "2026-12-07T12:00:00Z", emailed_at: "2026-12-01T12:00:00Z" }),
    fl({ key: "a_reasked", status: "answered", reason: "r", answered_at: "2026-11-20T12:00:00Z", emailed_at: "2026-12-10T12:00:00Z" }),
    fl({ key: "closed", status: "closed" }),
    fl({ key: "mine", created_by: "doneal" }),
    fl({ key: "u_new", pn: "OUT1" }), fl({ key: "u_asked", pn: "OUT2", status: "emailed", emailed_at: "2026-12-12T12:00:00Z", followup_count: 5 }),
    fl({ key: "u_stuck", pn: "OUT3", type: "STUCK", ref_nbr: "" }), fl({ key: "u_mine", pn: "OUT4", created_by: "doneal" }),
  ];
  const risk = (pn, level, keys, cover) => ({ pn, level, rank: level === "out" ? 0 : level === "urgent" ? 1 : 2, cover: cover || 0, daily: 1, stuck: 10, inHold: true, keys });
  const p = W.pickDigest(flags, { todayIso: today, coverByPn: { LOW: 1.5, HIGH: 40 }, cfg: { ownUsers: ["doneal"] },
    risks: [risk("SHORT1", "short", ["n2"], 9), risk("OUT2", "urgent", ["u_asked"], 2), risk("OUT1", "out", ["u_new"]), risk("OUT3", "out", ["u_stuck"]), risk("OUT4", "out", ["u_mine"]), risk("GONE", "out", ["nope"])] });
  assert.deepEqual(p.urgent.map(r => [r.pn, r.action]), [["OUT1", "emailed"], ["OUT3", "emailed"], ["OUT2", "followup"]]);   // asked again daily, however many times before
  assert.deepEqual(p.fresh.map(i => [i.doc.ref_nbr, i.flags.map(f => f.key)]), [["DOC-n1", ["n1"]], ["DOC-n2", ["n2", "n3"]]]);
  assert.deepEqual(p.followUps.map(i => i.flags.map(f => f.key)), [["f_due"]]);
  assert.deepEqual(p.notFixed.map(i => i.flags.map(f => f.key)), [["a_due"]]);
  assert.deepEqual(p.forOwner.map(f => f.key).sort(), ["bom", "f_twice", "mine", "u_mine"]);
  const many = Array.from({ length: 30 }, (_, i) => fl({ key: "x" + i }));
  assert.equal(W.pickDigest(many, { todayIso: today }).fresh.length, 10);
  const d = W.buildDigest(p, { now: new Date(2026, 11, 14, 7, 0, 0) });
  assert.deepEqual(W.emailViolations(d.body), []);
  assert.equal(d.count, 7);
});

test("draft selected: one numbered email for hand-picked parts, documents and adjust-ins, nothing asked twice", () => {
  const now = new Date(2026, 11, 15, 14, 45, 0);
  const part = Object.assign(W.riskOf({ onHand: 198, daily: 17.6, ltWeeks: 2 }, 700), { pn: "16U00002", inHold: true, lastRef: "WIR000043929", lastDate: "2026-12-14", keys: ["WIR000043929::16U00002::HOLD"], action: "emailed" });
  const out = Object.assign(W.riskOf({ onHand: 0, daily: 4.4, ltWeeks: 1.5 }, 600), { pn: "53U00001", inHold: true, lastRef: "WIR000043929", lastDate: "2026-12-14", keys: ["WIR000043929::53U00001::HOLD"], action: "followup" });
  const f1 = HF({ key: "WIA1::A::ADJ", pn: "A", ref_nbr: "WIA1", type: "ADJ_IN", location: "RMSTOR-LM", qty: 9, tran_date: "2026-11-24" });
  const f2 = HF({ key: "WIA1::B::ADJ", pn: "B", ref_nbr: "WIA1", type: "ADJ_IN", location: "RMSTOR-LM", qty: 2, tran_date: "2026-11-24" });
  const f3 = HF({ key: "WIA2::C::ADJ", pn: "C", ref_nbr: "WIA2", type: "ADJ_IN", location: "LM0301", qty: 132, tran_date: "2026-12-08", emailed_at: "2026-12-09T12:00:00Z" });
  const doc = W.groupDocs([f1, f2])[0];
  const m = W.buildSelection({ parts: [out, part], docs: [{ doc, flags: doc.flags }], flags: [f1, f3] }, { now });
  assert.equal(m.subject, "Adjustments and hold moves to look into - 12/15 2:45 PM");   // mixed: not only parts to locate
  assert.deepEqual(m.lines.map(l => [l.n, l.section, l.action, l.keys, l.ref_nbr]), [
    [1, "parts", "followup", ["WIR000043929::53U00001::HOLD"], "WIR000043929"],
    [2, "parts", "emailed", ["WIR000043929::16U00002::HOLD"], "WIR000043929"],
    [3, "docs", "emailed", ["WIA1::A::ADJ", "WIA1::B::ADJ"], "WIA1"],
    [4, "flags", "followup", ["WIA2::C::ADJ"], "WIA2"],          // f1 is already in the document: not asked twice
  ]);
  assert.match(m.body, /^Good afternoon,\n\nThis is an automated message\. Can you please look into the items below and let me know why each one was moved or adjusted\? Locate anything in hold, and if it is located, move it back so it shows as available\. Count anything adjusted in\.\n\nParts in hold:\n\n1\. 53U00001\n600 in hold, moved on 12\/14 on WIR000043929\. 0 available, needed today\./);
  assert.match(m.body, /\n2\. 16U00002\n700 in hold, moved on 12\/14 on WIR000043929\. 198 available, about 11 days of use\./);
  assert.match(m.body, /\n\nAdjusted:\n\n3\. WIA1 - 2 parts adjusted in on 11\/24\n9 of A at RMSTOR-LM\n2 of B at RMSTOR-LM\n\n4\. C\n132 adjusted in at LM0301 on 12\/8 on WIA2\.\n\nPlease reply with the number and the reason\.\n\nThank you,$/);
  assert.equal((m.body.match(/Adjusted:/g) || []).length, 1);
  assert.deepEqual(W.emailViolations(m.body), []);
  // Only parts to locate: the subject says so. One part: no numbers, no "reply with the number".
  const one = W.buildSelection({ parts: [part] }, { now: new Date(2026, 11, 15, 9, 5) });
  assert.equal(one.subject, "Please locate - 1 part in hold - 12/15 9:05 AM");
  assert.match(one.body, /^Good morning,\n\nThis is an automated message\. Can you please locate the part below and let me know why it was moved\? If it is located, move it back so it shows as available\.\n\n16U00002\n700 in hold, moved on 12\/14 on WIR000043929\. 198 available, about 11 days of use\.\n\nThank you,$/);
  assert.equal(W.buildSelection({ parts: [part, out] }, { now }).subject, "Please locate - 2 parts in hold - 12/15 2:45 PM");
});
