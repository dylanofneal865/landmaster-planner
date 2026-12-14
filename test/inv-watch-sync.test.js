// Run:  NODE_PATH=<dir with @supabase/supabase-js> node --test test/*.test.js
//
// Sync + writer tests for the Adjustment & Hold Watch, against an
// in-memory Supabase and a fake Acumatica OData feed. Nothing here
// touches a network.
const test = require("node:test");
const assert = require("node:assert/strict");
const Sync = require("../netlify/functions/inv-watch-sync.js");
const Write = require("../netlify/functions/inv-watch-write.js");
const I = Sync._internals;

/* ---------- in-memory Supabase ---------- */
const PK = { inv_transactions: "id", inv_watch_flags: "key", inv_watch_state: "key", sync_heartbeats: "name", audit: "id", parts: "pn", frame_schedule: "fg_sku", inv_watch_inbox: "id" };
let _autoId = 0;
function mockSupa() {
  const tables = {};
  const T = (n) => (tables[n] = tables[n] || new Map());
  function from(name) {
    const q = { filters: [], orders: [], range: null, single: false, op: "select", payload: null, opts: null };
    const b = {
      select() { return b; },
      eq(c, v) { q.filters.push(r => String(r[c]) === String(v)); return b; },
      neq(c, v) { q.filters.push(r => String(r[c]) !== String(v)); return b; },
      in(c, vs) { const s = new Set(vs.map(String)); q.filters.push(r => s.has(String(r[c]))); return b; },
      gte(c, v) { q.filters.push(r => String(r[c]) >= String(v)); return b; },
      is(c, v) { q.filters.push(r => (r[c] == null) === (v == null)); return b; },
      limit(n) { q.range = [0, n - 1]; return b; },
      or(expr) {
        const parts = expr.match(/[a-z_]+\.(?:eq\.[^,]+|in\.\([^)]*\))/g) || [];
        const preds = parts.map(p => {
          let m = p.match(/^([a-z_]+)\.eq\.(.+)$/); if (m) return r => String(r[m[1]]) === m[2];
          m = p.match(/^([a-z_]+)\.in\.\((.*)\)$/); const s = new Set(m[2].split(",")); return r => s.has(String(r[m[1]]));
        });
        q.filters.push(r => preds.some(f => f(r))); return b;
      },
      order(c, o) { q.orders.push([c, !o || o.ascending !== false]); return b; },
      range(a, z) { q.range = [a, z]; return b; },
      maybeSingle() { q.single = true; return b; },
      upsert(rows, opts) { q.op = "upsert"; q.payload = Array.isArray(rows) ? rows : [rows]; q.opts = opts || {}; return b; },
      update(patch) { q.op = "update"; q.payload = patch; return b; },
      insert(rows) { q.op = "upsert"; q.payload = Array.isArray(rows) ? rows : [rows]; q.opts = {}; return b; },
      then(res, rej) { return Promise.resolve(exec()).then(res, rej); },
    };
    function exec() {
      const tbl = T(name), pk = PK[name];
      if (q.op === "upsert") {
        for (const r of q.payload) {
          if (r[pk] == null && name === "inv_watch_inbox") r[pk] = ++_autoId;
          const id = r[pk];
          if (tbl.has(id) && q.opts.ignoreDuplicates) continue;
          tbl.set(id, Object.assign({}, tbl.get(id) || {}, JSON.parse(JSON.stringify(r))));
        }
        return { data: null, error: null };
      }
      let rows = [...tbl.values()].filter(r => q.filters.every(f => f(r)));
      if (q.op === "update") { for (const r of rows) Object.assign(r, JSON.parse(JSON.stringify(q.payload))); return { data: rows, error: null }; }
      for (const [c, asc] of q.orders.slice().reverse()) rows.sort((x, y) => (String(x[c]) < String(y[c]) ? -1 : String(x[c]) > String(y[c]) ? 1 : 0) * (asc ? 1 : -1));
      if (q.range) rows = rows.slice(q.range[0], q.range[1] + 1);
      rows = rows.map(r => JSON.parse(JSON.stringify(r)));
      return q.single ? { data: rows[0] || null, error: null } : { data: rows, error: null };
    }
    return b;
  }
  T("inv_watch_state").set("config", { key: "config", data: { enabled: true } });   // tests run with the sync switched on
  for (const pn of ["A", "B", "C", "D", "E", "Z"]) T("parts").set(pn, { pn, data: { itemType: "base_bom", cost: 10 } });
  T("parts").set("FG1", { pn: "FG1", data: { itemType: "do_not_order", cost: 9000 } });
  return { from, tables, T };
}

