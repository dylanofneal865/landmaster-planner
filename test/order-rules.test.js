// Run:  node --test test/
const test = require("node:test");
const assert = require("node:assert/strict");
const R = require("../lib/order-rules.js");
const K = "spencer industries";
// Live planner numbers, Dec 30 2026.
const S = (daily, onHand, onPO = 0, canFill = true) => ({ daily, onHand, onPO, canFill });
const hoods = () => ({ "18428": S(0.39, 20), "18431": S(1.73, 188), "18434": S(0.93, 103), "19630": S(0.43, 73), "CP00011": S(1.52, 189) });
const to = (res) => Object.fromEntries(res.changes.map(c => [c.pn, c.to]));
const after = (q, res) => ({ ...q, ...to(res) });

test("suppliers and parts without rules are untouched", () => {
  assert.equal(R.check("fastenal", { "18072": 1 }, {}), null);
  assert.equal(R.roundPart("fastenal", "18072", 7), 7);
  assert.equal(R.roundPart(K, "18754", 7), 7);
  assert.equal(R.roundPart(K, "18072", 0), 0);
  assert.equal(R.roundPart(K, "constructor", 7), 7);
});
test("single tools: MOQ then full skids", () => {
  const exp = { "18072": 260, "18075": 300, "18168": 500, "18215": 150, "18542": 100, "18793": 50, "19451": 312, "19453": 240, "19517": 150, "2-18337": 300 };
  for (const [pn, q] of Object.entries(exp)) assert.equal(R.roundPart(K, pn, 1), q, pn);
  assert.equal(R.roundPart(K, "18072", 261), 312);
});
test("equal sets pull in the missing side", () => {
  assert.deepEqual(to(R.check(K, { "18508": 200 }, {})), { "18509": 200 });
  assert.deepEqual(to(R.check(K, { "18162": 10 }, {})), { "18162": 75, "18163": 75 });
  assert.equal(R.check(K, { "18162": 75, "18163": 75 }, {}).issues.length, 0);
  assert.deepEqual(to(R.check(K, { "18901": 50 }, {})), { "18796": 50 });
});
test("camo floor is 108, other hoods 72, skids of 18", () => {
  assert.equal(R.roundPart(K, "18434", 10), 108);
  assert.equal(R.roundPart(K, "18431", 10), 72);
  assert.equal(R.roundPart(K, "18431", 73), 90);
});
test("hoods fill to exactly 252 and beat every other legal mix", () => {
  const st = hoods(); st["18428"].canFill = false;
  const q = { "18431": 72 };
  const got = after(q, R.check(K, q, st));
  const pns = ["18431", "18434", "19630", "CP00011"];
  const score = m => pns.map(p => R.cover(st[p], m[p] || 0)).sort((a, b) => a - b);
  assert.equal(Object.values(got).reduce((a, b) => a + b, 0), 252);
  const mine = score(got);
  const opts = pn => [0].concat(Array.from({ length: 15 }, (_, i) => i * 18).filter(n => n >= (pn === "18434" ? 108 : 72)));
  for (const a of opts("18431").filter(n => n >= 72)) for (const b of opts("18434")) for (const c of opts("19630")) for (const d of opts("CP00011")) {
    if (a + b + c + d !== 252) continue;
    const s = score({ "18431": a, "18434": b, "19630": c, "CP00011": d });
    for (let i = 0; i < 4; i++) { if (Math.abs(s[i] - mine[i]) < 1e-9) continue; assert.ok(mine[i] > s[i], JSON.stringify([a, b, c, d])); break; }
  }
});
test("combined minimum already met is left alone", () => {
  assert.equal(R.check(K, { "18434": 108, "CP00011": 144 }, hoods()).issues.length, 0);
  assert.equal(R.check(K, { "19450": 350, "19602": 150 }, {}).issues.length, 0);
});
test("surrounds fill to 500 by run-out, not by equal halves", () => {
  const st = { "19450": S(4.654, 530, 250), "19602": S(0.647, 148) };
  const a = after({ "19450": 250 }, R.check(K, { "19450": 250 }, st));
  assert.deepEqual(a, { "19450": 470, "19602": 30 });
});
test("nothing usable to fill with: flagged, not guessed", () => {
  assert.equal(R.check(K, { "18431": 72 }, {}).unfixable, true);
});
test("a fix always passes a re-check and never lowers a line (random)", () => {
  let x = 7; const rnd = n => (x = (x * 48271) % 2147483647) % n;
  const all = R.partsFor(K);
  for (let i = 0; i < 400; i++) {
    const q = {}, st = {};
    for (const pn of all) { st[pn] = S(1 + rnd(50) / 10, rnd(500), rnd(300)); if (rnd(4) === 0) q[pn] = rnd(600); }
    const res = R.check(K, q, st), a = after(q, res);
    for (const pn in q) assert.ok(a[pn] >= q[pn]);
    assert.equal(R.check(K, a, st).issues.length, 0, JSON.stringify(q));
  }
});