/* ---------- fake Acumatica feed ---------- */
const iso = (n) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
function feedRow(o) {
  const r = _feedRow(o);
  if (!("Cost" in (o || {}))) r.Cost = (Math.abs(parseFloat(r.Qty)) * parseFloat(r.UnitCost)).toFixed(4);   // the feed's Cost is the extended cost
  return r;
}
function _feedRow(o) {
  return Object.assign({ RefNbr: "", Line: "1", DocType: "Issue", TranType: "III", Date: iso(0), Part: "P", Warehouse: "WHI900", Location: "RMSTOR-LM", ToLocation: null,
    Qty: "1.000000", Direction: "-1", UnitCost: "10.0000", Cost: "10.0000", ReasonCode: null, LineDesc: null, DocDesc: null, POReceipt: null, Released: "true", SourceModule: "IN", PIRef: null,
    CreatedBy: "someone", CreatedOn: iso(0) + "T14:03:22.137" }, o);
}
function toXml(rows) {
  const enc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");
  return `<feed>` + rows.map(r => `<entry><content type="application/xml"><m:properties>` + Object.entries(r).map(([k, v]) => {
    if (v === null) return `<d:${k} m:null="true" />`;
    const type = k === "Date" ? ` m:type="Edm.DateTime"` : "";
    return `<d:${k}${type}>${enc(k === "Date" ? v + "T00:00:00" : v)}</d:${k}>`;
  }).join("") + `</m:properties></content></entry>`).join("") + `</feed>`;
}
function fakeFetch(rowsRef, stats) {
  return async (url) => {
    const u = new URL(url);
    const filter = decodeURIComponent(u.searchParams.get("$filter") || "");
    if (!filter) { if (stats) stats.calls++; return { ok: true, status: 200, text: async () => toXml(rowsRef.rows.slice(0, +u.searchParams.get("$top") || 1)) }; }   // discovery row
    const m = filter.match(/ge datetime'(\d{4}-\d{2}-\d{2})T.*lt datetime'(\d{4}-\d{2}-\d{2})T/);
    if (!m) return { ok: false, status: 400, text: async () => "bad filter " + filter };
    const top = +u.searchParams.get("$top"), skip = +u.searchParams.get("$skip");
    const inWin = rowsRef.rows.filter(r => r.Date >= m[1] && r.Date < m[2]);
    if (stats) stats.calls++;
    return { ok: true, status: 200, text: async () => toXml(inWin.slice(skip, skip + top)) };
  };
}
const ENV = { ACUMATICA_BASE_URL: "https://x.example", ACUMATICA_USERNAME: "u", ACUMATICA_PASSWORD: "p", INV_WATCH_HISTORY_START: iso(-100), INV_WATCH_HISTORY_COMPLETE: "1" };
const quiet = () => {};

function baseFeed() {
  const rc = (pn, ref, d, q) => feedRow({ RefNbr: ref, DocType: "Receipt", TranType: "RCP", Date: d, Part: pn, Location: "RECEIVING", Qty: String(q), Direction: "1", POReceipt: ref, SourceModule: "PO" });
  return [
    // A: phantom adjust-in 10 days ago, then moved to hold 2 days ago (out-line + in-line).
    rc("A", "RC000000001", iso(-90), 200),
    feedRow({ RefNbr: "WIA00000010", DocType: "Adjustment", TranType: "ADJ", Date: iso(-10), Part: "A", Location: "LM0301", Qty: "132", Direction: "1", ReasonCode: "INADJUST", LineDesc: "WDMT, OH B PILLAR", DocDesc: "bolt & nut <kit>" }),
    feedRow({ RefNbr: "WIR000000020", Line: "1", DocType: "Transfer", TranType: "TRX", Date: iso(-2), Part: "A", Location: "LM0301", ToLocation: "INVHOLD", Qty: "132", Direction: "-1" }),
    feedRow({ RefNbr: "WIR000000020", Line: "2", DocType: "Transfer", TranType: "TRX", Date: iso(-2), Part: "A", Location: "INVHOLD", Qty: "132", Direction: "1" }),
    // B: old adjust-in, outside the 30-day flag window -> evidence only.
    rc("B", "RC000000002", iso(-95), 50),
    feedRow({ RefNbr: "WIA00000003", DocType: "Adjustment", TranType: "ADJ", Date: iso(-60), Part: "B", Location: "LM0101", Qty: "40", Direction: "1" }),
    // C: tiny adjust-out, below materiality.
    rc("C", "RC000000004", iso(-80), 500),
    feedRow({ RefNbr: "WIA00000005", DocType: "Adjustment", TranType: "ADJ", Date: iso(-5), Part: "C", Location: "LM0102", Qty: "2", Direction: "-1", UnitCost: "1.00", Cost: "2.00" }),
    // D: real stock moved to hold yesterday on a one-row transfer.
    rc("D", "RC000006213", iso(-6), 170),
    feedRow({ RefNbr: "WIR000040984", DocType: "Transfer", TranType: "TRX", Date: iso(-1), Part: "D", Location: "RMSTOR-LM", ToLocation: "INVHOLD", Qty: "172", Direction: "-1", CreatedBy: "JMyers" }),
    // E: unreleased adjustment -- must not count.
    feedRow({ RefNbr: "WIA00000099", DocType: "Adjustment", TranType: "ADJ", Date: iso(-1), Part: "E", Location: "LM0103", Qty: "500", Direction: "1", Released: "false" }),
  ];
}

test("field map: finds the GI's own property names, refuses when a required one is missing", () => {
  const p = I.parseEntry(I.splitEntries(toXml([feedRow({ RefNbr: "R1", LineDesc: "a & b <c>" })]))[0]);
  assert.equal(p.fields.LineDesc, "a & b <c>");
  assert.equal(p.fields.PIRef, null);
  assert.equal(p.types.Date, "Edm.DateTime");
  const d = I.detectFieldMap(Object.keys(p.fields));
  assert.equal(d.map.pn, "Part"); assert.equal(d.map.lineNbr, "Line"); assert.equal(d.map.piRef, "PIRef");
  assert.deepEqual(d.missingRequired, []);
  assert.deepEqual(I.detectFieldMap(["RefNbr", "Line", "Date", "Part"]).missingRequired, ["docType", "qty", "direction"]);
  const row = I.normalizeRow(p.fields, d.map);
  assert.equal(row.id, "Issue::R1::1");
  assert.equal(row.created_on, iso(0) + "T14:03:22.137Z");
  assert.equal(row.released, true);
});

test("backfill resumes after a deadline, then flags only what is new, material and not quiet", async () => {
  const supa = mockSupa();
  const feed = { rows: baseFeed() };
  // Run 1: deadline already passed -> nothing pulled, cursor saved, no flags.
  let r = await Sync._runInvWatchSync({ supa, env: ENV, log: quiet, fetchImpl: fakeFetch(feed), deadlineAt: Date.now() - 1 });
  assert.equal(r.ok, true); assert.equal(r.partial, true);
  assert.equal(supa.T("inv_watch_flags").size, 0);
  assert.equal(supa.T("inv_watch_state").get("sync").data.backfillDone, undefined);
  // Run 2: completes.
  r = await Sync._runInvWatchSync({ supa, env: ENV, log: quiet, fetchImpl: fakeFetch(feed) });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.mode, "backfill");
  assert.equal(supa.T("inv_transactions").size, feed.rows.length);
  const st = supa.T("inv_watch_state").get("sync").data;
  assert.equal(st.backfillDone, true); assert.equal(st.filterForm, "datetime"); assert.equal(st.fieldMap.pn, "Part");
  const flags = supa.T("inv_watch_flags");
  assert.deepEqual([...flags.keys()].sort(), ["WIA00000010::A::ADJ", "WIR000000020::A::HOLD", "WIR000040984::D::HOLD"]);
  const a = flags.get("WIA00000010::A::ADJ");
  assert.equal(a.verdict, "NEVER THERE"); assert.equal(a.status, "open"); assert.equal(a.qty, 132); assert.equal(a.line_desc, "bolt & nut <kit>");
  const h = flags.get("WIR000000020::A::HOLD");
  assert.equal(h.qty, 132, "out-line + in-line counted once"); assert.equal(h.verdict, "NEVER THERE"); assert.equal(h.from_location, "LM0301");
  const d = flags.get("WIR000040984::D::HOLD");
  assert.equal(d.verdict, "SHOULD BE HERE"); assert.equal(d.created_by, "JMyers"); assert.equal(d.evidence.lastReceipt.ref, "RC000006213");
  assert.equal(d.confidence, "high");
  assert.match(supa.T("sync_heartbeats").get("inv-watch-sync").note, /backfill: 11 lines, 3 new flags/);
  assert.equal(st.backfillSkip, 0);
  assert.equal([...supa.T("audit").values()].filter(x => x.data.type === "inv-watch-sync").length, 1);
});

test("incremental run: operator fields survive, a fix is seen, reason + fix closes the flag", async () => {
  const supa = mockSupa();
  const feed = { rows: baseFeed() };
  await Sync._runInvWatchSync({ supa, env: ENV, log: quiet, fetchImpl: fakeFetch(feed) });
  const flags = supa.T("inv_watch_flags");
  // Operator emails D and records inventory's answer on it.
  const ctx = { origin: null, token: "t" };
  assert.equal((await Write._applyOp(supa, { op: "emailed", keys: ["WIR000040984::D::HOLD", "WIR000000020::A::HOLD"], by: "Dylan" }, ctx)).updated, 2);
  assert.equal(flags.get("WIR000040984::D::HOLD").status, "emailed");
  assert.equal((await Write._applyOp(supa, { op: "close", key: "WIR000040984::D::HOLD", by: "Dylan" }, ctx)).ok, false, "no reason, no close");
  assert.equal((await Write._applyOp(supa, { op: "answer", key: "WIR000040984::D::HOLD", reason: "", by: "Dylan" }, ctx)).ok, false);
  assert.equal((await Write._applyOp(supa, { op: "answer", key: "WIR000040984::D::HOLD", reason: "Moved for a QC check on the crimp", by: "Dylan" }, ctx)).status, "answered");
  assert.match((await Write._applyOp(supa, { op: "close", key: "WIR000040984::D::HOLD", by: "Dylan" }, ctx)).error, /does not show the fix yet/);
  // Nothing new in Acumatica: a second run changes nothing about status.
  await Sync._runInvWatchSync({ supa, env: ENV, log: quiet, fetchImpl: fakeFetch(feed) });
  assert.equal(flags.get("WIR000040984::D::HOLD").status, "answered");
  assert.equal(flags.get("WIR000040984::D::HOLD").reason, "Moved for a QC check on the crimp");
  assert.equal(flags.get("WIR000000020::A::HOLD").status, "emailed");
  assert.equal(flags.get("WIR000000020::A::HOLD").fixed_at ?? null, null);
  // Inventory moves the 172 back out of hold today.
  feed.rows.push(feedRow({ RefNbr: "WIT000000777", DocType: "Transfer", TranType: "TRX", Date: iso(0), Part: "D", Location: "INVHOLD", ToLocation: "LM0101", Qty: "172", Direction: "-1" }));
  const r = await Sync._runInvWatchSync({ supa, env: ENV, log: quiet, fetchImpl: fakeFetch(feed) });
  assert.equal(r.mode, "incremental");
  const d = flags.get("WIR000040984::D::HOLD");
  assert.equal(d.status, "closed"); assert.equal(d.closed_how, "fixed"); assert.equal(d.closed_by, "sync");
  assert.match(d.fixed_how, /172 left hold since/);
  // A has no reason yet: adjusting the phantom 132 out of hold fixes it but does NOT close it.
  feed.rows.push(feedRow({ RefNbr: "WIA00000200", DocType: "Adjustment", TranType: "ADJ", Date: iso(0), Part: "A", Location: "INVHOLD", Qty: "132", Direction: "-1" }));
  await Sync._runInvWatchSync({ supa, env: ENV, log: quiet, fetchImpl: fakeFetch(feed) });
  const a = flags.get("WIR000000020::A::HOLD");
  assert.ok(a.fixed_at); assert.equal(a.status, "emailed", "fixed but still open: nobody has said why");
  assert.equal(flags.has("WIA00000200::A::ADJ"), false, "the take-back is a correction, not a new flag");
  assert.ok(flags.get("WIA00000010::A::ADJ").fixed_at, "the original adjust-in is fixed by the take-back");
  // Recording the reason now closes it at once.
  assert.equal((await Write._applyOp(supa, { op: "answer", key: "WIR000000020::A::HOLD", reason: "Short count parked in hold", by: "Dylan" }, ctx)).status, "closed");
  // Explained-no-fix path and reopen.
  assert.equal((await Write._applyOp(supa, { op: "answer", key: "WIA00000010::A::ADJ", reason: "Keyed against the wrong part", by: "Dylan" }, ctx)).status, "closed");
  assert.equal((await Write._applyOp(supa, { op: "reopen", key: "WIA00000010::A::ADJ", by: "Dylan" }, ctx)).status, "answered");
});

test("a run cut short mid-week resumes at the next page, and ends with every line stored once", async () => {
  const supa = mockSupa();
  const feed = { rows: baseFeed() };
  // 12 extra lines on one day so one week spans several 2-line pages.
  for (let i = 0; i < 12; i++) feed.rows.push(feedRow({ RefNbr: "WIN" + String(i).padStart(8, "0"), Date: iso(-20), Part: "Z", SourceModule: "AM", Qty: "1" }));
  const stats = { calls: 0 };
  let budget = 9;                                    // stop after a few requests, mid-backfill
  let r = await Sync._runInvWatchSync({ supa, env: ENV, log: quiet, fetchImpl: fakeFetch(feed, stats), pageSize: 2, shouldStop: () => stats.calls >= budget });
  assert.equal(r.partial, true);
  const st = supa.T("inv_watch_state").get("sync").data;
  assert.ok(st.backfillNext && !st.backfillDone);
  const before = supa.T("inv_transactions").size;
  assert.ok(before > 0 && before < feed.rows.length, `partial load stored ${before}`);
  // Keep stopping every few requests until it finishes.
  for (let i = 0; i < 40 && !supa.T("inv_watch_state").get("sync").data.backfillDone; i++) {
    budget = stats.calls + 5;
    r = await Sync._runInvWatchSync({ supa, env: ENV, log: quiet, fetchImpl: fakeFetch(feed, stats), pageSize: 2, shouldStop: () => stats.calls >= budget });
    assert.equal(r.ok, true, JSON.stringify(r));
  }
  assert.equal(supa.T("inv_watch_state").get("sync").data.backfillDone, true);
  assert.equal(supa.T("inv_transactions").size, feed.rows.length);
  assert.equal(supa.T("inv_watch_flags").size, 3);
});

test("a feed that never answers ends the run with a note, not silently", async () => {
  const supa = mockSupa();
  const feed = { rows: baseFeed() };
  const real = fakeFetch(feed);
  let n = 0;
  const hang = (url, opts) => (++n === 1 ? real(url) : new Promise((_, rej) => { opts.signal.addEventListener("abort", () => { const e = new Error("aborted"); e.name = "AbortError"; rej(e); }); }));
  const r = await Sync._runInvWatchSync({ supa, env: ENV, log: quiet, fetchImpl: hang, requestTimeoutMs: 40 });
  assert.equal(r.ok, false);
  assert.match(r.error, /no answer from Acumatica in 0s \(\d{4}-\d{2}-\d{2}\.\.\d{4}-\d{2}-\d{2}, row 0\)/);
  assert.match(supa.T("sync_heartbeats").get("inv-watch-sync").note, /^ERROR .*no answer from Acumatica/);
  assert.equal(supa.T("inv_watch_state").get("sync").data.backfillSkip, 0);
  assert.ok(supa.T("inv_watch_state").get("sync").data.backfillNext, "cursor saved so the next tick retries the same page");
});

test("live-feed sign convention: an adjust-out arrives as negative Qty with Direction +1", async () => {
  const p = I.parseEntry(I.splitEntries(toXml([feedRow({ RefNbr: "WIA00002289", DocType: "Adjustment", TranType: "Adjustment", Qty: "-1.000000", Direction: "1", UnitCost: "9462.4200", Cost: "-9462.4200", DocDesc: "Remove duplicate return" })]))[0]);
  const row = I.normalizeRow(p.fields, I.detectFieldMap(Object.keys(p.fields)).map);
  assert.equal(row.qty, 1); assert.equal(row.direction, -1); assert.equal(row.ext_cost, 9462.42); assert.equal(row.kind, "adjustment");
  // The ordinary forms are unchanged.
  const iss = I.normalizeRow(I.parseEntry(I.splitEntries(toXml([feedRow({ RefNbr: "WIN1", Qty: "6", Direction: "-1" })]))[0]).fields, I.detectFieldMap(Object.keys(p.fields)).map);
  assert.equal(iss.qty, 6); assert.equal(iss.direction, -1);
  const adjIn = I.normalizeRow(I.parseEntry(I.splitEntries(toXml([feedRow({ RefNbr: "WIA1", DocType: "Adjustment", Qty: "20", Direction: "1" })]))[0]).fields, I.detectFieldMap(Object.keys(p.fields)).map);
  assert.equal(adjIn.qty, 20); assert.equal(adjIn.direction, 1);
  // Released blank falls back to the document status.
  const st = I.normalizeRow(I.parseEntry(I.splitEntries(toXml([feedRow({ RefNbr: "WIA2", Released: null, Status: "Balanced" })]))[0]).fields, I.detectFieldMap(Object.keys(p.fields).concat(["Status"])).map);
  assert.equal(st.released, false);
});

test("finished units and parts the planner does not buy are not flagged", async () => {
  const supa = mockSupa();
  const feed = { rows: baseFeed() };
  feed.rows.push(feedRow({ RefNbr: "WIA00002305", DocType: "Adjustment", TranType: "Adjustment", Date: iso(-1), Part: "FG1", Location: "FGSTOR-LM", Qty: "1", Direction: "1", UnitCost: "12496.90", Cost: "12496.90", DocDesc: "adjusted back in" }));
  feed.rows.push(feedRow({ RefNbr: "WIA00002306", DocType: "Adjustment", TranType: "Adjustment", Date: iso(-1), Part: "NOTINPLANNER", Location: "LM0101", Qty: "50", Direction: "1" }));
  const r = await Sync._runInvWatchSync({ supa, env: ENV, log: quiet, fetchImpl: fakeFetch(feed) });
  assert.equal(r.flags.skipped, 2);
  assert.deepEqual([...supa.T("inv_watch_flags").keys()].sort(), ["WIA00000010::A::ADJ", "WIR000000020::A::HOLD", "WIR000040984::D::HOLD"]);
  assert.equal(supa.T("inv_transactions").size, feed.rows.length, "their lines are still stored");
});

test("more candidate parts than one run can look at: the rest wait in a queue and none are lost", async () => {
  const supa = mockSupa();
  const feed = { rows: [] };
  const N = 430;                                   // one run handles 400
  for (let i = 0; i < N; i++) {
    const pn = "Q" + String(i).padStart(4, "0");
    supa.T("parts").set(pn, { pn, data: { itemType: "base_bom", cost: 10 } });
    feed.rows.push(feedRow({ RefNbr: "WIA9" + String(i).padStart(7, "0"), DocType: "Adjustment", TranType: "Adjustment", Date: iso(-3), Part: pn, Location: "LM0101", Qty: "25", Direction: "1" }));
  }
  let r = await Sync._runInvWatchSync({ supa, env: ENV, log: quiet, fetchImpl: fakeFetch(feed) });
  assert.equal(r.mode, "backfill");
  assert.equal(supa.T("inv_watch_flags").size, 400);
  assert.equal(supa.T("inv_watch_state").get("sync").data.pendingPns.length, 30);
  assert.match(supa.T("sync_heartbeats").get("inv-watch-sync").note, /30 parts still to look at/);
  r = await Sync._runInvWatchSync({ supa, env: ENV, log: quiet, fetchImpl: fakeFetch(feed) });
  assert.equal(r.mode, "incremental");
  assert.equal(supa.T("inv_watch_flags").size, N, "the 30 that waited are flagged on the next run");
  assert.equal(supa.T("inv_watch_state").get("sync").data.pendingPns.length, 0);
  // Rescan: delete some flags (as if they had never been looked at) and ask for another pass.
  for (let i = 0; i < 5; i++) supa.T("inv_watch_flags").delete(`WIA9${String(i).padStart(7, "0")}::Q${String(i).padStart(4, "0")}::ADJ`);
  assert.equal((await Write._applyOp(supa, { op: "rescan" }, {})).queued, true);
  await Sync._runInvWatchSync({ supa, env: ENV, log: quiet, fetchImpl: fakeFetch(feed) });
  await Sync._runInvWatchSync({ supa, env: ENV, log: quiet, fetchImpl: fakeFetch(feed) });
  assert.equal(supa.T("inv_watch_flags").size, N);
  assert.equal(supa.T("inv_watch_state").get("config").data.rescanRequested, false);
});

test("one run at a time: a second start while a run holds the lease pulls nothing", async () => {
  const supa = mockSupa();
  const feed = { rows: baseFeed() };
  const stats = { calls: 0 };
  let second = null;
  const inner = fakeFetch(feed, stats);
  // While the first run is mid-pull, start a second one.
  const f = async (url, opts) => { if (stats.calls === 2 && !second) second = Sync._runInvWatchSync({ supa, env: ENV, log: quiet, fetchImpl: fakeFetch(feed) }); return inner(url, opts); };
  const first = await Sync._runInvWatchSync({ supa, env: ENV, log: quiet, fetchImpl: f });
  assert.equal(first.ok, true); assert.equal(first.mode, "backfill");
  assert.deepEqual(await second, { ok: true, skipped: "another run is in progress" });
  assert.equal(supa.T("inv_watch_state").get("sync").data.leaseUntil, null, "lease released at the end");
  // A stale lease (a run that was killed) does not block forever.
  supa.T("inv_watch_state").get("sync").data.leaseUntil = new Date(Date.now() - 1000).toISOString();
  assert.equal((await Sync._runInvWatchSync({ supa, env: ENV, log: quiet, fetchImpl: fakeFetch(feed) })).mode, "incremental");
  // A failed run releases it too.
  const supa2 = mockSupa();
  const bad = async () => ({ ok: false, status: 500, text: async () => "boom" });
  assert.equal((await Sync._runInvWatchSync({ supa: supa2, env: ENV, log: quiet, fetchImpl: bad })).ok, false);
  assert.equal(supa2.T("inv_watch_state").get("sync").data.leaseUntil, null);
});

test("an untouched flag whose trigger is gone is withdrawn; one somebody acted on is kept", async () => {
  const supa = mockSupa();
  const feed = { rows: baseFeed() };
  await Sync._runInvWatchSync({ supa, env: ENV, log: quiet, fetchImpl: fakeFetch(feed) });
  const flags = supa.T("inv_watch_flags");
  // Two flags left behind by an older rule set: neither document is a trigger any more.
  flags.set("OLD1::D::HOLD", { key: "OLD1::D::HOLD", pn: "D", type: "HOLD_IN", ref_nbr: "OLD1", tran_date: iso(-4), qty: 30, status: "open" });
  flags.set("OLD2::D::HOLD", { key: "OLD2::D::HOLD", pn: "D", type: "HOLD_IN", ref_nbr: "OLD2", tran_date: iso(-4), qty: 30, status: "emailed", emailed_at: new Date().toISOString() });
  await Write._applyOp(supa, { op: "rescan" }, {});
  await Sync._runInvWatchSync({ supa, env: ENV, log: quiet, fetchImpl: fakeFetch(feed) });
  assert.equal(flags.get("OLD1::D::HOLD").status, "closed"); assert.equal(flags.get("OLD1::D::HOLD").closed_how, "withdrawn");
  assert.equal(flags.get("OLD2::D::HOLD").status, "emailed", "someone already emailed inventory about it: kept");
  assert.equal(flags.get("WIR000040984::D::HOLD").status, "open", "real flags on the same part are untouched");
});

test("a closed flag is never reopened or rewritten by the sync", async () => {
  const supa = mockSupa();
  const feed = { rows: baseFeed() };
  await Sync._runInvWatchSync({ supa, env: ENV, log: quiet, fetchImpl: fakeFetch(feed) });
  const f = supa.T("inv_watch_flags").get("WIR000040984::D::HOLD");
  Object.assign(f, { status: "closed", reason: "x", closed_how: "explained", verdict: "KEEP ME" });
  await Sync._runInvWatchSync({ supa, env: ENV, log: quiet, fetchImpl: fakeFetch(feed) });
  assert.equal(f.status, "closed"); assert.equal(f.verdict, "KEEP ME");
});

test("a feed missing a required column stops before anything is written", async () => {
  const supa = mockSupa();
  const bad = async () => ({ ok: true, status: 200, text: async () => `<feed><entry><d:RefNbr>R</d:RefNbr><d:Line>1</d:Line><d:Date>2026-01-02T00:00:00</d:Date></entry></feed>` });
  const r = await Sync._runInvWatchSync({ supa, env: ENV, log: quiet, fetchImpl: bad });
  assert.equal(r.ok, false);
  assert.match(r.error, /missing required column\(s\): docType, pn, qty, direction\. Columns seen: RefNbr, Line, Date/);
  assert.equal(supa.T("inv_transactions").size, 0);
  assert.match(supa.T("sync_heartbeats").get("inv-watch-sync").note, /^ERROR /);
});

test("probe reads a sample and writes nothing", async () => {
  const feed = { rows: baseFeed() };
  const p = await I.probe(ENV, fakeFetch(feed));
  assert.equal(p.ok, true);
  assert.equal(p.fieldMap.toLocation, "ToLocation");
  assert.ok(p.kinds.transfer >= 1);
  assert.ok(p.triggersInSample.some(t => t.key === "WIR000040984::D::HOLD"));
  assert.deepEqual(p.columnsSeen.slice(0, 3), ["RefNbr", "Line", "DocType"]);
});

test("the date filter is written against the GI's own date column name", async () => {
  const supa = mockSupa();
  const rows = baseFeed().map(r => { const o = Object.assign({}, r, { TranDate: r.Date }); delete o.Date; return o; });
  const seen = [];
  const f = async (url) => {
    const u = new URL(url); const filter = decodeURIComponent(u.searchParams.get("$filter") || ""); seen.push(filter);
    const xml = (list) => toXml(list).replace(/<d:TranDate>(\d{4}-\d{2}-\d{2})<\/d:TranDate>/g, "<d:TranDate>$1T00:00:00</d:TranDate>");
    if (!filter) return { ok: true, status: 200, text: async () => xml(rows.slice(0, 1)) };
    const m = filter.match(/^TranDate ge datetime'(\d{4}-\d{2}-\d{2})T.*TranDate lt datetime'(\d{4}-\d{2}-\d{2})T/);
    if (!m) return { ok: false, status: 400, text: async () => "bad filter" };
    const top = +u.searchParams.get("$top"), skip = +u.searchParams.get("$skip");
    return { ok: true, status: 200, text: async () => xml(rows.filter(r => r.TranDate >= m[1] && r.TranDate < m[2]).slice(skip, skip + top)) };
  };
  const r = await Sync._runInvWatchSync({ supa, env: ENV, log: quiet, fetchImpl: f });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(supa.T("inv_watch_state").get("sync").data.fieldMap.date, "TranDate");
  assert.ok(seen.filter(Boolean).every(x => x.startsWith("TranDate ge ")));
  assert.equal(supa.T("inv_watch_flags").size, 3);
});

test("a deploy alone pulls nothing: the sync is off until Sync now turns it on", async () => {
  const supa = mockSupa();
  supa.T("inv_watch_state").delete("config");
  const stats = { calls: 0 };
  const feed = { rows: baseFeed() };
  const r = await Sync._runInvWatchSync({ supa, env: ENV, log: quiet, fetchImpl: fakeFetch(feed, stats) });
  assert.deepEqual(r, { ok: true, skipped: "not enabled" });
  assert.equal(stats.calls, 0, "Acumatica was not called");
  assert.equal(supa.T("inv_transactions").size, 0);
  assert.equal(supa.T("sync_heartbeats").size, 0);
  // Sync now flips the switch (the hand-off itself needs a site URL, absent here).
  const w = await Write._applyOp(supa, { op: "runNow", by: "Dylan" }, { origin: "http://127.0.0.1:9", token: "t" });
  assert.equal(supa.T("inv_watch_state").get("config").data.enabled, true);
  assert.equal(supa.T("inv_watch_state").get("config").data.enabledBy, "Dylan");
  assert.equal(w.ok, false, "no background function to reach in the test");
  const r2 = await Sync._runInvWatchSync({ supa, env: ENV, log: quiet, fetchImpl: fakeFetch(feed, stats) });
  assert.equal(r2.mode, "backfill");
});

test("setConfig keeps only known keys", async () => {
  const supa = mockSupa();
  const r = await Write._applyOp(supa, { op: "setConfig", config: { holdLocations: "invhold, lmhold ,qchold", minUnits: 10, evil: 1, historyComplete: 1 } }, {});
  assert.deepEqual(r.config, { enabled: true, holdLocations: ["INVHOLD", "LMHOLD", "QCHOLD"], minUnits: 10, historyComplete: true });
  assert.deepEqual((await Write._applyOp(supa, { op: "setConfig", config: { flagItemTypes: "Base_BOM, service" } }, {})).config.flagItemTypes, ["base_bom", "service"]);
});

/* ---------- inbox + daily email ---------- */
const flagRow = (o) => Object.assign({ key: "K", pn: "A", ref_nbr: "WIA00000001", type: "ADJ_IN", verdict: "NEVER THERE", status: "open", qty: 10, value: 100, tran_date: iso(-2),
  location: "LM0101", created_by: "someone", followup_count: 0, reason: null, emailed_at: null, answered_at: null, fixed_at: null, evidence: {}, split: { unbacked: 10, backed: 0 } }, o);

test("inbox: sent-marks and answers go through the tab's own rules", async () => {
  const supa = mockSupa();
  supa.T("inv_watch_flags").set("K1", flagRow({ key: "K1" }));
  supa.T("inv_watch_flags").set("K2", flagRow({ key: "K2", fixed_at: new Date().toISOString() }));
  supa.T("inv_watch_flags").set("K3", flagRow({ key: "K3", status: "closed" }));
  await supa.from("inv_watch_inbox").insert([
    { action: "emailed", flag_key: "K1", by: "daily email" },
    { action: "emailed", flag_key: "K2", by: "daily email" },
    { action: "answer", flag_key: "K2", text: "Found at LM0404, moved back.", by: "inventory@whisperev.com" },
    { action: "answer", flag_key: "K1", text: "   ", by: "inventory@whisperev.com" },        // no reason: must not apply
    { action: "answer", flag_key: "K3", text: "late answer", by: "inventory@whisperev.com" }, // closed: must not apply
    { action: "answer", flag_key: "NOPE", text: "x", by: "inventory@whisperev.com" },         // unknown flag
    { action: "digest_sent", text: "{}" },                                                    // bookkeeping: left alone
  ]);
  const r = await I.processInbox(supa, () => {});
  assert.equal(r.applied, 3);
  assert.equal(r.failed, 3);
  const f = (k) => supa.T("inv_watch_flags").get(k);
  assert.equal(f("K1").status, "emailed");
  assert.ok(f("K1").emailed_at);
  assert.equal(f("K1").reason, null);
  assert.equal(f("K2").status, "closed");               // reason + fix already in Acumatica
  assert.equal(f("K2").reason, "Found at LM0404, moved back.");
  assert.equal(f("K3").status, "closed");
  assert.equal(f("K3").reason, null);
  const rows = [...supa.T("inv_watch_inbox").values()];
  assert.equal(rows.filter(x => x.processed_at).length, 6);
  assert.equal(rows.find(x => x.action === "digest_sent").processed_at, undefined);
  // a second pass applies nothing twice
  const again = await I.processInbox(supa, () => {});
  assert.deepEqual([again.applied, again.failed], [0, 0]);
});

test("inbox: a follow-up counts once and restarts the clock", async () => {
  const supa = mockSupa();
  const old = new Date(Date.now() - 6 * 864e5).toISOString();
  supa.T("inv_watch_flags").set("K1", flagRow({ key: "K1", status: "emailed", emailed_at: old }));
  await supa.from("inv_watch_inbox").insert([{ action: "followup", flag_key: "K1", by: "daily email" }]);
  await I.processInbox(supa, () => {});
  const f = supa.T("inv_watch_flags").get("K1");
  assert.equal(f.followup_count, 1);
  assert.ok(f.emailed_at > old);
});

test("daily email: stored whole, numbered, with the flag behind each number", async () => {
  const supa = mockSupa();
  const old = new Date(Date.now() - 8 * 864e5).toISOString();
  supa.T("parts").set("A", { pn: "A", data: { itemType: "base_bom", cost: 10, onHand: 500, daily: 10 } });
  supa.T("parts").set("B", { pn: "B", data: { itemType: "base_bom", cost: 10, onHand: 20, daily: 10 } });
  supa.T("inv_watch_flags").set("N1", flagRow({ key: "N1", pn: "A", ref_nbr: "WIA00000011", value: 900 }));
  supa.T("inv_watch_flags").set("N2", flagRow({ key: "N2", pn: "B", ref_nbr: "WIA00000012", value: 60 }));
  supa.T("inv_watch_flags").set("F1", flagRow({ key: "F1", pn: "C", ref_nbr: "WIA00000013", status: "emailed", emailed_at: old }));
  supa.T("inv_watch_flags").set("F2", flagRow({ key: "F2", pn: "D", ref_nbr: "WIA00000014", status: "emailed", emailed_at: old, followup_count: 2 }));
  supa.T("inv_watch_flags").set("A1", flagRow({ key: "A1", pn: "E", ref_nbr: "WIA00000015", status: "answered", reason: "will count", answered_at: old, emailed_at: old }));
  supa.T("inv_watch_flags").set("A2", flagRow({ key: "A2", pn: "E", ref_nbr: "WIA00000016", status: "answered", reason: "counted", answered_at: old, emailed_at: old, fixed_at: old }));
  supa.T("inv_watch_flags").set("X1", flagRow({ key: "X1", pn: "Z", ref_nbr: "WIA00000017", status: "closed" }));
  supa.T("inv_watch_flags").set("M1", flagRow({ key: "M1", pn: "A", ref_nbr: "CIA00000018", created_by: "doneal", value: 99999 }));   // purchasing's own adjustment
  const cfg = I.configFromEnv({}, {});
  const d = await I.buildDigestState(supa, cfg, { to: ["inventory@whisperev.com"], cc: [] }, () => {}, new Date());
  assert.deepEqual(d.to, ["inventory@whisperev.com"]);
  assert.deepEqual(d.lines.map(l => [l.n, l.key, l.section]), [[1, "N2", "fresh"], [2, "N1", "fresh"], [3, "F1", "followUps"], [4, "A1", "notFixed"]]);   // B has 2 days of cover, so it leads
  assert.deepEqual(d.forOwner.map(f => f.key), ["F2", "M1"]);    // two follow-ups with no reason, and purchasing's own document
  assert.ok(!d.body.includes("CIA00000018"));
  assert.match(d.body, /^Good (morning|afternoon),\n\nThis is an automated message\. Our system flagged the items below and needs a reason for each one\./);
  assert.match(d.body, /\n1\. .*WIA00000012/);
  assert.match(d.body, /\n4\. .*WIA00000015/);
  assert.ok(!d.body.includes("WIA00000017") && !d.body.includes("WIA00000016") && !d.body.includes("WIA00000014"));
  assert.deepEqual(require("../lib/inv-watch-engine.js").emailViolations(d.body), []);
  assert.equal(supa.T("inv_watch_state").get("digest").data.subject, d.subject);
});

test("config: the daily email's addresses are cleaned before they are stored", async () => {
  const supa = mockSupa();
  const r = await Write._applyOp(supa, { op: "setConfig", config: { contacts: { to: "inventory@whisperev.com; not-an-address", cc: ["doneal@whisperusa.com"] } }, by: "t" }, {});
  assert.equal(r.ok, true);
  const c = supa.T("inv_watch_state").get("config").data.contacts;
  assert.deepEqual(c, { to: ["inventory@whisperev.com"], cc: ["doneal@whisperusa.com"] });
});
