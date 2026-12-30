/* =====================================================
   03-calc.js
   Sections: FINISHED GOODS + BOM EXPLOSION, COMPUTATION ENGINE — alerts, days of cover, etc., AUDIT
   ===================================================== */

/* ============================================================
   FINISHED GOODS — the SKUs whose multi-level BOMs we explode to
   derive base-BOM demand. Edit this list directly to add/remove FGs.
   ============================================================ */
// Engineering's authoritative 91-SKU list, ordered by chassis pair
// (N6/T6, N7/U7, AMP/E7) with the shared base-chassis SKUs at the end.
// Descriptions preserved verbatim from the Engineering paste — do not
// spell-correct in place ("CLASSIS" for the two N6 4WD variants is
// intentional, matching how the drawings ship). Shape: array of
// { pn, desc } objects. Callers in js/13-page-settings.js and
// js/19-page-usage.js were updated to destructure .pn where needed.
const FINISHED_GOODS = [
  { pn: "CA00151", desc: "N6 CLASSIC - STD 2WD W/O EPS (POLY)" },
  { pn: "JA26001", desc: "T6 TRAIL CLASSIC - STD 2WD W/O EPS (POLY)" },
  { pn: "CA00416", desc: "N6 CLASSIC - STD 2WD EPS (POLY)" },
  { pn: "JA26039", desc: "T6 TRAIL EPS - STD 2WD (POLY)" },
  { pn: "CA00152", desc: "N6 CLASSIS - STD 4WD W/O EPS (POLY)" },
  { pn: "JA26002", desc: "T6 TRAIL CLASSIC - STD 4WD W/O EPS (POLY)" },
  { pn: "CA00417", desc: "N6 CLASSIS - STD 4WD EPS (POLY)" },
  { pn: "JA26040", desc: "T6 TRAIL EPS - STD 4WD (POLY)" },
  { pn: "CA00213", desc: "N7 CLASSIC - STD 2WD, W/O EPS (POLY)" },
  { pn: "JA26003", desc: "U7 TRAIL CLASSIC - STD 2WD, W/O EPS (POLY)" },
  { pn: "CA00214", desc: "N7 CLASSIC - STD 2WD, W/O EPS (STEEL)" },
  { pn: "JA26004", desc: "U7 TRAIL CLASSIC - STD 2WD, W/O EPS (STEEL)" },
  { pn: "CA00135", desc: "N7 CLASSIC - STD 4WD, W/O EPS (POLY)" },
  { pn: "JA26005", desc: "U7 TRAIL CLASSIC - STD 4WD, W/O EPS (POLY)" },
  { pn: "CA00212", desc: "N7 CLASSIC - STD 4WD, W/O EPS (STEEL)" },
  { pn: "JA26006", desc: "U7 TRAIL CLASSIC - STD 4WD, W/O EPS (STEEL)" },
  { pn: "CA00419", desc: "N7 CLASSIC - STD 4WD, W EPS (POLY)" },
  { pn: "JA26042", desc: "U7 TRAIL EPS - STD 4WD (POLY)" },
  { pn: "CA00415", desc: "N7 CLASSIC - STD 4WD, W EPS (STEEL)" },
  { pn: "JA26007", desc: "U7 TRAIL EPS - STD 4WD (STEEL)" },
  { pn: "CA00136", desc: "N7 TOURING - STD EPS" },
  { pn: "JA26038", desc: "U7 TRAIL EXPEDITION - STD" },
  { pn: "CA00138", desc: "N7 RANCH - STD" },
  { pn: "JA26008", desc: "U7 TRAIL OUTFITTER - STD 4WD" },
  { pn: "CA00141", desc: "N7 WILDERNESS, STD" },
  { pn: "JA26009", desc: "U7 TRAIL BACKCOUNTRY - STD" },
  { pn: "CA00215", desc: "N7 CLASSIC - CREW 2WD, POLY BED (EPS)" },
  { pn: "JA26010", desc: "U7 TRAIL EPS - CREW 2WD (POLY)" },
  { pn: "CA00216", desc: "N7 CLASSIC - CREW 2WD, STEEL BED (EPS)" },
  { pn: "JA26011", desc: "U7 TRAIL EPS - CREW 2WD (STEEL)" },
  { pn: "CA00217", desc: "N7 CLASSIC - CREW 4WD, POLY BED (EPS)" },
  { pn: "JA26012", desc: "U7 TRAIL EPS - CREW 4WD (POLY)" },
  { pn: "CA00218", desc: "N7 CLASSIC - CREW 4WD, STEEL BED (EPS)" },
  { pn: "JA26013", desc: "U7 TRAIL EPS - CREW 4WD (STEEL)" },
  { pn: "CA00137", desc: "N7 TOURING - CREW (EPS)" },
  { pn: "JA26014", desc: "U7 TRAIL EXPEDITION - CREW" },
  { pn: "CA00139", desc: "N7 RANCH - CREW (EPS)" },
  { pn: "JA26015", desc: "U7 TRAIL OUTFITTER - CREW" },
  { pn: "CA00142", desc: "N7 WILDERNESS - CREW (EPS)" },
  { pn: "JA26016", desc: "U7 TRAIL BACKCOUNTRY - CREW" },
  { pn: "CA00219", desc: "N7 CLASSIC - HD (EPS)" },
  { pn: "JA26017", desc: "U7 TRAIL EPS - HD" },
  { pn: "CA00140", desc: "N7 RANCH - HD" },
  { pn: "JA26018", desc: "U7 TRAIL OUTFITTER - HD" },
  { pn: "CA00143", desc: "AMP CLASSIC - STD 4WD W/O EPS - POLY BED" },
  { pn: "JA26019", desc: "E7 RANGE CLASSIC - STD 4WD (POLY)" },
  { pn: "CA00205", desc: "AMP CLASSIC - STD 2WD W/O EPS - POLY BED" },
  { pn: "JA26020", desc: "E7 RANGE CLASSIC - STD 2WD (POLY)" },
  { pn: "CA00206", desc: "AMP CLASSIC - STD 2WD, W/O EPS - STEEL BED" },
  { pn: "JA26021", desc: "E7 RANGE CLASSIC - STD 2WD (STEEL)" },
  { pn: "CA00210", desc: "AMP CLASSIC - STD 4WD W/O EPS - STEEL BED" },
  { pn: "JA26022", desc: "E7 RANGE CLASSIC - STD 4WD (STEEL)" },
  { pn: "CA00197", desc: "AMP - STD 2WD, EPS - STEEL BED" },
  { pn: "JA26023", desc: "E7 RANGE EPS - STD 2WD (STEEL)" },
  { pn: "CA00198", desc: "AMP - STD 2WD, EPS - POLY BED" },
  { pn: "JA26024", desc: "E7 RANGE EPS - STD 2WD (POLY)" },
  { pn: "CA00190", desc: "AMP - STD 4WD, EPS - STEEL BED" },
  { pn: "JA26025", desc: "E7 RANGE EPS - STD 4WD (STEEL)" },
  { pn: "CA00418", desc: "AMP - STD 4WD EPS (POLY)" },
  { pn: "JA26041", desc: "E7 RANGE EPS - STD 4WD (POLY)" },
  { pn: "CA00144", desc: "AMP TOURING - STANDARD (EPS)" },
  { pn: "JA26026", desc: "E7 RANGE EXPEDITION - STD" },
  { pn: "CA00146", desc: "AMP RANCH - STANDARD (EPS)" },
  { pn: "JA26027", desc: "E7 RANGE OUTFITTER - STD" },
  { pn: "CA00149", desc: "AMP WILDERNESS - STANDARD (EPS)" },
  { pn: "JA26028", desc: "RANGE BACKCOUNTRY - STD" },
  { pn: "CA00145", desc: "AMP TOURING - CREW (EPS)" },
  { pn: "JA26029", desc: "E7 RANGE EXPEDITION - CREW" },
  { pn: "CA00147", desc: "AMP RANCH - CREW (EPS)" },
  { pn: "JA26030", desc: "E7 RANGE OUTFITTER - CREW" },
  { pn: "CA00150", desc: "AMP WILDERNESS - CREW (EPS)" },
  { pn: "JA26031", desc: "E7 RANGE BACKCOUNTRY - CREW" },
  { pn: "CA00207", desc: "AMP CLASSIC - CREW 2WD, EPS - POLY BED" },
  { pn: "JA26032", desc: "E7 RANGE EPS CREW, 2WD (POLY)" },
  { pn: "CA00208", desc: "AMP CLASSIC - CREW 2WD, EPS - STEEL BED" },
  { pn: "JA26033", desc: "E7 RANGE EPS CREW, 2WD (STEEL)" },
  { pn: "CA00191", desc: "AMP - CREW 4WD, EPS - STEEL BED" },
  { pn: "JA26034", desc: "E7 RANGE EPS CREW, 4WD (STEEL)" },
  { pn: "CA00211", desc: "AMP - CREW 4WD, EPS (POLY)" },
  { pn: "JA26035", desc: "E7 RANGE EPS CREW, 4WD (POLY)" },
  { pn: "CA00201", desc: "AMP - CLASSIC HD 4WD, G7 (EPS)" },
  { pn: "JA26036", desc: "E7 RANGE EPS - HD" },
  { pn: "CA00148", desc: "AMP RANCH - HD (EPS)" },
  { pn: "JA26037", desc: "E7 RANGE OUTFITTER - HD" },
  { pn: "JA27001", desc: "N6-T6 STD BASE CHASSIS (GAS)" },
  { pn: "JA27002", desc: "N7-T7 STD BASE CHASSIS (GAS)" },
  { pn: "JA27003", desc: "N7-U7 CREW BASE CHASSIS (GAS)" },
  { pn: "JA27004", desc: "N7-U7 HD BASE CHASSIS (GAS)" },
  { pn: "JA27005", desc: "AMP-E7 STD BASE CHASSIS (EV)" },
  { pn: "JA27006", desc: "AMP-E7 CREW BASE CHASSIS (EV)" },
  { pn: "JA27007", desc: "AMP-E7 HD BASE CHASSIS (EV)" },
];

/* ============================================================
   BOM EXPLOSION ENGINE — walks DB.bomLinks from a finished-good
   SKU down through every sub-assembly to the rolled-up buyable
   leaf parts (multiplying qty through each level). Single-pass
   cycle guard, memoized parent→children index.
   ============================================================ */

// Memoized parent→children index built from DB.bomLinks. Rebuilds only when
// the underlying array reference changes (e.g. after cloud sync replaces it),
// so 16k+ links don't get re-grouped on every explodeBOM call.
let _bomIndex = null;
let _bomIndexSource = null;
function getBomChildrenIndex() {
  const src = (typeof DB !== "undefined" && Array.isArray(DB.bomLinks)) ? DB.bomLinks : [];
  if (_bomIndex && _bomIndexSource === src) return _bomIndex;
  const map = new Map();
  for (const ln of src) {
    if (!ln || !ln.parent || !ln.child) continue;
    let arr = map.get(ln.parent);
    if (!arr) { arr = []; map.set(ln.parent, arr); }
    arr.push({ child: ln.child, qty: Number(ln.qty) || 0, uom: ln.uom || "" });
  }
  _bomIndex = map;
  _bomIndexSource = src;
  return map;
}

// True iff `pn` appears as a parent in any BOM link (it's an assembly that
// explodes further). Anything else is treated as a buyable leaf — including
// PNs not in the catalog at all (they still get rolled up; the page flags
// them so engineering can decide whether they belong in DB.parts).
function isSubAssembly(pn) {
  return getBomChildrenIndex().has(pn);
}

// Walk the BOM tree from `fgSku` and return the rolled-up leaf list.
// Result shape:
//   {
//     leaves: [{ pn, qtyPerUnit, uom }] sorted by pn,
//     distinctLeafCount,
//     totalPieces,
//     warnings: [string],   // cycles or depth blow-outs
//   }
// Quantities multiply through every level: if FG → SubA (qty 2) → Leaf (qty 3),
// the leaf contributes 6 per FG unit. A leaf reached via multiple branches has
// its qtys summed in the final rollup.
function explodeBOM(fgSku) {
  const index = getBomChildrenIndex();
  if (!index.has(fgSku)) {
    return {
      leaves: [],
      distinctLeafCount: 0,
      totalPieces: 0,
      warnings: [`No BOM defined for ${fgSku} in bom_links`],
    };
  }

  const leafTotals = new Map();    // pn -> { qty, uom }
  const warnings = [];
  const MAX_DEPTH = 64;            // belt-and-suspenders on top of cycle detection

  function visit(parent, parentMultiplier, ancestors, depth) {
    if (depth > MAX_DEPTH) {
      warnings.push(`Max depth ${MAX_DEPTH} exceeded under ${fgSku} (at ${parent})`);
      return;
    }
    if (ancestors.has(parent)) {
      warnings.push(`Cycle detected: ${parent} appears in its own ancestry under ${fgSku}`);
      console.warn(`[bom] cycle under ${fgSku}: ${parent}`);
      return;
    }
    const children = index.get(parent);
    if (!children) return;
    ancestors.add(parent);
    for (const c of children) {
      const m = parentMultiplier * (Number(c.qty) || 0);
      if (index.has(c.child)) {
        visit(c.child, m, ancestors, depth + 1);
      } else {
        const prev = leafTotals.get(c.child);
        if (prev) {
          prev.qty += m;
          if (!prev.uom && c.uom) prev.uom = c.uom;
        } else {
          leafTotals.set(c.child, { qty: m, uom: c.uom || "" });
        }
      }
    }
    ancestors.delete(parent);
  }

  visit(fgSku, 1, new Set(), 0);

  const leaves = [];
  let totalPieces = 0;
  for (const [pn, { qty, uom }] of leafTotals.entries()) {
    leaves.push({ pn, qtyPerUnit: qty, uom });
    totalPieces += qty;
  }
  leaves.sort((a, b) => String(a.pn).localeCompare(String(b.pn)));

  return { leaves, distinctLeafCount: leaves.length, totalPieces, warnings };
}

/* ============================================================
   COMPUTATION ENGINE — alerts, days of cover, etc.
   ============================================================ */
// Lead time in days (using calendar days for stockout math; weeks→days via 7)
function leadTimeDays(part) {
  return Math.round((part.ltWeeks || 0) * 7);
}

// PRE-LAUNCH FORCE-ADMIT: the BRIDGE test (replaces the PO-presence test).
//
// The old admission gate required onPO === 0 -- "a PO exists, so the part
// is handled". Two live parts disproved that: JP00038 (5 on PO = 1.3 days
// at 3.91/day, order-by passed Jul 18) and CP00591-2 (345 on PO across
// weekly drops, projected runout 12/22 against a 12-week lead -- its next
// buy window opened Sep 9). A PO's presence says nothing about whether it
// BRIDGES to the next order.
//
// Bridge test: admit when the projected runout -- PO-inclusive, cut-in-
// aware, the same number the drawer banner prints -- lands BEFORE
// today + leadTimeDays + safetyDays. No finite runout inside the horizon
// means the part is covered: stay silent. onPO === 0 is kept as an
// alternative so the zero-PO path behaves exactly as before.
//
// Pure: every input is a number or boolean, so the six live shapes can be
// asserted directly.
function preLaunchBridgeAdmit(runoutDays, leadDays, safetyDays) {
  const r = Number(runoutDays);
  if (!Number.isFinite(r)) return false;                       // beyond horizon = covered
  return r < (Number(leadDays) || 0) + (Number(safetyDays) || 0);
}
function preLaunchForceAdmitEligible(f) {
  if (!f || !f.preLaunch) return false;
  if (String(f.itemType || "").toLowerCase().trim() !== "base_bom") return false;
  if (f.hasBlanket) return false;                              // RELEASE tier owns it
  if (!f.orderByPassed) return false;
  return f.onPO === 0 || preLaunchBridgeAdmit(f.runoutDays, f.leadDays, f.safetyDays);
}

/* ------------------------------------------------------------------
   WORKDAY ⇄ CALENDAR conversion (shared, single source of truth)

   dailyUse is a PER-WORKDAY rate (units consumed per working day — the usage
   page divides by workdays, not calendar days). So "(onHand + incoming) /
   dailyUse" is a count of WORKDAYS of cover, and it must be walked across the
   calendar skipping non-workdays to land on the real runout DATE — NOT added
   as calendar days (the bug) and NOT scaled by a 7/5 average (imprecise).

   The INVERSE direction has the SAME anti-average rule: given a calendar-day
   window (lead + safety + horizon), the workdays of demand it accumulates
   depends on which weekday the anchor falls on. calendarDaysToWorkdays walks
   the partial week via isWorkday for exactness — same shape as its forward
   sibling — so a 30-day horizon starting Tue-Wed and starting Fri-Sat give
   different (correct) workday counts.

   workdaysPerWeek is ALWAYS read from settings through effectiveWorkdaysPerWeek
   — never hardcode 5 — so changing it visibly shifts every runout date.
   ------------------------------------------------------------------ */
function effectiveWorkdaysPerWeek() {
  const w = Number(DB.settings && DB.settings.workdaysPerWeek);
  return Math.min(7, Math.max(1, Number.isFinite(w) ? Math.round(w) : 5));
}

// Workdays are the first `wpw` days of the week counting from Monday:
//   wpw=5 → Mon–Fri, wpw=6 → Mon–Sat, wpw=4 → Mon–Thu, wpw=7 → every day.
function isWorkday(date, wpw = effectiveWorkdaysPerWeek()) {
  const mondayIdx = (date.getDay() + 6) % 7; // Mon=0 … Sun=6
  return mondayIdx < wpw;
}

// Convert a (possibly fractional) number of WORKDAYS of cover into CALENDAR
// days from `startDate`, anchored to startDate's actual weekday so the result
// is exact (not a 7/5 average). Stock runs out on the k-th workday, where
// k = ceil(coverWorkdays) — that workday's calendar offset is the runout date.
// O(1): whole weeks map 1:1 (any 7 consecutive calendar days hold exactly wpw
// workdays, regardless of phase), so we skip floor((k-1)/wpw) weeks in one
// step, then walk the final partial week (≤ ~7 iterations) across the calendar
// skipping non-workdays. The epsilon guards float noise (e.g. 15/3 = 5.0000001)
// from rounding the runout a day late.
function workdaysToCalendarDays(coverWorkdays, startDate = TODAY, wpw = effectiveWorkdaysPerWeek()) {
  if (!Number.isFinite(coverWorkdays) || coverWorkdays <= 0) return 0;
  if (wpw >= 7) return Math.ceil(coverWorkdays - 1e-9); // every calendar day is a workday
  const k = Math.ceil(coverWorkdays - 1e-9);            // runout occurs on the k-th workday
  if (k <= 0) return 0;
  const fullWeeks = Math.floor((k - 1) / wpw);          // complete weeks before the final partial
  let cursor = fullWeeks * 7;                            // wpw workdays ⇆ 7 calendar days
  let workdaysLeft = k - fullWeeks * wpw;                // in [1, wpw]
  while (workdaysLeft > 0) {
    cursor += 1;
    if (isWorkday(addDays(startDate, cursor), wpw)) workdaysLeft -= 1;
  }
  return cursor;
}

// Convert a number of CALENDAR days (starting from `startDate + 1`, matching
// workdaysToCalendarDays's cursor convention) into the count of WORKDAYS that
// fall inside that interval. Same anchor-and-partial-week shape as its
// sibling: whole 7-day weeks contribute exactly wpw workdays each
// (independent of phase, because any 7 consecutive calendar days hold wpw
// workdays), then the remaining ≤6 days are walked via isWorkday. O(1) up
// to a fixed small constant.
//
// Round-trip property: workdaysToCalendarDays(calendarDaysToWorkdays(n)) ≤ n
// for every n. The equality holds when day n lands on a workday; when day n
// lands on a weekend the forward sibling snaps back to the nearest earlier
// workday (never a later day). See _printQtyImpact's round-trip block for
// the full 1..200 check.
function calendarDaysToWorkdays(calDays, startDate = TODAY, wpw = effectiveWorkdaysPerWeek()) {
  if (!Number.isFinite(calDays) || calDays <= 0) return 0;
  if (wpw >= 7) return Math.floor(calDays);
  const n = Math.floor(calDays);
  if (n <= 0) return 0;
  const fullWeeks = Math.floor(n / 7);
  let workdays = fullWeeks * wpw;
  const anchorOffset = fullWeeks * 7;
  const remainder = n - anchorOffset;   // 0..6
  for (let i = 1; i <= remainder; i++) {
    if (isWorkday(addDays(startDate, anchorOffset + i), wpw)) workdays += 1;
  }
  return workdays;
}

/* ------------------------------------------------------------------
   STEPPED-RATE SUPPORT (Phase 1: read-side only).

   Data shape (Phase 2 will introduce the writers):
     part.rateStep = { prevDaily: Number, effectiveDate: "YYYY-MM-DD" }

   Semantics:
     - Burn prevDaily on workdays BEFORE effectiveDate.
     - Burn part.daily on workdays ON/AFTER effectiveDate.
     - Missing / malformed / past-dated rateStep → dailyOnDate returns
       part.daily every time, so every consumer stays byte-identical
       to today's math when no rateStep is set (the whole codebase
       today, since no writer exists yet).

   Structurally SEPARATE from dated receipts (projectOnHand's
   receipts[] handling): a rate change is a depletion-coefficient
   change; it never credits stock. No shared code with the receipt
   path — the parked stepped-receipt bug is not touched by any of
   this.
   ------------------------------------------------------------------ */
function dailyOnDate(part, date) {
  const rs = part && part.rateStep;
  if (!rs || rs.prevDaily == null || !rs.effectiveDate) return Number(part && part.daily) || 0;
  const eff = (typeof parseDateLocal === "function") ? parseDateLocal(rs.effectiveDate) : null;
  if (!eff || eff.getTime() <= TODAY.getTime()) return Number(part.daily) || 0;
  return date < eff ? (Number(rs.prevDaily) || 0) : (Number(part.daily) || 0);
}

function hasActiveRateStep(part) {
  const rs = part && part.rateStep;
  if (!rs || rs.prevDaily == null || !rs.effectiveDate) return false;
  const eff = (typeof parseDateLocal === "function") ? parseDateLocal(rs.effectiveDate) : null;
  return !!(eff && eff.getTime() > TODAY.getTime());
}

/* ------------------------------------------------------------------
   RATE-STEP PROTECTION — v-ratestep-drawer.

   A rateStep is an OPERATOR STATEMENT about the future: "this part
   drops to 1.24/day on 11/2". The trailing kit-sales average is
   exactly the thing that statement overrides, and that average stays
   polluted by the old volume for weeks after the date passes. So any
   BULK recompute that would blindly stamp the trailing number over a
   declared step must skip the part instead.

   Protection covers a step whose date is still in the FUTURE **and**
   one that has already passed but whose rateStep is still present —
   the post-date window is precisely when the trailing average is most
   wrong. The override holds until an operator clears it from the part
   drawer, which deletes rateStep and lets demand recompute resume.

   bpApplyRates (Build Plan Apply) is NOT gated here — it owns its own
   steps and deliberately rewrites/clears them; see its header.
   ------------------------------------------------------------------ */
function isRateStepProtected(part) {
  const rs = part && part.rateStep;
  return !!(rs && rs.prevDaily != null && rs.effectiveDate);
}

// "12.28 → 1.24 on 11/2" for a step that hasn't taken effect yet;
// "" once it has (the tile then just shows the live rate).
function rateStepLabel(part) {
  if (!hasActiveRateStep(part)) return "";
  const rs = part.rateStep;
  const eff = (typeof parseDateLocal === "function") ? parseDateLocal(rs.effectiveDate) : null;
  const when = eff ? ((eff.getMonth() + 1) + "/" + eff.getDate()) : String(rs.effectiveDate);
  const f = (n) => (typeof fmtNum === "function") ? fmtNum(n, 2) : String(Math.round(Number(n) * 100) / 100);
  return `${f(rs.prevDaily)} → ${f(part.daily)} on ${when}`;
}

// ----- Shared "is this PO line actually open?" gate -------------------------
//
// The PO Lines GI was changed to also feed back received / closed lines so
// the planner can show receipts. As a side effect, "Completed" / "Closed"
// Acumatica POs can land in DB.pos carrying straggler lines that look open
// at the line level (qty > 0, qtyReceived < qty, ln.status === "open")
// because Acumatica never reconciled them — and our po-level rollup picks
// "Open" priority over "Completed", so po.acumStatus is "Open" too.
//
// `isLineOpen(po, ln)` is the single chokepoint for deciding whether a line
// should count toward open-PO supply math, transition-risk PO coverage, the
// supplier follow-up list, the dashboard's $ open PO KPI, the suppliers-page
// totals, and the part-drawer open-PO list. Be liberal — when ANY of these
// signals say it's done, treat as NOT open. Better to miss a follow-up than
// to chase a vendor about a PO they already shipped.
//
// A line is NOT open if:
//   - po.status is received / closed / cancelled / completed (case-insens.)
//   - po.acumStatus is Completed / Closed / Canceled / Cancelled / Rejected
//   - ln.status is received / closed / cancelled / completed
//   - ln.acumStatus is Completed / Closed / Canceled / Cancelled / Rejected
//   - ln.openQty is defined and <= 0
//   - qty is 0 (degenerate line)
//   - qtyReceived (or ln.recv) >= qty (fully received)
const _CLOSED_LINE_STATUSES = new Set([
  "received", "closed", "cancelled", "canceled", "completed",
]);
const _CLOSED_ACUM_STATUSES = new Set([
  "completed", "closed", "canceled", "cancelled", "rejected",
]);

// PO-level "is this PO still live?" gate. Exclude-list approach so any
// tenant's custom in-progress statuses (draft / submitted / in_transit /
// partial / etc.) all default to active — only the explicitly-terminal
// po.status and po.acumStatus values are filtered out. Used by:
//   - Purchase Orders nav badge count
//   - Dashboard "Open POs" KPI
//   - PO list "Active" / "Overdue" / "Closed" filter tabs
//   - isLineOpen (as the PO-level pre-check before the line-level rules)
// One definition, reused everywhere; no parallel filter chains.
function isActivePO(po) {
  if (!po) return false;
  const poStatus = String(po.status || "").toLowerCase().trim();
  if (_CLOSED_LINE_STATUSES.has(poStatus)) return false;
  const poAcum = String(po.acumStatus || "").toLowerCase().trim();
  if (poAcum && _CLOSED_ACUM_STATUSES.has(poAcum)) return false;
  return true;
}

// Set of blanket PO numbers that have at least one release pulled
// against them (a normal PO line carries blanketPoNum === thisBlanket.num).
// Once a blanket has been released, delivery-tracking moves to the
// release PO — the blanket becomes an authorization-history record.
// Memoized on DB.pos identity; identity changes on full-DB replacement
// via cloud sync. In-place mutations that add a new release would stale
// the cache for one render pass — acceptable trade-off for the per-render
// perf win (avoids re-scanning DB.pos in every isPOEffectivelyClosed call
// on a tab render). Rebuilds on next identity change.
let _blanketReleaseParentsCache = null;
let _blanketReleaseParentsCacheSource = null;
function _blanketReleaseParents() {
  const src = (typeof DB !== "undefined" && Array.isArray(DB.pos)) ? DB.pos : [];
  if (_blanketReleaseParentsCache && _blanketReleaseParentsCacheSource === src) {
    return _blanketReleaseParentsCache;
  }
  const set = new Set();
  for (const p of src) {
    for (const l of (p.lines || [])) {
      const bpn = String(l.blanketPoNum || "").trim();
      if (bpn) set.add(bpn);
    }
  }
  _blanketReleaseParentsCache = set;
  _blanketReleaseParentsCacheSource = src;
  return set;
}

// Reality-consistent "is this PO effectively closed?" — combines the
// header check (isActivePO), the line-level truth scan, and blanket-
// release detection. A PO is closed iff EITHER:
//   (a) the header is explicitly closed (isActivePO false), OR
//   (b) every line is "done" per its own openness rule:
//       - Normal line → isLineOpen(po, ln) === false (openQty-authoritative post-ad85c2f).
//       - Blanket line → blanketOpenQty <= 0 (no authorization remaining) OR the
//         blanket has been RELEASED (a normal PO line references it via
//         blanketPoNum — the release PO now carries delivery-tracking; the
//         blanket becomes a history record). Both signals mean the blanket
//         is "done for buyer-visible purposes" and the PO should classify
//         CLOSED for tabs/badge/KPI.
//
// The blanket carve-out matters because a blanket line's `openQty` is
// always 0 (or absent) — blankets don't schedule receipts. Blankets get
// their own gates: blanketOpenQty for authorization remaining, plus the
// release-parent index for "someone pulled a release against this."
//
// IMPORTANT — RELEASE force-admit path is UNAFFECTED. This function is
// consumed by poState → tab classification / dashboard KPI / row badge.
// The RELEASE queue-admission logic in partsWithStatus reads
// findOpenBlanketForPart which has its own blanketOpenQty > 0 gate and
// does NOT consult isPOEffectivelyClosed. Blanket supply math
// (openPOQty, blanketIncomingQty, isLineIncomingSupply) also independent.
//
// NEVER call from inside isLineOpen / isActivePO / _buildOpenPOLineIndex
// or supply-math primitives — those must stay header-only.
function isPOEffectivelyClosed(po) {
  if (!po) return true;
  if (!isActivePO(po)) return true;                           // (a) header-closed
  if (!Array.isArray(po.lines) || po.lines.length === 0) return true;
  // Precompute release status ONCE per PO (avoid re-checking per blanket line).
  const hasBlanket = po.lines.some(isBlanketLine);
  const isReleased = hasBlanket
    && _blanketReleaseParents().has(String(po.num || "").trim());
  return !po.lines.some(l => {
    if (isBlanketLine(l)) {
      // Released blanket line: closed regardless of blanketOpenQty (the
      // release PO tracks delivery from here; this blanket is done).
      if (isReleased) return false;
      // Unreleased blanket line: still doing if authorization remains.
      return Math.max(0, Number(l.blanketOpenQty || 0)) > 0;
    }
    // Normal line (including release-PO normal lines that carry
    // blanketPoNum): standard isLineOpen check. A release PO's normal
    // lines have blanketPoNum set but ln.type is "Normal" — they route
    // through isLineOpen just like any other normal line.
    return isLineOpen(po, l);
  });
}

// Single source of truth for PO overall state. Returns:
//   { closed, active, overdue, open, onhold, pending }
// Every consumer that classifies PO state — filter tabs (posMatchesTab),
// PO-list row badge (poTimeBadge), drawer per-line label
// (posLineStatusCellHTML routes through isLineOpen separately),
// dashboard "Open POs" KPI + "N overdue" tile, PO nav badge,
// "Receive all open" button visibility — MUST derive from this. No
// ad-hoc parallel logic. This eliminates the whack-a-mole where
// POC0004348 showed "received" in the drawer but landed in the Overdue
// tab and inflated the dashboard tile.
//
// Precedence + orthogonality:
//   - `closed` wins over everything (no active flags fire when closed).
//   - Within active: `onhold`, `pending`, `open` are Acumatica-lifecycle
//     sub-states derived from po.acumStatus (fallback to po.status when
//     acumStatus absent). MUTUALLY EXCLUSIVE among themselves.
//   - `overdue` is an INDEPENDENT flag — a PO can be simultaneously
//     `open: true, overdue: true` (which is why the Overdue tab can
//     pull rows also visible in the Open tab). Blanket-inclusive POs
//     (any Blanket-type line) never fire overdue — authorizations, not
//     scheduled deliveries — matching poTimeBadge's pre-existing
//     blanket suppression. Release POs (Normal lines linked to a
//     parent blanket via blanketPoNum) DO fire overdue if past date —
//     they're real deliveries.
function poState(po) {
  const closed = isPOEffectivelyClosed(po);
  if (closed) {
    return { closed: true, active: false, overdue: false, open: false, onhold: false, pending: false };
  }
  const a = String((po && po.acumStatus) || "").trim();
  const isPending = a === "Pending Approval" || a === "Pending Printing" || a === "Pending Email" || a === "Awaiting Link";
  const isOnHold = a === "On Hold";
  // Fallback: no acumStatus but po.status looks active (older data or
  // Acumatica sync that didn't set acumStatus). Mirrors posMatchesTab's
  // pre-consolidation `fbActive` gate.
  const fbActive = !a && po && (po.status === "submitted" || po.status === "in_transit");
  // Blanket-inclusive PO (ANY Blanket-type line on the PO) — matches
  // poBlanketMeta's kind:"blanket" logic. Overdue is suppressed for
  // these — a blanket is an authorization, not a scheduled delivery,
  // so it can't legitimately be "overdue" against any expectedDate.
  const anyBlanket = Array.isArray(po.lines) && po.lines.some(isBlanketLine);
  // Overdue is decided at the LINE level, not the PO header. The header
  // `po.expectedDate` is set at PO creation and NOT updated when lines
  // are rescheduled — POC0004006 (header 2026-04-27, all lines 2026-08-20)
  // was inflating overdue counts by ~36 POs against Acumatica's own
  // line-level truth (planner said 58 overdue vs Acumatica's 22). Line
  // `ln.expectedDate` reflects the current promised delivery per line;
  // header is used only as a per-line fallback when a specific line has
  // no line-level date. `isLineOpen` gate ensures received/closed lines
  // don't push a PO into overdue against a past date on an already-done
  // line. YYYY-MM-DD strings parsed as LOCAL date (not UTC via
  // `new Date(string)` which shifts one day earlier for US timezones) —
  // same convention as computeFollowUps at js/22-page-followups.js:43-45.
  let overdue = false;
  if (!anyBlanket && Array.isArray(po.lines)) {
    const todayMs = TODAY.getTime();
    for (const l of po.lines) {
      if (!isLineOpen(po, l)) continue;
      const raw = l.expectedDate || po.expectedDate;
      if (!raw) continue;
      let d;
      if (typeof raw === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw)) {
        const [y, m, day] = raw.split("-").map(Number);
        d = new Date(y, m - 1, day);
      } else {
        d = new Date(raw);
      }
      if (isNaN(d.getTime())) continue;
      d.setHours(0, 0, 0, 0);
      if (d.getTime() < todayMs) { overdue = true; break; }
    }
  }
  return {
    closed: false,
    active: true,
    overdue,
    open: (a === "Open" || fbActive) && !isOnHold && !isPending,
    onhold: isOnHold,
    pending: isPending,
  };
}

// Blanket PO lines are release-against authorizations, not scheduled
// receipts. Acumatica's PO Line Type column carries "Normal" vs "Blanket";
// the sync writes it verbatim (title-cased) into ln.type. Only an EXPLICIT
// "blanket" (case-insensitive) counts — null / undefined / "" / "Normal"
// are all treated as scheduled supply. Missing type (64 of ~1874 lines in
// current data) is deliberately permissive per the field discovery — it
// most likely reflects legacy rows synced before the type-capture landed.
function isBlanketLine(ln) {
  return !!(ln && String(ln.type || "").trim().toLowerCase() === "blanket");
}

function isLineOpen(po, ln) {
  if (!isActivePO(po)) return false;
  if (!ln) return false;
  // Blanket = release-against authorization, not a scheduled receipt.
  // Gate here so every downstream supply-math consumer inherits the
  // exclusion for free: openPOQty, projectOnHand, and
  // _buildOpenPOLineIndex all route through isLineOpen. suggestedQty's
  // onPO param sources from openPOQty, so it's covered too.
  // PO drawer and PO list read DB.pos directly (not via isLineOpen),
  // so blanket lines still render in the UI — this is a SUPPLY-MATH
  // gate only.
  if (isBlanketLine(ln)) return false;
  const lnStatus = String(ln.status || "").toLowerCase().trim();
  if (_CLOSED_LINE_STATUSES.has(lnStatus)) return false;
  const lnAcum = String(ln.acumStatus || "").toLowerCase().trim();
  if (lnAcum && _CLOSED_ACUM_STATUSES.has(lnAcum)) return false;
  // openQty is authoritative when present. The sync writes it verbatim
  // from Acumatica's "Open Qty" column and Acumatica keeps it fresh even
  // when qtyReceived lags (audited 2026-07-31: 868 lines currently show
  // open under the old (qty - qtyReceived) rule but Acumatica reports
  // openQty=0 — 710 Closed + 93 Completed + 65 other = legitimately done
  // per the source of truth. Data quality: 0 of 7821 lines missing
  // openQty at time of the audit, so the fallback below is defensive
  // only). openQty > 0 ⇒ open, openQty <= 0 ⇒ closed, regardless of
  // (qty - qtyReceived). Blanket lines are gated out above at the
  // isBlanketLine() check; this branch is normal-lines-only.
  if (ln.openQty !== undefined && ln.openQty !== null) {
    return Number(ln.openQty) > 0;
  }
  // Legacy fallback for rows synced before openQty existed (or manually
  // created lines that never received an openQty). Preserves the pre-fix
  // qty-minus-qtyReceived shape so those rows keep working unchanged.
  const qty = Number(ln.qty || 0);
  if (qty <= 0) return false;
  const recv = Number(ln.qtyReceived != null ? ln.qtyReceived : (ln.recv != null ? ln.recv : 0));
  if (recv >= qty) return false;
  return true;
}

// Sensourcing-blanket supply gate. Same body as isLineOpen except that
// blanket lines PASS when (a) the PO's supplier is on a cycle (Sensourcing
// today via getSupplierCycle) AND (b) the line has a valid expectedDate
// AND (c) the line's blanketOpenQty is > 0. Missing expectedDate is NOT
// backfilled — we never invent an arrival day for a blanket receipt.
//
// This is a SUPPLY gate: it answers "does this line count as incoming
// stock on a specific day?" NOT "is this a normal PO in flight?" The
// latter is isLineOpen's job and remains blanket-blind — RELEASE reads
// openPOQty (isLineOpen) and must keep firing when only a blanket exists.
//
// Consumers: projectOnHand (drawer-chart path, opts.includeBlanketSupply)
// and the blanketIncomingQty() sibling helper that feeds suggestedQty /
// cycleAwareSuggestedQty's `have`. Nothing else routes through this.
function isLineIncomingSupply(po, ln) {
  if (!isActivePO(po)) return false;
  if (!ln) return false;
  const lnStatus = String(ln.status || "").toLowerCase().trim();
  if (_CLOSED_LINE_STATUSES.has(lnStatus)) return false;
  const lnAcum = String(ln.acumStatus || "").toLowerCase().trim();
  if (lnAcum && _CLOSED_ACUM_STATUSES.has(lnAcum)) return false;
  if (isBlanketLine(ln)) {
    // Sensourcing-only promotion. Non-cycled suppliers' blankets stay
    // out of every supply consumer (byte-identical to today).
    const cycle = (typeof getSupplierCycle === "function") ? getSupplierCycle(po.supplier) : null;
    if (!cycle) return false;
    if (!ln.expectedDate) return false;   // no invented arrival date
    if (Math.max(0, Number(ln.blanketOpenQty || 0)) <= 0) return false;
    return true;
  }
  // Normal line — same checks isLineOpen applies past its blanket gate.
  if (ln.openQty !== undefined && ln.openQty !== null && Number(ln.openQty) <= 0) return false;
  const qty = Number(ln.qty || 0);
  if (qty <= 0) return false;
  const recv = Number(ln.qtyReceived != null ? ln.qtyReceived : (ln.recv != null ? ln.recv : 0));
  if (recv >= qty) return false;
  return true;
}

// Per-line "remaining" resolver for supply consumers. Blanket lines
// read blanketOpenQty (post-releases remaining); normal lines read the
// classic qty-minus-qtyReceived delta. Called by _buildSupplyLineIndex
// and projectOnHand's supply-gate full-scan branch.
function _lineIncomingRemaining(ln) {
  if (isBlanketLine(ln)) {
    return Math.max(0, Number(ln.blanketOpenQty || 0));
  }
  return Math.max(0, (ln.qty || 0) - (ln.qtyReceived || 0));
}

// Companion to _buildOpenPOLineIndex for supply-inclusive consumers.
// Same { ln, remaining, po } shape so callers can pass slices to
// projectOnHand's precomputed-lines branch without shape adaptation.
// Sensourcing blanket lines land in this index; every other blanket
// line stays out, matching isLineIncomingSupply's gate.
function _buildSupplyLineIndex() {
  const map = new Map();
  for (const po of (DB.pos || [])) {
    for (const ln of (po.lines || [])) {
      if (!isLineIncomingSupply(po, ln)) continue;
      const remaining = _lineIncomingRemaining(ln);
      if (!remaining) continue;
      let arr = map.get(ln.pn);
      if (!arr) { arr = []; map.set(ln.pn, arr); }
      arr.push({ ln, remaining, po });
    }
  }
  return map;
}

// Sum of Sensourcing-blanket remaining supply for one pn. Feeds
// suggestedQty / cycleAwareSuggestedQty's `have` — nets the blanket
// against target-window demand so a blanket-covered Sensourcing part
// stops asking for a full-size order. NOT time-phased: the netting
// happens regardless of arrival date. Callers still need to name the
// stockout-before-arrival gap when reporting the sized qty.
function blanketIncomingQty(pn) {
  const target = String(pn || "").trim();
  if (!target) return 0;
  let total = 0;
  for (const po of (DB.pos || [])) {
    if (!isActivePO(po)) continue;
    for (const ln of (po.lines || [])) {
      if (String(ln.pn || "").trim() !== target) continue;
      if (!isBlanketLine(ln)) continue;
      if (!isLineIncomingSupply(po, ln)) continue;
      total += Math.max(0, Number(ln.blanketOpenQty || 0));
    }
  }
  return total;
}

// Build a per-PN index of open PO lines. Each entry: { ln, remaining, po }.
// Built once at the top of partsWithStatus so projectOnHand/openPOQty don't
// rescan DB.pos for every part. External callers don't need this — the public
// fns below accept an optional precomputed lines array and fall back to a
// full scan when called without it. The `po` reference is carried so
// projectOnHand can attribute overdue receipts to a PO number.
function _buildOpenPOLineIndex() {
  const map = new Map();
  for (const po of (DB.pos || [])) {
    for (const ln of (po.lines || [])) {
      if (!isLineOpen(po, ln)) continue;
      const remaining = Math.max(0, (ln.qty || 0) - (ln.qtyReceived || 0));
      if (!remaining) continue;
      let arr = map.get(ln.pn);
      if (!arr) { arr = []; map.set(ln.pn, arr); }
      arr.push({ ln, remaining, po });
    }
  }
  return map;
}

// Total open PO qty for a part across all open POs.
// `lines` is the optional precomputed index entry for this PN.
function openPOQty(pn, lines) {
  if (lines) {
    let total = 0;
    for (const e of lines) total += e.remaining;
    return total;
  }
  let total = 0;
  for (const po of (DB.pos || [])) {
    for (const ln of (po.lines || [])) {
      if (ln.pn !== pn) continue;
      if (!isLineOpen(po, ln)) continue;
      total += Math.max(0, (ln.qty || 0) - (ln.qtyReceived || 0));
    }
  }
  return total;
}

/* ------------------------------------------------------------------
   PAST-DUE RECEIPT REPROJECTION — v-overdue-reproject.

   A PO whose expected date has passed has NOT arrived. Crediting it on
   its expected date (or clamping it to today, which the old code did)
   puts units on the shelf that aren't there and inflates every cover
   number derived from the projection.

   Model: a late PO is usually a shipment that's tracking behind, not a
   cancelled one — so reproject it a short CONFIRMATION GRACE window
   ahead of today rather than dropping it. Bounded by the part's own
   lead time (a 2-day-lead part can't reasonably be 3 days out), floored
   at 1 day so a past-due line is never treated as on-hand today.

     offset = max(1, min(leadTimeDays(part), OVERDUE_GRACE_DAYS))

   The grace does NOT scale with how late the PO is: a 90-day-late PO
   isn't 90 more days away, it's un-confirmed. That's what the past-due
   flag is for — the projection stays usable, the UI says out loud that
   it rests on an assumption, and Follow-Ups owns the chase.

   Callers wanting the harsher "what if it never lands" world still pass
   opts.ignoreOverdue. opts.overdueAsToday restores the pre-fix clamp and
   exists ONLY for the before/after impact audit.
   ------------------------------------------------------------------ */
const OVERDUE_GRACE_DAYS = 3;
function overdueReprojectOffset(part) {
  const lt = (typeof leadTimeDays === "function") ? (Number(leadTimeDays(part)) || 0) : 0;
  const capped = lt > 0 ? Math.min(lt, OVERDUE_GRACE_DAYS) : OVERDUE_GRACE_DAYS;
  return Math.max(1, Math.round(capped));
}

// Impact audit for the reprojection. Re-derives daysUntilStockout's
// lastPositive scan against both conventions and reports the parts whose
// cover moved — those were being under-reported as safe. Scoped to parts
// that actually carry a past-due open line, so it stays cheap.
// Console-callable; also fired once per session from computeCoverageGaps.
let _overdueImpactReported = false;
function _coverFromProjection(series) {
  let lastPositive = -1;
  for (let i = 0; i < series.length; i++) if (series[i].oh > 0) lastPositive = i;
  if (lastPositive === -1) return 0;
  if (lastPositive === series.length - 1) return Infinity;
  return lastPositive + 1;
}
function overdueReprojectionImpact(shiftThresholdDays) {
  const TH = Number.isFinite(shiftThresholdDays) ? shiftThresholdDays : 7;
  const pnsWithOverdue = new Set();
  for (const po of (DB.pos || [])) {
    for (const ln of (po.lines || [])) {
      if (!ln || !ln.pn) continue;
      if (typeof isLineOpen === "function" && !isLineOpen(po, ln)) continue;
      const remaining = Math.max(0, (ln.qty || 0) - (ln.qtyReceived || 0));
      if (!remaining) continue;
      const exp = ln.expectedDate ? parseDateLocal(ln.expectedDate) : null;
      if (!exp || isNaN(exp)) continue;
      exp.setHours(0, 0, 0, 0);
      if (exp.getTime() < TODAY.getTime()) pnsWithOverdue.add(ln.pn);
    }
  }
  const rows = [];
  const dipRows = [];
  for (const p of (DB.parts || [])) {
    if (!p || !p.pn || !pnsWithOverdue.has(p.pn)) continue;
    if ((Number(p.daily) || 0) <= 0) continue;
    const sBefore = projectOnHand(p, 365, undefined, { overdueAsToday: true });
    const sAfter = projectOnHand(p, 365);
    const before = _coverFromProjection(sBefore);
    const after = _coverFromProjection(sAfter);
    const b = before === Infinity ? 365 : before;
    const a = after === Infinity ? 365 : after;
    const shift = b - a;   // positive = we were over-reporting cover
    const shelfOnly = Math.floor((Number(p.onHand) || 0) / (Number(p.daily) || 1));
    if (Math.abs(shift) > TH) {
      rows.push({
        pn: p.pn, desc: p.desc || "",
        onHand: Number(p.onHand) || 0, daily: Number(p.daily) || 0,
        shelfOnlyDays: shelfOnly,
        coverBefore: before === Infinity ? "365+" : before,
        coverAfter: after === Infinity ? "365+" : after,
        shiftDays: shift,
      });
    }
    // The real exposure signal: a near-term dip that the day-0 credit was
    // hiding. daysUntilStockout's lastPositive semantics cannot see these,
    // so they never show up in the cover-shift count above.
    const dBefore = sBefore.firstNegativeDay;
    const dAfter = sAfter.firstNegativeDay;
    if (dAfter >= 0 && (dBefore < 0 || dAfter < dBefore)) {
      dipRows.push({
        pn: p.pn, desc: p.desc || "",
        onHand: Number(p.onHand) || 0, daily: Number(p.daily) || 0,
        shelfOnlyDays: shelfOnly,
        dipDayBefore: dBefore < 0 ? "none" : dBefore,
        dipDayAfter: dAfter,
        coverShown: after === Infinity ? "365+" : after,
        overdueUnits: sAfter.overdueUnits || 0,
      });
    }
  }
  rows.sort((x, y) => y.shiftDays - x.shiftDays);
  dipRows.sort((x, y) => x.dipDayAfter - y.dipDayAfter);
  return { rows, dipRows, scanned: pnsWithOverdue.size, threshold: TH };
}
function _printOverdueReprojectionImpact(threshold) {
  const r = overdueReprojectionImpact(threshold);
  console.info(`[overdue-reproject] scanned ${r.scanned} part(s) with a past-due open PO (grace=${OVERDUE_GRACE_DAYS}d, lead-capped)`);
  console.info(`[overdue-reproject] ${r.rows.length} shift daysCover by >${r.threshold}d`);
  if (r.rows.length) console.table(r.rows);
  console.info(`[overdue-reproject] ${r.dipRows.length} gain a NEW or EARLIER below-zero day that the old day-0 credit was hiding — these were the ones under-reported as safe. daysUntilStockout reports lastPositive+1 so it does NOT see them; the chart and series.firstNegativeDay do.`);
  if (r.dipRows.length) console.table(r.dipRows);
  return { coverShifted: r.rows.length, newDips: r.dipRows.length };
}

// Project on-hand over the next N days, treating PO lines as receipts on their expected dates.
// `lines` is the optional precomputed index entry for this part.
// Past-due lines (genuine expected date < today) are REPROJECTED to
// overdueReprojectOffset(part) days out — never credited as already
// arrived — and surfaced via series.overdueUnits / series.overdueLines /
// series.overdueReprojectDays so the UI can state the assumption.
//
// `opts.ignoreOverdue` (default false): when true, past-due lines are NOT
// credited into receipts[] — the projection shows the "what if the late PO
// never lands" world. overdueUnits / overdueLines are still reported so
// callers can identify which lines drove the divergence.
// `opts.overdueAsToday` (default false): restores the pre-fix day-0 clamp.
// Audit-only; no render path sets it.
function projectOnHand(part, days = 365, lines, opts = {}) {
  const series = [];
  let oh = part.onHand || 0;
  const receipts = new Array(days + 1).fill(0);
  let overdueAtZero = 0;
  const overdueLines = [];
  // v-overdue-reproject: a past-due PO has NOT arrived. Crediting it on
  // day 0 (the old behavior) put units on the shelf that aren't there and
  // inflated every downstream cover number — the drawer could show 13d of
  // cover on a part whose real shelf runway was 8d. Reproject instead.
  const reprojOffset = overdueReprojectOffset(part);
  const accumReceipt = (ln, remaining, po) => {
    let offset;
    let isOverdue = false;
    const expDate = ln.expectedDate ? parseDateLocal(ln.expectedDate) : null;
    if (!expDate || isNaN(expDate)) {
      // Missing/invalid date → assume arrival at the part's lead time from
      // today. NOT treated as overdue — we have no signal that it's late.
      offset = leadTimeDays(part);
    } else {
      expDate.setHours(0,0,0,0);
      offset = Math.round((expDate - TODAY) / DAY_MS);
      if (offset < 0) {
        isOverdue = true;
        // Reproject to a confirmation grace window from TODAY rather than
        // crediting it as already-landed. opts.overdueAsToday restores the
        // pre-fix clamp and exists ONLY so the impact audit can measure
        // before/after; no render path sets it.
        offset = opts.overdueAsToday ? 0 : reprojOffset;
      }
    }
    // Credit the receipt UNLESS the caller asked to ignore overdue lines
    // AND this line is overdue. The overdue tracking below is unchanged so
    // callers can still see which lines were skipped.
    const skipCredit = opts.ignoreOverdue && isOverdue;
    if (offset <= days && !skipCredit) receipts[offset] += remaining;
    if (isOverdue) {
      overdueAtZero += remaining;
      overdueLines.push({
        pn: ln.pn,
        qty: remaining,
        expected: ln.expectedDate,
        po: po ? (po.num || null) : null,
        daysPastDue: Math.max(0, Math.round((TODAY - expDate) / DAY_MS)),
        reprojectedOffset: offset,
      });
    }
  };
  if (lines) {
    for (const e of lines) accumReceipt(e.ln, e.remaining, e.po);
  } else {
    // opts.includeBlanketSupply routes the full-scan through
    // isLineIncomingSupply, which admits Sensourcing blanket lines with
    // a valid expectedDate and reads their remaining via
    // _lineIncomingRemaining (blanketOpenQty). Default is
    // isLineOpen — byte-identical to the pre-split scan so Coverage
    // Gaps, dashboard KPIs, and every other caller that does NOT set
    // the opt behave as they did today.
    //
    // HARD CUT-IN predecessor skip: when the drawer is showing a chain
    // predecessor member (part.pn ∈ hardCutin.predecessorPns), that
    // part's own POs are already credited into the boosted predStock via
    // hardCutin.predecessorEffectiveStock. Admitting them here would
    // double-count during phase 1 (inflating the plotted line by 2× the
    // receipt) and would also add stranded stock into `oh` post-cutin
    // that the chain never consumes. Skip the receipts scan entirely for
    // predecessor parts. Non-hardCutin callers and the successor path
    // are unaffected.
    const _hcOptsCheck = opts && opts.hardCutin ? opts.hardCutin : null;
    const _isPredecessorInHardCutin = _hcOptsCheck
      && Array.isArray(_hcOptsCheck.predecessorPns)
      && _hcOptsCheck.predecessorPns.indexOf(part.pn) >= 0;
    if (!_isPredecessorInHardCutin) {
      const useSupplyGate = !!opts.includeBlanketSupply;
      for (const po of (DB.pos || [])) {
        for (const ln of (po.lines || [])) {
          if (ln.pn !== part.pn) continue;
          if (useSupplyGate) {
            if (!isLineIncomingSupply(po, ln)) continue;
          } else {
            if (!isLineOpen(po, ln)) continue;
          }
          const remaining = useSupplyGate
            ? _lineIncomingRemaining(ln)
            : Math.max(0, (ln.qty || 0) - (ln.qtyReceived || 0));
          if (!remaining) continue;
          accumReceipt(ln, remaining, po);
        }
      }
    }
  }
  // dailyUse is a PER-WORKDAY rate, so only deplete on workdays — the line
  // flatlines across weekends and the runout lands on the correct calendar
  // date. Receipts still land on their actual calendar offset (PO arrivals are
  // wall-clock). workdaysPerWeek read via the shared helper.
  //
  // CASE-A PRE-LAUNCH: if the part has a transitionStartDate in the FUTURE,
  // the projection HOLDS FLAT at onHand until that date — nothing consumes
  // the part before it phases in. On/after transitionStartDate, normal
  // workday depletion resumes. Guard: only fires when transitionStartDate
  // is set, parses, AND is strictly in the future; otherwise startMs stays
  // 0 and every existing (non-pre-launch) call path is byte-identical.
  // NOTE ON THE ONHAND INVARIANT: this function mutates a LOCAL `oh`
  // variable initialized from part.onHand at the top; it NEVER writes back
  // to part.onHand. dailyUse is projection-only. Grep confirms zero
  // `part.onHand = ...` in this file.
  let startMs = 0;
  if (part && part.transitionStartDate && typeof parseDateLocal === "function") {
    const s = parseDateLocal(part.transitionStartDate);
    if (s && s.getTime() > TODAY.getTime()) startMs = s.getTime();
  }
  // HARD CUT-IN chart mode (opts.hardCutin) — when the caller (drawer chart
  // for a chain successor) passes hardCutin state, we plot predecessor stock
  // depleting during phase 1, then strand any leftover at the cut-in day
  // (visible cliff), then phase 2 depletion of ownStock + own PO receipts.
  // Absent opts.hardCutin → this branch is inert and behavior is byte-
  // identical for every other caller.
  const hardCutin = opts && opts.hardCutin ? opts.hardCutin : null;
  const cutinMs = hardCutin && hardCutin.hardCutinDate
    ? hardCutin.hardCutinDate.getTime() : null;
  const precutinRate = hardCutin ? (Number(hardCutin.chainRate) || 0) : 0;
  // predStock starts at the RAW predecessorStock (onHand-sum). Pre-cutin
  // predecessor POs are NOT front-loaded here — they land on their
  // expectedDate via hardCutin.predReceiptsByDay inside the day-walk
  // below, matching the phase-2 receipts-first convention. Front-loading
  // (a prior form of this fix) started the plotted curve at raw+POs on
  // day 0, misrepresenting timing and hiding real gaps on faster-
  // depleting predecessors whose PO wouldn't arrive in time.
  // Non-hardCutin path unchanged (hardCutin=null → predStock=0).
  let predStock = hardCutin ? Math.max(0, Number(hardCutin.predecessorStock) || 0) : 0;
  const predReceiptsByDay = (hardCutin && hardCutin.predReceiptsByDay) || null;

  // HARD CUT-IN BANK SWEEP — own-part receipts that arrive BEFORE
  // the cut-in day would inflate `oh` during phase 1, and phase 1
  // now plots the predecessor pool ONLY (see display block below).
  // Move all pre-cutin own receipts into a bank and credit the full
  // bank on cutinOffset so phase 2 opens with ownStock + bank in one
  // clean step-up. No plotted cliffs mid-phase-1 from own PO
  // arrivals. Non-hardCutin path (cutinOffset === null) skips the
  // sweep entirely — byte-identical to today.
  //
  // Banked receipts whose cut-in falls beyond the projection horizon
  // (cutinOffset > days) are DROPPED — they'd never be plotted (the
  // whole window is phase 1 → pool-only display), and adding them
  // into receipts[>days] would corrupt the `oh += receipts[i]` loop
  // by writing past the array bound.
  const cutinOffset = (hardCutin && cutinMs)
    ? Math.max(0, Math.round((cutinMs - TODAY.getTime()) / DAY_MS))
    : null;
  // v-overdue-reproject fix: the sweep moves pre-cut-in own receipts onto
  // the cut-in day so the PLOTTED LINE doesn't step during phase 1 (phase 1
  // shows the predecessor pool, which those units can't supply). That is
  // correct for the line — but it also used to move the receipt MARKER,
  // so a PO reprojected to +3d rendered its dot 60 days out on the cut-in,
  // reading as "the late PO lands in November". The dot is cosmetic
  // (js/10 uses series[].recv only for the marker + "+N" label; it never
  // feeds the curve), so markers now keep their TRUE arrival day while the
  // line keeps its cut-in step. A chain part and a non-chain part with the
  // same past-due PO now render that PO in the same place.
  const recvMarkers = receipts.slice();
  if (cutinOffset != null) {
    let bank = 0;
    const sweepEnd = Math.min(cutinOffset, days);
    for (let i = 0; i < sweepEnd; i++) {
      bank += receipts[i];
      receipts[i] = 0;
    }
    if (cutinOffset <= days) {
      receipts[cutinOffset] += bank;
      // Don't double-draw: the bank's marker already sits on each true
      // arrival day, so only genuinely-arriving-on-cut-in units get a dot.
      recvMarkers[cutinOffset] = receipts[cutinOffset] - bank;
    }
    // else: cutinOffset > days → bank dropped (out-of-horizon).
    series.bankedToCutin = bank;
  }

  const wpw = effectiveWorkdaysPerWeek();
  for (let i = 0; i <= days; i++) {
    const d = addDays(TODAY, i);
    const dMs = d.getTime();
    const beforeCutin = hardCutin && cutinMs && dMs < cutinMs;
    // Predecessor PO receipt on this day (pre-cutin only — the Map keys
    // are pre-filtered by _chainHardCutinSupply with offset < cutinOffset,
    // so post-cutin days never hit). Applied BEFORE depletion so the
    // plotted line jumps +qty on the arrival day and depletion resumes
    // from the boosted level — same order the phase-1 walk in
    // _chainHardCutinSupply uses to compute predStockWalking.
    //
    // predRecvToday is surfaced in the series `recv` field below so the
    // chart's PO markers render on pred-arrival days during phase 1
    // (receipts[i] is 0 for own-part rows post bank-sweep, so without
    // this the phase-1 dots would disappear).
    let predRecvToday = 0;
    if (predReceiptsByDay && predReceiptsByDay.has(i)) {
      predRecvToday = predReceiptsByDay.get(i);
      predStock += predRecvToday;
    }
    // Skip depletion until we reach transitionStartDate. Receipts still
    // land on their real calendar offset — a PO scheduled to arrive
    // before phase-in bumps the flat pre-launch line up on its arrival
    // day, which is the correct behavior (stock accumulates before
    // consumption starts).
    const consuming = !startMs || d.getTime() >= startMs;
    if (i > 0 && isWorkday(d, wpw)) {
      if (beforeCutin && predStock > 0) {
        // Phase 1: burn predecessor at chainRate (per workday).
        predStock = Math.max(0, predStock - precutinRate);
      } else if (consuming) {
        // Phase 2 or non-hardCutin path: existing per-workday depletion.
        // dailyOnDate returns part.daily when no rateStep is active,
        // so this is byte-identical to `oh -= (part.daily || 0)` for
        // every part that lacks a future-dated rateStep.
        oh -= dailyOnDate(part, d);
      }
    }
    oh += receipts[i];
    // Display during phase 1 (hardCutin active): predecessor POOL
    // ONLY — no own stock added, no receipts credited into the
    // plotted line. Pre-cutin own receipts were swept into a bank
    // and re-credited on cutinOffset (see bank sweep above); on
    // cut-in day the chart steps up by ownStock + bank in one
    // visible cliff. When predStock exhausts pre-cutin, phase 1
    // pins at 0 (chain out of coverage; successor not yet live)
    // and stays flat until the cutin cliff. The runout day
    // computed independently by _chainHardCutinSupply
    // (workdaysToCalendarDays(predecessorStock/chainRate)) lands on
    // the same day the chart line first touches zero here, so
    // header text and chart agree. Non-hardCutin path unchanged
    // because beforeCutin is false — displayOh = oh throughout.
    const displayOh = beforeCutin ? Math.max(0, predStock) : oh;
    series.push({
      d, oh: displayOh,
      recv: recvMarkers[i] + predRecvToday,
      // Units that physically arrive on THIS day but aren't consumable
      // until cut-in (swept into the bank). Lets the drawer distinguish
      // "arrived, waiting for cut-in" from "arrived and available".
      bankedRecv: (cutinOffset != null && i < cutinOffset) ? recvMarkers[i] : 0,
    });
  }
  // Attach the overdue summary as plain properties on the array. Existing
  // callers (.map / .length / indexing / .findIndex) are unaffected.
  series.overdueUnits = overdueAtZero;
  series.overdueLines = overdueLines;
  // How many days out a past-due receipt was reprojected to, so the drawer
  // can state the assumption instead of hiding it.
  series.overdueReprojectDays = opts.overdueAsToday ? 0 : reprojOffset;
  // FIRST DIP — index of the first day the line goes below zero, or -1.
  //
  // daysUntilStockout reports lastPositive + 1: the LAST day on-hand is
  // positive, which by design ignores a transient dip that recovers when
  // a PO lands. That is the right answer for "when does this part finally
  // run dry", and the wrong answer for "will the line stop next week" —
  // and it is why the drawer could say 13d cover while the runway text
  // said "no coverage Sep 28 - Oct 2" from the same series.
  //
  // Reprojecting past-due receipts makes these near-term dips REAL rather
  // than papered over by a phantom day-0 credit, so surface the dip day
  // as its own number. Additive: no existing consumer changes behavior.
  let firstNeg = -1;
  for (let i = 0; i < series.length; i++) {
    if (series[i].oh < 0) { firstNeg = i; break; }
  }
  series.firstNegativeDay = firstNeg;
  return series;
}

// Days until stockout (CALENDAR days, without any new orders). Optional
// precomputed lines. dailyUse is per-workday, so cover is computed in workdays
// and converted to a calendar count through the shared helper — this is what
// makes changing workdaysPerWeek shift every runout date.
function daysUntilStockout(part, lines) {
  const daily = Number(part.daily) || 0;
  if (daily <= 0) return Infinity;
  const incoming = openPOQty(part.pn, lines);
  // No incoming receipts → exact O(1) workday→calendar conversion of the cover.
  // (onHand / dailyUse) = WORKDAYS of cover. Cap at the 365-day projection
  // horizon so slow movers read as Infinity (status "ok"), matching the
  // receipt-aware branch below.
  //
  // CASE-A PRE-LAUNCH: if transitionStartDate is in the future, the cover
  // runs from THERE, not today. The runway is flat at onHand until launch,
  // then depletes normally. Result = daysUntilStart + (workday cover
  // converted starting AT the launch date). Guard: only fires when
  // transitionStartDate parses AND is strictly in the future. Non-pre-
  // launch parts (start unset / past / bad) fall through to the original
  // (cover from TODAY) branch — byte-identical to pre-fix.
  // Closed-form fast path holds only when there are no incoming POs
  // AND the part has no future-dated rateStep. A stepped rate would
  // change the depletion coefficient mid-window, which the closed
  // form's single-rate onHand/daily conversion cannot express — so
  // we route to the projectOnHand walk (byte-identical result to
  // today for parts without rateStep).
  if (incoming <= 0 && !hasActiveRateStep(part)) {
    const coverWorkdays = (Number(part.onHand) || 0) / daily;
    let startD = TODAY;
    let daysUntilStart = 0;
    if (part && part.transitionStartDate && typeof parseDateLocal === "function") {
      const s = parseDateLocal(part.transitionStartDate);
      if (s && s.getTime() > TODAY.getTime()) {
        startD = s;
        daysUntilStart = Math.round((s.getTime() - TODAY.getTime()) / DAY_MS);
      }
    }
    const cal = daysUntilStart + workdaysToCalendarDays(coverWorkdays, startD);
    return cal > 365 ? Infinity : cal;
  }
  // Incoming POs exist OR the part has an active rateStep → use the
  // receipt-timing-aware projection (which now also depletes on
  // workdays via the same isWorkday helper, and consults dailyOnDate
  // so stepped rates flip on their effective date). Find the LAST
  // day on-hand is still positive — accounts for transient dips that
  // recover when a PO lands.
  const series = projectOnHand(part, 365, lines);
  let lastPositive = -1;
  for (let i = 0; i < series.length; i++) {
    if (series[i].oh > 0) lastPositive = i;
  }
  if (lastPositive === -1) return 0;                       // never positive
  if (lastPositive === series.length - 1) return Infinity; // stays positive through end of window
  return lastPositive + 1;
}

// Compute status for a part. Optional precomputed lines.
function partStatus(part, lines) {
  const lt = leadTimeDays(part);
  const safety = DB.settings.safetyDays || 0;
  const warnDays = DB.settings.alertWarning ?? 14;
  const stockoutDay = daysUntilStockout(part, lines);
  const reorderBy = lt + safety; // we should have stock for at least lead time + safety days
  let status = "ok";
  let urgency = 9999;

  if (stockoutDay === Infinity) {
    status = "ok";
    urgency = 9999;
  } else if (stockoutDay <= reorderBy) {
    // Cover doesn't reach lead time + safety buffer — order today to keep the cushion.
    status = "critical";
    urgency = stockoutDay; // smaller = more urgent
  } else if (stockoutDay <= reorderBy + warnDays) {
    // Margin past lead time is at or under the configured warning threshold — order soon
    status = "warning";
    urgency = stockoutDay;
  } else {
    status = "ok";
    urgency = stockoutDay;
  }
  return { status, urgency, stockoutDay, leadDays: lt, reorderBy, daysOfCover: stockoutDay };
}

// Sensourcing-scoped first-zero variant of daysUntilStockout. Scans the
// projection day-by-day and returns the FIRST index where on-hand crosses
// to <= 0, or Infinity if it never does. This is deliberately NOT the
// lastPositive+1 shape of daysUntilStockout: blanket receipts create
// gap-then-refill projections (part runs dry, blanket lands, oh recovers),
// exactly the pattern lastPositive+1 mishandles by reporting the ULTIMATE
// stockout day and hiding the real gap.
//
// Called by partStatusBlanketAware (Sensourcing branch of partsWithStatus)
// with a supply-inclusive lines slice. daysUntilStockout stays untouched
// so every other consumer of it (non-Sensourcing parts, Coverage Gaps,
// dashboard KPIs, drawer, etc.) is byte-identical.
function daysUntilFirstZero(part, supplyLines) {
  const daily = Number(part.daily) || 0;
  if (daily <= 0) return Infinity;
  // No supply → workday cover from onHand only (byte-identical shape to
  // daysUntilStockout's no-incoming branch so a Sensourcing part with no
  // open PO AND no blanket resolves the same way).
  // Same rateStep gate as daysUntilStockout: a stepped rate needs
  // the day-walk. Byte-identical to today when no rateStep is set.
  if ((!supplyLines || supplyLines.length === 0) && !hasActiveRateStep(part)) {
    const coverWorkdays = (Number(part.onHand) || 0) / daily;
    let startD = TODAY;
    let daysUntilStart = 0;
    if (part && part.transitionStartDate && typeof parseDateLocal === "function") {
      const s = parseDateLocal(part.transitionStartDate);
      if (s && s.getTime() > TODAY.getTime()) {
        startD = s;
        daysUntilStart = Math.round((s.getTime() - TODAY.getTime()) / DAY_MS);
      }
    }
    const cal = daysUntilStart + workdaysToCalendarDays(coverWorkdays, startD);
    return cal > 365 ? Infinity : cal;
  }
  const series = projectOnHand(part, 365, supplyLines);
  for (let i = 0; i < series.length; i++) {
    if (series[i].oh <= 0) return i;
  }
  return Infinity;
}

// Sensourcing-scoped status wrapper. Same shape as partStatus (same
// return fields) but reads daysUntilFirstZero instead of
// daysUntilStockout so blanket receipts count as supply and gap-then-
// refill patterns still surface the gap. partStatus stays untouched
// for every non-Sensourcing caller.
function partStatusBlanketAware(part, supplyLines) {
  const lt = leadTimeDays(part);
  const safety = DB.settings.safetyDays || 0;
  const warnDays = DB.settings.alertWarning ?? 14;
  const stockoutDay = daysUntilFirstZero(part, supplyLines);
  const reorderBy = lt + safety;
  let status = "ok";
  let urgency = 9999;
  if (stockoutDay === Infinity) {
    status = "ok";
    urgency = 9999;
  } else if (stockoutDay <= reorderBy) {
    status = "critical";
    urgency = stockoutDay;
  } else if (stockoutDay <= reorderBy + warnDays) {
    status = "warning";
    urgency = stockoutDay;
  } else {
    status = "ok";
    urgency = stockoutDay;
  }
  return { status, urgency, stockoutDay, leadDays: lt, reorderBy, daysOfCover: stockoutDay };
}

// (_computeTriggerFromRunoutAndTransition -- the 15-day min(runout,
// transition) helper -- was deleted with the force-admit predicate. The
// blanket release trigger is blanketReleaseDecision, cover-based, one
// window: BLANKET_RELEASE_WINDOW_DAYS.)

// Shared window→demand conversion. Given a CALENDAR-day window and a
// PER-WORKDAY consumption rate, returns the units demanded across the
// window. Calendar days are walked into workdays via calendarDaysToWorkdays
// so the mixed-units bug (calendar × per-workday) doesn't happen at any
// call site. suggestedQty and cycleAwareSuggestedQty both call this.
// startDate defaults to TODAY, matching the runway/days-cover convention.
function _windowDemandUnits(calendarWindowDays, dailyRatePerWorkday, startDate = TODAY, part = null) {
  const rate = Number(dailyRatePerWorkday) || 0;
  if (rate <= 0) return 0;
  // Two-segment path ONLY when the caller passed the part AND the
  // part has an active future-dated rateStep. Byte-identical single-
  // segment output otherwise — including when the caller passes a
  // boost.dailyRate override (rate != part.daily), because the
  // Math.max(part.daily, boost.dailyRate) composition happens at
  // the caller and stays intact for the post-eff segment.
  if (part && typeof hasActiveRateStep === "function" && hasActiveRateStep(part)) {
    const eff = parseDateLocal(part.rateStep.effectiveDate);
    const daysToEff = Math.round((eff.getTime() - startDate.getTime()) / DAY_MS);
    // daysToEff <= 0 → eff already reached; guarded upstream by
    // hasActiveRateStep, but treat as single-segment for safety.
    if (daysToEff > 0) {
      if (daysToEff >= calendarWindowDays) {
        // Window ends before rate change → entire window at prevDaily.
        const workdays = calendarDaysToWorkdays(calendarWindowDays, startDate);
        return workdays * (Number(part.rateStep.prevDaily) || 0);
      }
      // Split: [startDate+1, eff-1] at prevDaily, [eff, startDate+W] at rate.
      // calendarDaysToWorkdays counts workdays in (startDate, startDate+N],
      // so `daysToEff - 1` covers everything before eff itself.
      const totalWorkdays = calendarDaysToWorkdays(calendarWindowDays, startDate);
      const seg1Workdays = calendarDaysToWorkdays(daysToEff - 1, startDate);
      const seg2Workdays = Math.max(0, totalWorkdays - seg1Workdays);
      const prevRate = Number(part.rateStep.prevDaily) || 0;
      return seg1Workdays * prevRate + seg2Workdays * rate;
    }
  }
  const workdays = calendarDaysToWorkdays(calendarWindowDays, startDate);
  return workdays * rate;
}

// Supplier order rules (lib/order-rules.js): round a non-zero suggested
// qty up to the supplier's minimum and full skids. Suppliers and parts
// with no rule come back unchanged.
function _supplierRuleQty(part, qty) {
  if (!part || !(qty > 0) || typeof OrderRules === "undefined") return qty;
  return OrderRules.roundPart(supplierKey(part.supplier), part.pn, qty);
}

// Suggested order qty: cover lead time + safety + a target horizon (e.g., 30 days more).
// `onPO` is the optional precomputed open-PO qty — saves an openPOQty scan.
//
// PHASE-OUT short-circuit: parts marked part.phasingOut return 0 — they're
// being retired and we burn down existing stock. Everything else about the
// part (on-hand, days-of-cover, status color) stays real so the drawer can
// still show it depleting.
//
// PHASE 2 — CHAIN DEMAND ROUTING: when this part is the final hop of an
// actively-transitioning supersession chain, _supersessionDemandBoost gives
// us the anchor's daily rate and the chain's combined on-hand. We size the
// order against that combined supply so we don't reorder while a phased-out
// predecessor still has stock to burn down. See _supersessionDemandBoost.
//
// UNITS: (lt + safety + horizon) is CALENDAR days; part.daily / chainRate is
// PER-WORKDAY. `target = window × rate` is only correct after the calendar
// window is converted into workdays. _windowDemandUnits does that via
// calendarDaysToWorkdays (same anchor-and-partial-week walker style as
// workdaysToCalendarDays). The prior formula multiplied calendar × per-
// workday directly, inflating every suggested qty by ~7/wpw (~40% at
// wpw=5) — see _printQtyImpact for the per-part before/after delta.
function suggestedQty(part, onPO) {
  if (part && part.phasingOut) return 0;

  const boost = _supersessionDemandBoost(part);

  const lt = leadTimeDays(part);
  const safety = DB.settings.safetyDays || 0;
  const horizon = 30; // beyond reorder, target 30 days of stock after arrival

  // Daily rate. Edge case: if the final part already has its own non-zero
  // usage (real shipments on the new PN already), use the GREATER of
  // (its own daily, the anchor's copied daily) so we never under-order
  // during the cutover window.
  const dailyRate = boost
    ? Math.max(Number(part.daily) || 0, boost.dailyRate)
    : (part.daily || 0);
  // Pass `part` so _windowDemandUnits can split the window at the
  // rateStep.effectiveDate when active. No-op when rateStep is
  // missing / malformed / past-dated.
  const target = _windowDemandUnits(lt + safety + horizon, dailyRate, TODAY, part);

  // Effective supply. When boosted, every predecessor's on-hand counts as
  // stock we'll consume first — only the final part has open POs that we
  // count (predecessor POs are excluded per spec; in practice they're
  // cancelled when a part phases out).
  const onPOQty = (typeof onPO === "number") ? onPO : openPOQty(part.pn);
  // Sensourcing-blanket incoming supply nets into `have` so a
  // blanket-covered part doesn't get sized for a full order. NOT
  // time-phased — the blanket qty offsets target-window demand
  // regardless of arrival date. The stockout-before-arrival gap must
  // be surfaced separately by any caller reporting the sized qty.
  const blanketIncoming = (typeof blanketIncomingQty === "function") ? blanketIncomingQty(part.pn) : 0;
  const have = boost
    ? boost.combinedOnHand + onPOQty + blanketIncoming
    : (part.onHand || 0) + onPOQty + blanketIncoming;

  let qty = Math.max(0, Math.ceil(target - have));
  if (part.moq && qty > 0) qty = Math.max(qty, part.moq);
  if (part.packSize && qty > 0) {
    qty = Math.ceil(qty / part.packSize) * part.packSize;
  }
  qty = _supplierRuleQty(part, qty);
  return qty;
}

/* ============================================================
   PART SUPERSESSION — old part → new part chains (multi-hop).
   Phase 1: data model + chain helpers + phase-out zeroing. Phase 2
   will route phased-part demand to the successor; not done here.
   ============================================================ */

// Forward walk from `pn` following part.supersededBy. Returns the ordered
// chain starting at `pn` (inclusive). Example: 19722.supersededBy = "CP00668",
// CP00668.supersededBy = "CP00945" → supersessionChain("19722") returns
// ["19722", "CP00668", "CP00945"]. Cycles are detected via a visited set —
// we stop, console.warn, and return the chain so far.
function supersessionChain(pn) {
  const start = pn ? String(pn).trim() : "";
  if (!start) return [];
  const chain = [start];
  const visited = new Set([start]);
  let cur = start;
  while (true) {
    const p = _allParts().find(x => x.pn === cur);
    const next = (p && p.supersededBy) ? String(p.supersededBy).trim() : "";
    if (!next) break;
    if (visited.has(next)) {
      console.warn(`[supersession] cycle detected at ${next} in chain starting ${start}`);
      break;
    }
    chain.push(next);
    visited.add(next);
    cur = next;
  }
  return chain;
}

// Terminal/live part for a supersession chain (the last hop). For
// 19722→CP00668→CP00945 this returns "CP00945" regardless of which PN you
// hand it. If `pn` itself has no successor, returns `pn`.
function currentPartOf(pn) {
  const chain = supersessionChain(pn);
  return chain.length ? chain[chain.length - 1] : (pn || "");
}

// Full lineage including predecessors — walks BACKWARD from `pn` (any part
// whose supersededBy points at me, transitively) then FORWARD via
// supersessionChain. Used by the drawer so viewing the latest part still
// shows the whole history. Same cycle guard via visited sets.
function supersessionLineage(pn) {
  const start = pn ? String(pn).trim() : "";
  if (!start) return [];
  const back = [];
  const seen = new Set([start]);
  let cur = start;
  while (true) {
    const pred = _allParts().find(x => x.supersededBy && String(x.supersededBy).trim() === cur);
    if (!pred) break;
    if (seen.has(pred.pn)) {
      console.warn(`[supersession] backward cycle hitting ${pred.pn} from ${start}`);
      break;
    }
    back.unshift(pred.pn);
    seen.add(pred.pn);
    cur = pred.pn;
  }
  const forward = supersessionChain(start); // [start, ...successors]
  return [...back, ...forward];
}

// Phase 2: sequential view of an actively-transitioning supersession chain
// for ANY member (anchor, intermediate, or final). Models the chain as parts
// consumed strictly in order at the anchor's daily rate: each part only
// begins depleting once the part before it hits zero. Returns null when the
// part isn't in such a chain, otherwise:
//   {
//     lineage,                       // ordered PN list from anchor → final
//     chainRate,                     // anchor's daily (copied, never stored)
//     anchorPn, anchor,
//     position,                      // index in lineage (0 = anchor)
//     isAnchor, isFinal,
//     predecessors, successors,      // ordered part objects either side of me
//     predecessorStockClamped,       // sum of max(0, p.onHand) for predecessors
//     ownClamped,                    // max(0, this part's onHand)
//     cumulativeStockThroughThis,    // predecessorStockClamped + ownClamped
//     totalChainStockClamped,        // sum of clamped on-hand across the whole chain
//   }
//
// Routing kicks in only when:
//   1. lineage.length >= 2 (part is in a chain), AND
//   2. At least one chain member has phasingOut === true (the chain is
//      "actively transitioning" — otherwise we leave every member alone).
//
// "Clamped" means a stocked-out predecessor (negative on-hand from a count
// error) contributes 0 to chain supply, not negative — the predecessor is
// gone, not somehow worsening the successor's runway.
// HARD CUT-IN — single source of truth for the "predecessor stock is stranded
// at transitionStartDate" rule. Both getChainInfo (chain rollup) and
// chainSequentialView (drawer chart) route through this so status / runout /
// order-by / suggested-qty / chart all agree.
//
// Returns null when the final chain member has no valid transitionStartDate.
// The null return signals "use legacy fully-combined math, byte-identical to
// today." A cut-in date that has ALREADY PASSED still applies (predecessor
// stock stranded from that date on).
//
// Otherwise returns:
//   {
//     hardCutinDate,              // Date, parsed from finalMember.transitionStartDate
//     predecessorStock,           // sum of clamped predecessor on-hand (units)
//     ownStock,                   // finalMember's clamped on-hand (units)
//     chainRate,                  // anchor.daily (per WORKDAY)
//     phase1WorkdayCount,         // workdays from tomorrow through cutin-1
//                                 // (or 0 when cutin has passed)
//     phase1DemandUnits,          // phase1WorkdayCount * chainRate
//     predecessorCoversPhase1,    // predecessorStock ≥ phase1DemandUnits
//     strandedPredecessorQty,     // units left over at cutin (≥ 0). Only >0
//                                 // when phase 1 was covered.
//     runoutDate,                 // real chain runout under the cut-in rule.
//                                 // If predecessor exhausts before cutin →
//                                 // runout = today + workdaysToCalendarDays(
//                                 //   predecessorStock/chainRate, TODAY).
//                                 // If phase 1 covered and ownStock+POs empty
//                                 //   after cutin → runoutDate = cutin.
//                                 // Otherwise → walk phase 2 ledger.
//     runoutDays,                 // integer calendar days from TODAY; Infinity
//                                 // when beyond the 365-day horizon.
//   }
// Never mutates part or member records; never writes to onHand.
function _chainHardCutinSupply(members, chainOnPOLines) {
  if (!Array.isArray(members) || members.length < 2) return null;
  const finalMember = members[members.length - 1];
  if (!finalMember || !finalMember.transitionStartDate) return null;
  const parsed = (typeof parseDateLocal === "function")
    ? parseDateLocal(finalMember.transitionStartDate)
    : null;
  if (!parsed || isNaN(parsed.getTime())) return null;
  // Gate is on presence of a valid transitionStartDate, past OR future — a
  // cut-in that already happened still strands predecessor stock.
  const hardCutinDate = new Date(parsed.getTime());
  hardCutinDate.setHours(0, 0, 0, 0);

  const anchor = members[0] || null;
  const chainRate = anchor ? (Number(anchor.daily) || 0) : 0;
  const predecessors = members.slice(0, -1);
  const predecessorStock = predecessors.reduce(
    (s, m) => s + Math.max(0, Number(m && m.onHand) || 0), 0
  );
  const ownStock = Math.max(0, Number(finalMember.onHand) || 0);

  const today = new Date(TODAY.getTime());
  today.setHours(0, 0, 0, 0);
  const wpw = (typeof effectiveWorkdaysPerWeek === "function")
    ? effectiveWorkdaysPerWeek() : 5;

  const cutinOffset = Math.max(0, Math.round((hardCutinDate.getTime() - today.getTime()) / DAY_MS));

  // Pre-cutin BLANKET-only receipts on the final member. Feeds getChainInfo's
  // byCutin C1 rule (Sensourcing branch): a Sensourcing part with a blanket
  // landing before cut-in has bridge stock at cut-in day → byCutin does not
  // fire. Blanket-blind non-Sensourcing chainPOLines carry isBlanket=false
  // for every entry (blanket lines never get through their branch of the
  // gather in getChainInfo), so this sum is 0 → ownStockAtCutinBlanketOnly
  // = ownStock, byte-identical to production behavior on that path.
  let ownStockAtCutinBlanketOnly = ownStock;
  for (const l of (chainOnPOLines || [])) {
    if (!l || l.pn !== finalMember.pn) continue;
    if (!l.isBlanket) continue;
    if (!l.expectedDate) continue;
    const qty = Number(l.remaining) || 0;
    if (qty <= 0) continue;
    let offset = Math.round((l.expectedDate.getTime() - today.getTime()) / DAY_MS);
    // Same reprojection for a past-due blanket line (v-overdue-reproject).
    if (offset < 0) offset = overdueReprojectOffset(finalMember);
    if (offset < 0 || offset >= cutinOffset) continue;
    ownStockAtCutinBlanketOnly += qty;
  }

  // Pre-cutin predecessor PO receipts. Bucketed by day offset from today.
  // Drops overdue (offset < 0) and post-cutin (offset >= cutinOffset) —
  // predecessor POs landing after cut-in are stranded (chain no longer
  // consumes the predecessor part), matching the ownStockAtCutinBlanketOnly
  // convention above.
  const predecessorPns = predecessors.map(m => m && m.pn).filter(Boolean);
  const predPnSet = new Set(predecessorPns);
  const predByPn = new Map(predecessors.map(m => [m && m.pn, m]));
  const predReceiptsByDay = new Map();
  let predPOsPreCutin = 0;
  for (const l of (chainOnPOLines || [])) {
    if (!l || !predPnSet.has(l.pn)) continue;
    if (!l.expectedDate) continue;
    const qty = Number(l.remaining) || 0;
    if (qty <= 0) continue;
    let offset = Math.round((l.expectedDate.getTime() - today.getTime()) / DAY_MS);
    // v-overdue-reproject fix: a PAST-DUE predecessor PO used to be
    // dropped outright by the `offset < 0` test below, erasing real
    // phase-1 supply. It is late, not cancelled — reproject it into the
    // same confirmation window projectOnHand uses. Still dropped when
    // the reprojected day lands on/after cut-in (it would strand).
    if (offset < 0) offset = overdueReprojectOffset(predByPn.get(l.pn) || anchor);
    if (offset < 0 || offset >= cutinOffset) continue;
    predReceiptsByDay.set(offset, (predReceiptsByDay.get(offset) || 0) + qty);
    predPOsPreCutin += qty;
  }
  const predecessorEffectiveStock = predecessorStock + predPOsPreCutin;

  // Phase 1 day-by-day walk. Predecessor stock starts at onHand-sum and gets
  // credited with predecessor POs on their arrival day (receipts first, then
  // depletion — matches the phase-2 walk's ordering). If predStock crosses
  // zero mid-walk, the chain runs out that day (late PO couldn't bridge the
  // gap). If the walk completes with predStock ≥ 0, phase 1 is covered and
  // whatever remains is strandedPredecessorQty.
  //
  // Pre-fix: this was a closed-form pool test (predecessorStock >=
  // phase1DemandUnits) with runout computed as predecessorStock/chainRate.
  // Correct when there are no predecessor POs (production had none until
  // this fix), but timing-blind once we credit them: a late-arriving PO
  // whose pool total covers demand could still leave a real stockout gap.
  // The day-walk is the honest model.
  let phase1WorkdayCount = 0;
  let predStockWalking = predecessorStock;
  let phase1RunoutDay = -1;
  for (let i = 0; i < cutinOffset; i++) {
    const d = (typeof addDays === "function")
      ? addDays(today, i) : new Date(today.getTime() + i * DAY_MS);
    if (predReceiptsByDay.has(i)) predStockWalking += predReceiptsByDay.get(i);
    if (i > 0 && typeof isWorkday === "function" && isWorkday(d, wpw)) {
      predStockWalking -= chainRate;
      phase1WorkdayCount++;
    }
    if (chainRate > 0 && predStockWalking < 0 && phase1RunoutDay < 0) {
      phase1RunoutDay = i;
      break;
    }
  }
  const phase1DemandUnits = phase1WorkdayCount * chainRate;
  const predecessorCoversPhase1 = phase1RunoutDay < 0;

  if (chainRate > 0 && !predecessorCoversPhase1) {
    const runoutDays = phase1RunoutDay > 365 ? Infinity : phase1RunoutDay;
    const runoutDate = runoutDays === Infinity
      ? null
      : ((typeof addDays === "function") ? addDays(today, runoutDays) : new Date(today.getTime() + runoutDays * DAY_MS));
    return {
      hardCutinDate, predecessorStock, ownStock, chainRate,
      phase1WorkdayCount, phase1DemandUnits, predecessorCoversPhase1,
      strandedPredecessorQty: 0,
      predPOsPreCutin, predecessorEffectiveStock, predecessorPns, predReceiptsByDay,
      runoutDate, runoutDays,
      ownStockAtCutinBlanketOnly,
    };
  }

  // Phase 1 covered → strand leftover from the walk's final predStock,
  // transition to phase 2 with ownStock. HARD CONSTRAINT: predecessor state
  // does NOT cross into phase 2 — the phase-2 walk below starts fresh from
  // ownStock + successor POs only. A predecessor PO can extend predecessor
  // runway to (or past) cut-in but can never mask an empty successor.
  const strandedPredecessorQty = Math.max(0, predStockWalking);
  // Phase 2 ledger: walk day-by-day from cutinDate forward. Add PO receipts
  // for the final member (blanket-blind, matches isLineOpen filter enforced
  // by the caller when it built chainOnPOLines). POs arriving BEFORE cutin
  // still accumulate on ownStock at time 0 — they wait for phase 2
  // consumption to start.
  let selfStock = ownStock;
  const receiptsByDay = new Map();
  for (const l of (chainOnPOLines || [])) {
    if (!l || l.pn !== finalMember.pn) continue;
    const qty = Number(l.remaining) || 0;
    if (qty <= 0) continue;
    // Bucket by day offset from today. Overdue lines REPROJECT to the
    // confirmation grace window — same helper projectOnHand uses, so the
    // drawer chart and this walk can never tell different stories about
    // the same late PO (v-overdue-reproject).
    let offset = 0;
    if (l.expectedDate) {
      offset = Math.round((l.expectedDate.getTime() - today.getTime()) / DAY_MS);
      if (offset < 0) offset = overdueReprojectOffset(finalMember);
    }
    if (offset > 365) continue;
    receiptsByDay.set(offset, (receiptsByDay.get(offset) || 0) + qty);
  }
  // Accumulate any POs that arrive before cutin onto selfStock now (they
  // sit unused until cutin, then consumption starts). cutinOffset was
  // computed earlier for the ownStockAtCutinBlanketOnly accumulator.
  for (const [offset, qty] of receiptsByDay.entries()) {
    if (offset < cutinOffset) selfStock += qty;
  }

  // Walk from cutinDate forward. Consume on workdays; add PO receipts on
  // their exact day. Runout = first day selfStock < 0 after consumption.
  let runoutDays = Infinity;
  for (let i = cutinOffset; i <= 365; i++) {
    // PO receipts arrive first (matches projectOnHand's oh += receipts[i]).
    if (i >= cutinOffset && receiptsByDay.has(i) && i !== cutinOffset) {
      // (Pre-cutin POs already accumulated above; only add on their true day
      // for offsets ≥ cutinOffset. Cutin day's own PO already handled by the
      // pre-loop accumulator if it arrived at exactly cutinOffset — no, wait,
      // pre-loop accumulator uses `offset < cutinOffset`, so cutinOffset's
      // arrival IS added here, right on cutin.)
      selfStock += receiptsByDay.get(i);
    } else if (i === cutinOffset && receiptsByDay.has(i)) {
      selfStock += receiptsByDay.get(i);
    }
    if (i > 0) {
      const d = (typeof addDays === "function") ? addDays(today, i) : new Date(today.getTime() + i * DAY_MS);
      if (typeof isWorkday === "function" && isWorkday(d, wpw)) {
        // Anchor-only rate per design decision D3. If the anchor
        // carries a future-dated rateStep, look up the per-day rate;
        // otherwise burn the precomputed chainRate scalar (byte-
        // identical to today for every chain without an anchor
        // rateStep).
        selfStock -= (typeof hasActiveRateStep === "function" && hasActiveRateStep(anchor))
          ? dailyOnDate(anchor, d)
          : chainRate;
      }
    }
    if (selfStock < 0) {
      runoutDays = i;
      break;
    }
  }
  const runoutDate = runoutDays === Infinity
    ? null
    : ((typeof addDays === "function") ? addDays(today, runoutDays) : new Date(today.getTime() + runoutDays * DAY_MS));

  return {
    hardCutinDate, predecessorStock, ownStock, chainRate,
    phase1WorkdayCount, phase1DemandUnits, predecessorCoversPhase1,
    strandedPredecessorQty,
    predPOsPreCutin, predecessorEffectiveStock, predecessorPns, predReceiptsByDay,
    runoutDate, runoutDays,
    ownStockAtCutinBlanketOnly,
  };
}

// Gather PO lines for a chain — the single source of truth for what
// `_chainHardCutinSupply` sees. Two callers (chainSequentialView and
// getChainInfo) previously inlined this logic; when getChainInfo grew a
// cycled-supplier gate and later credited predecessor POs into phase 1,
// chainSequentialView's copy silently drifted (passed null and lost the
// credit → the drawer chart still dipped at day 66 while chainRunoutDays
// already read the corrected 73). This helper prevents that drift by
// giving both callers one gather.
//
// Per-PO admission: cycled suppliers (Sensourcing today) route through
// isLineIncomingSupply so blanket lines land as scheduled supply on the
// blanket's expectedDate. Non-cycled suppliers stay on isLineOpen. Return
// shape matches what _chainHardCutinSupply and getChainInfo already
// expect: [{ pn, poNum, poId, remaining, expectedDate, isOverdue, isBlanket }].
function _gatherChainPOLines(lineage) {
  if (!Array.isArray(lineage) || !lineage.length) return [];
  const chainPnSet = new Set(lineage);
  const out = [];
  for (const po of (DB.pos || [])) {
    const _poCycle = (typeof getSupplierCycle === "function") ? getSupplierCycle(po.supplier) : null;
    const _useSupplyGate = !!_poCycle;
    for (const ln of (po.lines || [])) {
      if (!ln || !chainPnSet.has(ln.pn)) continue;
      if (_useSupplyGate) {
        if (typeof isLineIncomingSupply !== "function" || !isLineIncomingSupply(po, ln)) continue;
      } else {
        if (typeof isLineOpen === "function" && !isLineOpen(po, ln)) continue;
      }
      const remaining = _useSupplyGate
        ? (typeof _lineIncomingRemaining === "function"
            ? _lineIncomingRemaining(ln)
            : Math.max(0, (ln.qty || 0) - (ln.qtyReceived || 0)))
        : Math.max(0, (ln.qty || 0) - (ln.qtyReceived || 0));
      if (remaining <= 0) continue;
      const expRaw = ln.expectedDate || po.expectedDate;
      let expectedDate = null;
      let isOverdue = false;
      if (expRaw) {
        const parsed = (typeof parseDateLocal === "function")
          ? parseDateLocal(expRaw)
          : new Date(expRaw);
        if (parsed && !isNaN(parsed.getTime())) {
          expectedDate = parsed;
          isOverdue = parsed.getTime() < TODAY.getTime();
        }
      }
      out.push({
        pn: ln.pn,
        poNum: po.num,
        poId: po.id,
        remaining,
        expectedDate,
        isOverdue,
        isBlanket: (typeof isBlanketLine === "function") ? isBlanketLine(ln) : false,
      });
    }
  }
  return out;
}

function chainSequentialView(part) {
  if (!part || !part.pn) return null;
  const lineage = supersessionLineage(part.pn);
  if (lineage.length < 2) return null;

  const partsByPn = new Map(_allParts().map(p => [p.pn, p]));
  const members = lineage.map(pn => partsByPn.get(pn)).filter(Boolean);
  if (members.length < 2) return null;

  const transitioning = members.some(m => m.phasingOut);
  if (!transitioning) return null;

  const anchorPn = lineage[0];
  const anchor = partsByPn.get(anchorPn) || null;
  const chainRate = anchor ? (Number(anchor.daily) || 0) : 0;

  const position = lineage.indexOf(part.pn);
  if (position < 0) return null;
  const isAnchor = position === 0;
  const isFinal = position === lineage.length - 1;

  const predecessors = members.slice(0, position);
  const successors = members.slice(position + 1);

  let predecessorStockClamped = 0;
  for (const p of predecessors) predecessorStockClamped += Math.max(0, Number(p.onHand) || 0);
  const ownClamped = Math.max(0, Number(part.onHand) || 0);
  const cumulativeStockThroughThis = predecessorStockClamped + ownClamped;

  let totalChainStockClamped = cumulativeStockThroughThis;
  for (const p of successors) totalChainStockClamped += Math.max(0, Number(p.onHand) || 0);

  // HARD CUT-IN pointer — same helper the getChainInfo rollup uses. Gathers
  // chainPOLines via _gatherChainPOLines so the drawer's hardCutin object
  // has the SAME predecessor-PO credit that getChainInfo sees. Passing null
  // here (pre-fix) silently no-oped the phase-1 predecessor-PO credit added
  // in 4eea9f6 — the drawer chart kept dipping at day 66 while
  // chainRunoutDays already read the corrected 73. Route both callers
  // through the helper so they can't drift again.
  const chainPOLines = _gatherChainPOLines(lineage);
  const hardCutin = _chainHardCutinSupply(members, chainPOLines);

  return {
    lineage,
    chainRate,
    anchorPn,
    anchor,
    position,
    isAnchor,
    isFinal,
    predecessors,
    successors,
    predecessorStockClamped,
    ownClamped,
    cumulativeStockThroughThis,
    totalChainStockClamped,
    hardCutin,
  };
}

// Phase 2 demand-routing input for the FINAL part of an actively-transitioning
// chain. Thin wrapper over chainSequentialView so the existing suggestedQty
// shape stays stable. `combinedOnHand` is now the CLAMPED total (predecessors
// at max(0, onHand) + own clamped). Returns null for any non-final position.
function _supersessionDemandBoost(part) {
  const view = chainSequentialView(part);
  if (!view || !view.isFinal) return null;
  // HARD CUT-IN: predecessor stock is stranded at transitionStartDate — the
  // successor's replenishment order can only rely on ownStock + POs after
  // that date. `have` in suggestedQty (= combinedOnHand + onPO) therefore
  // drops to ownStock alone when the fix is active, driving the suggested
  // qty up so the successor covers phase-2 demand from arrival forward.
  // When there is no transitionStartDate, view.hardCutin is null and
  // combinedOnHand stays at totalChainStockClamped — byte-identical to today.
  const combinedOnHand = view.hardCutin
    ? view.hardCutin.ownStock
    : view.totalChainStockClamped;
  return {
    dailyRate: view.chainRate,
    combinedOnHand,
    anchorPn: view.anchorPn,
    anchor: view.anchor,
    predecessors: view.predecessors,
    // Passed through for the drawer's "+X in chain" tile so it can still
    // display the raw predecessor pool even though the ordering math no
    // longer credits it. null when no hardCutin — tile fallback path.
    _hardCutin: view.hardCutin || null,
    _predecessorStockRaw: view.totalChainStockClamped - view.ownClamped,
  };
}

// Chain-safety check for the FINAL part of an actively-transitioning chain.
// Returns false (or null) when no risk flag is warranted, or an object
// { runoutDays } when the chain will run dry before a replacement order
// arrives.
//
// Decision:
//   1. Only the FINAL part is eligible (rest of chain is phasing out → not in
//      the queue anyway after this commit).
//   2. Chain runs dry from today at chainRate, starting from the clamped
//      cumulative supply through the final part. runoutDays = supply/rate.
//   3. If an open PO line for the final part is expected to arrive on/before
//      that runout date, the chain is COVERED → no risk.
//   4. If suggestedQty is already 0 (math says we have what we need), no risk.
//   5. Otherwise AT RISK — the order hasn't been placed (or won't arrive in
//      time) and the predecessor stock will exhaust first.
//
// Reads open POs the same way the rest of the app does (status filter, line
// status filter, line.expectedDate falling back to po.expectedDate).
function chainTransitionRisk(part) {
  const view = chainSequentialView(part);
  if (!view || !view.isFinal) return false;
  if (view.chainRate <= 0) return false;

  const runoutDays = view.cumulativeStockThroughThis / view.chainRate;
  const today = new Date(TODAY); today.setHours(0, 0, 0, 0);
  const runoutMs = today.getTime() + runoutDays * DAY_MS;

  // Look for any covering PO line on the final part. Goes through the
  // same isLineOpen gate as the rest of the supply math so a "Completed"
  // PO from the Acumatica feed can't masquerade as a covering order.
  for (const po of (DB.pos || [])) {
    for (const ln of (po.lines || [])) {
      if (ln.pn !== part.pn) continue;
      if (!isLineOpen(po, ln)) continue;
      const remaining = Math.max(0, (ln.qty || 0) - (ln.qtyReceived || 0));
      if (remaining <= 0) continue;
      const expRaw = ln.expectedDate || po.expectedDate;
      if (!expRaw) continue;
      const exp = parseDateLocal(expRaw);
      if (!exp) continue;
      exp.setHours(0, 0, 0, 0);
      if (exp.getTime() <= runoutMs) return false; // covered
    }
  }

  // No covering PO. Risk only if an order is also actually needed.
  const sq = (typeof part._suggestedQty === "number") ? part._suggestedQty : suggestedQty(part);
  if (sq <= 0) return false;

  return { runoutDays: Math.ceil(runoutDays) };
}

// Phase 2 display helper. Returns the daily rate every chain member should
// SHOW in UI surfaces (drawer stat cell, parts catalog row, order queue row)
// so users see the same consumption rate on every link of the chain. The
// rate is the anchor's daily, copied (not stored) — the anchor remains the
// single source of truth and 19830's saved daily is never overwritten on
// CP00751 or JP00021.
//
// Same gating as _supersessionDemandBoost so the two stay consistent:
//   - lineage.length >= 2 (part is in a chain), AND
//   - at least one member of the chain is phasingOut (actively transitioning).
// Otherwise we return the part's own stored daily — normal parts unchanged.
//
// IMPORTANT: this is purely for display. suggestedQty / partStatus continue
// to read raw part.daily and apply their own max(part.daily, anchor.daily)
// where relevant — we don't double-apply here.
function chainDisplayDailySource(part) {
  const own = { daily: Number(part?.daily) || 0, anchorPn: null, transitioning: false, isAnchor: false };
  if (!part || !part.pn) return own;
  const lineage = supersessionLineage(part.pn);
  if (lineage.length < 2) return own;

  const partsByPn = new Map(_allParts().map(p => [p.pn, p]));
  const transitioning = lineage.some(pn => {
    const p = partsByPn.get(pn);
    return !!(p && p.phasingOut);
  });
  const anchorPn = lineage[0];
  const isAnchor = (anchorPn === part.pn);
  if (!transitioning) return { ...own, anchorPn, isAnchor };

  const anchor = partsByPn.get(anchorPn);
  const daily = anchor ? (Number(anchor.daily) || 0) : (Number(part.daily) || 0);
  return { daily, anchorPn, transitioning: true, isAnchor };
}

function chainDisplayDaily(part) {
  return chainDisplayDailySource(part).daily;
}

/* ============================================================
   getChainInfo(pn) — SUPERSESSION-CHAIN MODEL (PHASE A)

   Single source of truth for chain-aware part numbers. Returns a
   combined view of a supersession chain's inventory, PO coverage,
   runout, status, and shortfall. Callers who need chain semantics
   read from here; callers who see `null` fall through to per-part
   logic (part is not in an actively-transitioning chain).

   PHASE A IS MODEL ONLY. No caller in the app reads this yet.
   Phase B will route Coverage Gaps, drawers, queues, dashboard
   through this function so the four views tell ONE story.

   DESIGN DECISIONS (locked with user):
     D3 CANONICAL RATE — chainRate = lineage[0].daily (the OLDEST
        predecessor, which is the part with real usage history and
        is currently phasing out). The successor's own stored daily
        is unreliable (little history) and is IGNORED for chain math.
     D4 ONE CHAIN RUNOUT — total chain supply / chainRate, from
        TODAY. Per-part per-pn runouts (as chainSequentialView
        currently produces them for the drawer's own view) are not
        used here.
     D2 CHAIN STATUS — applied to the combined chain runout against
        the SUCCESSOR's lead time (that's who we'll reorder from).
        A phasing-out predecessor that's covered by successor supply
        is NOT critical.

   TRAVERSAL: uses supersessionLineage (already in this file), which
   walks BACKWARD (predecessors via supersededBy pointing at me) and
   FORWARD (my own supersededBy chain). Any member of the chain
   returns the SAME chainInfo because the lineage is symmetric.

   ANCHOR IDENTIFICATION: lineage[0] is the oldest predecessor —
   matches chainSequentialView's existing convention. For a chain
   where the phasing-out part is NOT the anchor (e.g. mid-position),
   we still use the anchor's rate. If that's ever a problem in
   production data, revisit in Phase B.

   MULTI-HOP CHAINS: supported by construction — lineage.length can
   be > 2 and all members contribute to chainOnHand / chainOnPO.

   PRE-LAUNCH COMPOSITION: for a chain, we do NOT apply the
   pre-launch flat-hold. The chain is "actively transitioning"
   only when at least one member has phasingOut === true — meaning
   the predecessor IS currently consuming demand. Runout math uses
   TODAY as start regardless of the successor's transitionStartDate.
   The transitionStartDate is exposed on the returned `preLaunch`
   field for the drawer's banner text, but doesn't shift chain
   depletion timing. Standalone pre-launch parts (no phasing-out
   predecessor) get null from this function and fall through to
   preLaunchOrderBy(part).

   INVARIANTS:
     - Reads part.onHand and part.daily only. Never writes.
     - Reads DB.pos through isLineOpen; never mutates a PO line.
     - Overdue POs count as coverage (matches the shipped Coverage
       Gaps fix at commit abdabe9). The timing risk is a separate
       UI concern.

   RETURN SHAPE:
     null                        — pn not in a chain / chain not
                                    actively transitioning
     {
       chainParts: [pn, ...],    // ordered anchor → final
       anchorPn, anchor,         // lineage[0]
       finalPn, final,           // lineage[last]
       chainRate,                // anchor.daily
       chainOnHand,              // Σ max(0, member.onHand)
       chainOnPO,                // Σ open PO remaining across chain PNs
       chainPOLines: [           // per-line diagnostic
         { pn, poNum, poId, remaining, expectedDate, isOverdue }
       ],
       chainRunoutDate,          // combined supply / chainRate from today
       chainRunoutDays,          // calendar days from today (Infinity ok)
       chainStatus,              // "ok" | "warning" | "critical"
       chainStatusDetail: {
         leadDays,               // final member's lead time
         reorderBy,              // leadDays + safety
         warnDays,               // settings.alertWarning
         stockoutDay              // == chainRunoutDays
       },
       wantByDate,               // chainRunoutDate − 18 days (or TODAY)
       chainShort,               // clamped ≥ 0 units short by want-by
       preLaunch: null | {       // informational only for chains
         successorPn,
         transitionStartDate     // Date object
       }
     }
   ============================================================ */
// CHAIN REORDER-BY -- coverage-aware. Pure; every input is a number or
// boolean so the live shapes can be asserted directly.
//
// Two candidate anchors for the successor's last-order day:
//   byRunout = chainRunoutDays - lead - safety     (coverage-anchored;
//              chainRunoutDays is PO-inclusive and already lands at a
//              coverage gap's start when one exists)
//   byCutin  = cutinFromToday  - lead - safety     (launch-anchored; only
//              when C1 applies -- the successor has no bridge stock at
//              cut-in)
//
// The old rule took min(byRunout, byCutin) unconditionally. Live case:
// CP00936/937/938/939 -- launch-anchored order-by Jul 7 PASSED, but
// 1,200 on PO with the first 1,000 landing Oct 2, before the Nov 2
// cut-in, chain covered to Aug '27 -- all four CRITICAL suggesting
// qty 0 / $0. That is the pre-launch branch's own bug in chain form:
// "passed" must mean "passed AND no covering supply in flight".
//
// Rule: the cut-in anchor applies only when the chain does NOT run past
// cut-in (nothing in flight bridges it). A chain whose PO-inclusive
// runout extends beyond cut-in is covered through launch, so its next
// reorder-by is coverage-anchored (byRunout) and status follows from
// there. A chain whose runout lands at or before cut-in keeps the old
// min() -- including the successor with NOTHING ordered, whose runout
// lands exactly at cut-in, so it goes critical exactly as before.
// Chain runout inside today + lead + safety is critical regardless:
// byRunout <= 0 wins the min either way.
function chainReorderByFromBasis(b) {
  const lead = Number(b.leadDays) || 0, safety = Number(b.safety) || 0;
  const warnDays = Number(b.warnDays) || 14;
  const runout = Number(b.chainRunoutDays);
  const byRunoutDays = Number.isFinite(runout) ? runout - lead - safety : Infinity;
  const cutin = Number(b.cutinFromToday);
  const hasCutin = Number.isFinite(cutin) && !!b.c1Applicable;
  // Covered through cut-in: runout strictly beyond the cut-in day, or no
  // runout inside the horizon at all.
  const coveredThroughCutin = !hasCutin ? null : (!Number.isFinite(runout) || runout > cutin);
  const byCutinDays = (hasCutin && !coveredThroughCutin) ? cutin - lead - safety : Infinity;
  const chainReorderByDays = Math.min(byRunoutDays, byCutinDays);
  const anchor = chainReorderByDays === Infinity ? "none"
    : (byCutinDays < byRunoutDays ? "cut-in" : "coverage");
  let chainStatus = "ok";
  if (chainReorderByDays === Infinity) chainStatus = "ok";
  else if (chainReorderByDays <= 0) chainStatus = "critical";
  else if (chainReorderByDays <= warnDays) chainStatus = "warning";
  return { byRunoutDays, byCutinDays, coveredThroughCutin, chainReorderByDays, chainStatus, anchor };
}

// `parts` is OPTIONAL and defaults to DB.parts (via _allParts): every
// existing caller is byte-identical. The Backup Buy Queue passes its
// shadow set so chain lineage, rates and runout are resolved against
// modeled on-hand. Scoped: set for this call only, restored in finally.
function getChainInfo(pn, parts) {
  if (Array.isArray(parts) && _partsOverride !== parts) {
    const prev = _partsOverride;
    _partsOverride = parts;
    try { return getChainInfo(pn); } finally { _partsOverride = prev; }
  }
  if (!pn) return null;
  const target = String(pn).trim();
  if (!target) return null;
  const partsByPn = new Map(_allParts().map(p => [p.pn, p]));
  const part = partsByPn.get(target);
  if (!part) return null;

  // BIDIRECTIONAL TRAVERSAL — self-contained here rather than delegating to
  // supersessionLineage(). Chain detection must resolve the SAME complete
  // chain from ANY member (anchor, middle, final). Both walks are guarded
  // by a shared visited-set to prevent infinite loops on data cycles
  // (A→B→A) or self-loops (A.supersededBy === A).
  //
  // Assembly: [oldest predecessor, …, target, …, newest successor].
  // For 19961→JP00051, getChainInfo("19961") and getChainInfo("JP00051")
  // both produce ["19961","JP00051"], so anchor + chainRate + chainOnHand
  // + status are identical no matter which member you query.
  const visited = new Set([target]);

  // Backward: follow (x.supersededBy === current) chain to the oldest.
  // Compares as strings, tolerating numeric or padded stored values.
  const back = [];
  {
    let cur = target;
    while (true) {
      const pred = _allParts().find(x =>
        x && x.supersededBy && String(x.supersededBy).trim() === cur
      );
      if (!pred) break;
      if (visited.has(pred.pn)) {
        console.warn(`[chain] backward cycle at ${pred.pn} from ${target} — stopping walk`);
        break;
      }
      visited.add(pred.pn);
      back.unshift(pred.pn);
      cur = pred.pn;
    }
  }

  // Forward: follow current.supersededBy → next PN until it dead-ends.
  const fwd = [];
  {
    let cur = target;
    while (true) {
      const curPart = partsByPn.get(cur);
      const nextPn = (curPart && curPart.supersededBy)
        ? String(curPart.supersededBy).trim() : "";
      if (!nextPn) break;
      if (visited.has(nextPn)) {
        console.warn(`[chain] forward cycle at ${nextPn} from ${target} — stopping walk`);
        break;
      }
      if (!partsByPn.has(nextPn)) break;
      visited.add(nextPn);
      fwd.push(nextPn);
      cur = nextPn;
    }
  }

  const lineage = [...back, target, ...fwd];
  if (lineage.length < 2) return null;

  const members = lineage.map(mpn => partsByPn.get(mpn)).filter(Boolean);
  if (members.length < 2) return null;

  // Active-transition gate — matches chainSequentialView's rule (truthy,
  // not strict `=== true`). Handles phasingOut stored as boolean true,
  // string "true", number 1, or any other truthy shape from legacy data.
  // The strict === true was the deployed-Phase-B failure mode: a chain
  // whose phasingOut was truthy-but-not-literal-boolean silently failed
  // this gate → getChainInfo returned null → status/coverage overrides
  // no-oped → 19961 stayed falsely CRITICAL. chainSequentialView (the
  // older API) used a truthy check so the drawer CHART worked while the
  // status PILL didn't — masking the real cause.
  const transitioning = members.some(m => !!m.phasingOut);
  if (!transitioning) return null;

  const anchor = members[0];
  const anchorPn = anchor.pn;
  const chainRate = Number(anchor.daily) || 0;
  const finalMember = members[members.length - 1];
  const finalPn = finalMember.pn;

  // Chain on-hand: sum of clamped on-hand across ALL members.
  // Clamped so a stocked-out (negative) member contributes 0.
  let chainOnHand = 0;
  for (const m of members) chainOnHand += Math.max(0, Number(m.onHand) || 0);

  // Chain on-PO: gathered via the shared helper (see _gatherChainPOLines
  // for the cycled-supplier gate + isBlanket flag rationale). Both this
  // caller and chainSequentialView route through the helper so
  // _chainHardCutinSupply sees the same PO set from both entry points —
  // otherwise the drawer's chart and chainRunoutDays drift, as they did
  // between 4eea9f6 (which credited predecessor POs) and this refactor.
  // Overdue POs count as coverage (arrive-in-time in the abdabe9
  // semantic). isOverdue tracked per-line for downstream UI use.
  const chainPOLines = _gatherChainPOLines(lineage);
  const chainOnPO = chainPOLines.reduce((s, l) => s + (Number(l.remaining) || 0), 0);

  // Pre-launch composition (informational only for chains).
  let preLaunch = null;
  if (finalMember.transitionStartDate && typeof parseDateLocal === "function") {
    const s = parseDateLocal(finalMember.transitionStartDate);
    if (s && s.getTime() > TODAY.getTime()) {
      preLaunch = {
        successorPn: finalMember.pn,
        transitionStartDate: s,
      };
      // Note: no runout offset — chain is actively transitioning
      // (predecessor consuming today). See docstring rationale.
    }
  }

  // HARD CUT-IN piecewise math when the final member has a transitionStartDate
  // (past or future). Predecessor stock only counts up to that date; anything
  // left over strands. Phase 2 starts with own stock + POs. When there is NO
  // transitionStartDate the helper returns null and we fall through to the
  // legacy combined runout — byte-identical to today for every non-cut-in part.
  const hardCutin = _chainHardCutinSupply(members, chainPOLines);

  // Chain runout — piecewise when hardCutin present, else combined at chainRate
  // from today (legacy).
  let chainRunoutDays = Infinity;
  let chainRunoutDate = null;
  if (hardCutin) {
    chainRunoutDays = hardCutin.runoutDays;
    chainRunoutDate = hardCutin.runoutDate;
  } else {
    const totalSupply = chainOnHand + chainOnPO;
    if (chainRate <= 0) {
      chainRunoutDays = Infinity;
    } else if (totalSupply <= 0) {
      chainRunoutDays = 0;
      chainRunoutDate = new Date(TODAY);
    } else {
      const coverWorkdays = totalSupply / chainRate;
      const cal = workdaysToCalendarDays(coverWorkdays, TODAY);
      chainRunoutDays = cal > 365 ? Infinity : cal;
      if (chainRunoutDays !== Infinity) {
        chainRunoutDate = addDays(TODAY, chainRunoutDays);
      }
    }
  }

  // Chain reorder-by point — the LAST calendar day we can place the
  // successor's order and still have stock arrive before the chain runs
  // out. Uses the successor's lead time + safety buffer (same shape as
  // partStatus's reorderBy DURATION, but expressed here as a first-class
  // calendar DATE so downstream views can surface it directly).
  //
  // chainReorderByDays: integer days from today to reorder-by. Negative
  //   when reorder-by has already passed. Infinity when runout is beyond
  //   the 365-day horizon (nothing actionable to compute).
  // chainReorderByDate: matching calendar Date (null when Infinity).
  // chainReorderByPassed: true when reorder-by day is today or earlier.
  const leadDays = (typeof leadTimeDays === "function")
    ? leadTimeDays(finalMember)
    : 0;
  const safety = (DB.settings && Number(DB.settings.safetyDays)) || 0;
  const warnDays = (DB.settings && (DB.settings.alertWarning ?? 14)) || 14;
  const reorderBy = leadDays + safety; // duration, preserved for chainStatusDetail back-compat
  // Order-by = min(byCutin, byRunout) − leadDays − safetyDays.
  //   byRunout: chainRunoutDays (already hardCutin-corrected when applicable)
  //   byCutin:  days from today to hardCutinDate (only when hardCutin present)
  // C1 semantics from preLaunchOrderBy: byCutin is applicable when it's still
  // future OR when ownStock is 0 (no bridge stock at cutin — need supply on
  // that day). Matches the pattern in preLaunchOrderBy so behavior is
  // consistent across chain and standalone pre-launch surfaces.
  // The derivation itself lives in chainReorderByFromBasis (pure, tested).
  // This block only resolves the inputs: cut-in distance and C1
  // applicability.
  let cutinFromToday = null;
  let c1Applicable = false;
  if (hardCutin && hardCutin.hardCutinDate) {
    cutinFromToday = Math.round(
      (hardCutin.hardCutinDate.getTime() - TODAY.getTime()) / DAY_MS
    );
    // C1 applicability — Sensourcing-scoped rewrite.
    //   Cycled supplier (Sensourcing): byCutin fires only when the
    //     successor has NO bridge stock at cut-in — INCLUDING pre-cutin
    //     Sensourcing blanket receipts (ownStockAtCutinBlanketOnly).
    //     Closes the JP00021-style false-PASSED alerts when a blanket
    //     lands before cut-in.
    //   Non-cycled: preserved bit-for-bit — the `cutinFromToday >= 0`
    //     short-circuit stays (documented as a separate ticket; scope-
    //     preserved this pass).
    const _finalCycle = (typeof getSupplierCycle === "function") ? getSupplierCycle(finalMember.supplier) : null;
    if (_finalCycle) {
      c1Applicable = (Number(hardCutin.ownStockAtCutinBlanketOnly) || 0) <= 0;
    } else {
      c1Applicable = cutinFromToday >= 0 || hardCutin.ownStock <= 0;
    }
  }
  // Coverage-aware reorder-by + status ladder (OK / WARNING within
  // warnDays / CRITICAL at or past reorder-by). See chainReorderByFromBasis
  // for the rule and the CP00936 case it fixes.
  const _rb = chainReorderByFromBasis({
    chainRunoutDays, cutinFromToday, c1Applicable, leadDays, safety, warnDays,
  });
  const byRunoutDays = _rb.byRunoutDays;
  const byCutinDays = _rb.byCutinDays;
  const chainReorderByDays = _rb.chainReorderByDays;
  const chainReorderByDate = (chainReorderByDays !== Infinity)
    ? addDays(TODAY, chainReorderByDays)
    : null;
  const chainReorderByPassed = chainReorderByDays !== Infinity && chainReorderByDays <= 0;
  const chainStatus = _rb.chainStatus;

  // Want-by — 18 days before chain runout, matching Coverage Gaps'
  // targetArrivalDate convention. If runout is < 18 days out (or
  // Infinity / unknown), want-by falls back to TODAY.
  let wantByDate = new Date(TODAY);
  if (chainRunoutDate && chainRunoutDays >= 18) {
    wantByDate = addDays(chainRunoutDate, -18);
  }

  // Chain short — demand accumulated from today through want-by
  // MINUS (usable stock + non-late-arriving coverage). Overdue POs
  // count as coverage. Clamped ≥ 0.
  //
  // HARD CUT-IN: predecessor units that STRAND at the cut-in are not
  // usable coverage. Effective usable stock is
  //   (predecessorStock − strandedPredecessorQty) + ownStock
  // = the predecessor units actually consumed pre-cut-in PLUS the
  // successor's own on-hand. Falls back to raw chainOnHand when
  // hardCutin is null (byte-identical to today).
  const wpw = (typeof effectiveWorkdaysPerWeek === "function")
    ? effectiveWorkdaysPerWeek()
    : 5;
  const daysUntilWantBy = Math.max(0,
    Math.round((wantByDate.getTime() - TODAY.getTime()) / DAY_MS)
  );
  let workdaysToWantBy = 0;
  for (let i = 1; i <= daysUntilWantBy; i++) {
    const d = addDays(TODAY, i);
    if (typeof isWorkday === "function" && isWorkday(d, wpw)) workdaysToWantBy++;
  }
  const demandThroughWantBy = workdaysToWantBy * chainRate;
  let coverageInTime = 0;
  for (const l of chainPOLines) {
    if (l.isOverdue) { coverageInTime += l.remaining; continue; }
    if (!l.expectedDate) { coverageInTime += l.remaining; continue; }
    if (l.expectedDate.getTime() <= wantByDate.getTime()) coverageInTime += l.remaining;
  }
  const usableChainStock = hardCutin
    ? Math.max(0, hardCutin.predecessorStock - hardCutin.strandedPredecessorQty) + hardCutin.ownStock
    : chainOnHand;
  const chainShort = Math.max(0, demandThroughWantBy - (usableChainStock + coverageInTime));

  return {
    chainParts: lineage.slice(),
    anchorPn,
    anchor,
    finalPn,
    final: finalMember,
    chainRate,
    chainOnHand,
    chainOnPO,
    chainPOLines,
    chainRunoutDate,
    chainRunoutDays,
    chainReorderByDate,
    chainReorderByDays,
    chainReorderByPassed,
    // Which anchor produced chainReorderByDays ("coverage" | "cut-in" |
    // "none") plus the two candidates and the cut-in distance, so the
    // drawer, the queue and the audit print all read the same basis --
    // no separate display logic.
    chainReorderByAnchor: _rb.anchor,
    byRunoutDays,
    byCutinDays,
    coveredThroughCutin: _rb.coveredThroughCutin,
    cutinFromToday,
    chainStatus,
    chainStatusDetail: {
      leadDays,
      reorderBy,
      warnDays,
      stockoutDay: chainRunoutDays,
    },
    wantByDate,
    chainShort,
    preLaunch,
    // HARD CUT-IN block — null when the successor has no transitionStartDate
    // (fully legacy behavior). Non-null when the cut-in rule is active; carries
    // strandedPredecessorQty for banner display, hardCutinDate for the
    // reorder-by calculation, and predecessor/own stock split for diagnostics.
    hardCutin,
  };
}

// PHASE A verification helper — console-callable to print a chain
// info block for a given PN. Diagnostic only; NOT read by any
// render code. Once Gate A passes and Phase B wires views through
// getChainInfo(), this printer can stay for future debugging.
function _printChainInfo(pn) {
  const info = getChainInfo(pn);
  if (!info) {
    console.log(`[chain] ${pn}: not in an actively-transitioning chain → per-part logic applies`);
    return null;
  }
  const iso = (d) => d ? d.toISOString().slice(0, 10) : "n/a";
  const lines = [
    `[chain] ${pn} (anchor ${info.anchorPn} → final ${info.finalPn}):`,
    `  chainParts:      [${info.chainParts.join(" → ")}]`,
    `  chainRate:       ${info.chainRate}/day (anchor ${info.anchorPn}.daily = ${info.anchor.daily})`,
    `  chainOnHand:     ${info.chainOnHand} (${info.chainParts.map(p => {
      const m = (DB.parts || []).find(x => x.pn === p);
      return `${p}=${m ? (m.onHand || 0) : "?"}`;
    }).join(", ")})`,
    `  chainOnPO:       ${info.chainOnPO}`,
  ];
  for (const l of info.chainPOLines) {
    lines.push(`     · ${l.pn} PO ${l.poNum}: ${l.remaining} units, exp ${iso(l.expectedDate)}${l.isOverdue ? " [OVERDUE]" : ""}`);
  }
  lines.push(
    `  chainRunoutDate: ${iso(info.chainRunoutDate)} (${info.chainRunoutDays === Infinity ? "∞" : info.chainRunoutDays + "d"})`,
    `  chainReorderBy:  ${iso(info.chainReorderByDate)} (${info.chainReorderByDays === Infinity ? "∞" : info.chainReorderByDays + "d"})${info.chainReorderByPassed ? " ← PASSED" : ""}`,
    `  chainStatus:     ${info.chainStatus} (leadDays=${info.chainStatusDetail.leadDays}, reorderBy=${info.chainStatusDetail.reorderBy}, warnDays=${info.chainStatusDetail.warnDays})`,
    `  wantByDate:      ${iso(info.wantByDate)}`,
    `  chainShort:      ${info.chainShort}`,
    `  preLaunch:       ${info.preLaunch ? `successor ${info.preLaunch.successorPn} phases in ${iso(info.preLaunch.transitionStartDate)}` : "no"}`,
  );
  console.log(lines.join("\n"));

  // Symmetry self-check: every chain member must resolve the SAME chain.
  // Prints one line per member with its key fields; mismatches jump out.
  if (Array.isArray(info.chainParts) && info.chainParts.length > 1) {
    console.log(`[chain] symmetry check — every member should resolve identical values:`);
    for (const mpn of info.chainParts) {
      const mi = getChainInfo(mpn);
      if (!mi) {
        console.log(`  ${mpn}: NULL  ← BROKEN symmetry`);
        continue;
      }
      console.log(`  ${mpn}: anchor=${mi.anchorPn} rate=${mi.chainRate} onHand=${mi.chainOnHand} onPO=${mi.chainOnPO} status=${mi.chainStatus} short=${mi.chainShort} parts=[${mi.chainParts.join("→")}]`);
    }
  }
  return info;
}
window.getChainInfo = getChainInfo;
window._printChainInfo = _printChainInfo;

/* ============================================================
   SUPPLIER ORDER-CYCLE MODEL (Phase A — model + verification only)

   Some suppliers only accept orders on a fixed cadence (Sensourcing:
   anchor 2026-07-24, then every 42 days). This model provides the
   supporting math so downstream views can snap a natural order-by date
   back to the last eligible cycle date, compute cycle-aware suggested
   quantities, and flag missed windows — WITHOUT any view/status/qty
   changes in this pass. Wiring lands in Phase B.

   Config lives on DB.settings.supplierCycles, keyed by supplierKey()
   (the normalized form that survives capitalization + legal-suffix
   drift across feeds). Seeded via DEFAULTS.settings in js/01-config.js
   so a fresh install and a Supabase-hydrated install both see the same
   entries; org-shared through the same settings-row path (correct —
   supplier cadence is a fact about the supplier, not per-user).
   ============================================================ */

// Read supplier-cycle config for a supplier name. Returns
//   { anchor: Date, intervalDays: number, displayName: string|null }
// or null when the supplier has no cycle configured (which is >99% of
// suppliers today). Parses anchor via parseDateLocal so a "2026-07-24"
// stored string comes back as a local-midnight Date consistent with
// every other date in the app.
function getSupplierCycle(supplierName) {
  const cycles = (DB && DB.settings && DB.settings.supplierCycles) || null;
  if (!cycles || typeof cycles !== "object") return null;
  const key = (typeof supplierKey === "function") ? supplierKey(supplierName) : "";
  if (!key) return null;
  const cfg = cycles[key];
  if (!cfg || !cfg.anchor || !cfg.intervalDays) return null;
  const anchor = (typeof parseDateLocal === "function") ? parseDateLocal(cfg.anchor) : new Date(cfg.anchor);
  const interval = Math.round(Number(cfg.intervalDays));
  if (!anchor || isNaN(anchor.getTime()) || !Number.isFinite(interval) || interval <= 0) return null;
  // leadInDays: how many days BEFORE the next cycle date the queue-side pill
  // + filter control should surface. Outside the lead-in window, the cycle
  // is invisible to the buyer (the queue reads exactly as it does today).
  // Optional — a supplier with no leadInDays configured yields leadInDays=0,
  // meaning "never surface." Callers that don't consult leadInDays keep
  // working; only cycleLeadIn / the future wiring branches on it.
  const leadIn = Math.max(0, Math.round(Number(cfg.leadInDays) || 0));
  return { anchor, intervalDays: interval, leadInDays: leadIn, displayName: cfg.displayName || null };
}

// Next n cycle dates ≥ fromDate. Cycle dates are anchor + k*intervalDays
// for k ≥ 0. When fromDate ≤ anchor, the first returned date is the
// anchor itself. When fromDate falls exactly on a cycle date, that date
// counts as "eligible" and is included as the first entry. Handles
// integer overflow by ceil-then-verify rather than trusting floating-
// point k.
function nextCycleDates(cycle, fromDate, n) {
  if (!cycle || !cycle.anchor || !cycle.intervalDays || !fromDate) return [];
  const count = Math.max(0, Math.floor(Number(n) || 0));
  if (count === 0) return [];
  // CALENDAR-DAY arithmetic, not milliseconds. anchor + k×intervalDays×
  // DAY_MS drifts by an hour across a DST change (10/15 + 56 days in
  // ms = Dec 9 23:00, not Dec 10 00:00), so on the cycle date itself
  // the "first date ≥ today" test skipped to the FOLLOWING cycle and
  // every cycle-driven signal (lead-in, snap, admission, the Settings
  // "next order" label) went dark for that day. Build each candidate
  // with setDate so it lands on local midnight of the right day, and
  // compare at day resolution.
  const anchorDay = new Date(cycle.anchor.getTime()); anchorDay.setHours(0, 0, 0, 0);
  const fromDay = new Date(fromDate.getTime()); fromDay.setHours(0, 0, 0, 0);
  const interval = Math.max(1, Math.round(Number(cycle.intervalDays)));
  const at = (k) => { const d = new Date(anchorDay.getTime()); d.setDate(d.getDate() + k * interval); d.setHours(0, 0, 0, 0); return d; };
  let k = 0;
  if (fromDay.getTime() > anchorDay.getTime()) {
    // ms estimate is within ±1 of the right k; the walk below settles it.
    k = Math.max(0, Math.floor((fromDay.getTime() - anchorDay.getTime()) / (interval * DAY_MS)) - 1);
    while (at(k).getTime() < fromDay.getTime()) k++;
  }
  const out = [];
  for (let i = 0; i < count; i++) out.push(at(k + i));
  return out;
}

// Lead-in window helper. Returns
//   {
//     nextCycleDate,   // first cycle date ≥ today (null when cycle invalid)
//     daysUntil,       // whole calendar days from today to nextCycleDate
//                      // (0 when today IS the cycle date; negative should
//                      // never occur since nextCycleDate is ≥ today)
//     inLeadIn,        // true when 0 ≤ daysUntil ≤ cycle.leadInDays — the
//                      // window where the queue-side pill + filter surface.
//                      // With leadInDays=0 or missing, inLeadIn only fires
//                      // on the exact cycle date; before that day the queue
//                      // reads exactly as it does today.
//   }
// Wiring rule (Phase B): queue pill + filter render iff inLeadIn === true.
// Draft/PDF cycle header renders whenever the draft contains cycled parts,
// regardless of the lead-in window — the buyer already committed to acting.
// For Sensourcing (leadInDays=11, next cycle 2026-07-24): inLeadIn goes
// true on 2026-07-13, stays true through 2026-07-24, then flips to false
// on 2026-07-25 (when nextCycleDate advances to 2026-09-04 and daysUntil
// jumps to 42, out of window). Same shape every 42-day cycle after that.
function cycleLeadIn(cycle, today) {
  if (!cycle) return { nextCycleDate: null, daysUntil: null, inLeadIn: false };
  const anchorDay = today ? new Date(today.getTime()) : new Date(TODAY.getTime());
  anchorDay.setHours(0, 0, 0, 0);
  const upcoming = nextCycleDates(cycle, anchorDay, 1);
  const nextCycleDate = upcoming[0] || null;
  if (!nextCycleDate) return { nextCycleDate: null, daysUntil: null, inLeadIn: false };
  const daysUntil = Math.max(0, Math.round((nextCycleDate.getTime() - anchorDay.getTime()) / DAY_MS));
  const leadIn = Number(cycle.leadInDays) || 0;
  const inLeadIn = daysUntil <= leadIn;
  return { nextCycleDate, daysUntil, inLeadIn };
}

// Distinguish BEHIND (order it, accept the gap) from UNRECOVERABLE (a cycle
// order won't save this part — needs expedite / air freight / supplier call).
// Returns
//   {
//     cycleArrivalDate,   // nextCycleDate + leadTimeDays for the ordered
//                         // part. Chain successors are the parts that get
//                         // ordered so leadTimeDays(part) is the correct
//                         // source (same convention used by the PDF's
//                         // arrival-vs-runout flag).
//     runoutDate,         // chain-aware, blanket-blind:
//                         //   chain member → chainInfo.chainRunoutDate
//                         //   non-chain    → today + partStatus.daysOfCover
//                         //   no projected stockout → null
//     gapDays,            // cycleArrivalDate − runoutDate in whole days.
//                         // Positive = stocked out this many days BEFORE
//                         // the cycle order arrives. Null when runoutDate
//                         // is null (nothing to compare).
//     unrecoverable,      // gapDays > 0. When true, the buyer needs to
//                         // act OUTSIDE the cycle (the cycle order is too
//                         // late even if placed on the next cycle date).
//   }
// Blanket qty is not counted as inbound supply in either runout path (the
// isLineOpen chokepoint at ~line 342 filters blanket lines), so a part
// with 450 blanket units authorized but no scheduled receipts will still
// show the real runout — matches the semantic "blanket = capacity to
// release against, not stock arriving."
function cycleArrivalGap(part, cycle) {
  if (!part || !cycle) return null;
  const today = new Date(TODAY.getTime());
  today.setHours(0, 0, 0, 0);
  const upcoming = nextCycleDates(cycle, today, 1);
  const nextCycleDate = upcoming[0] || null;
  if (!nextCycleDate) return null;
  const lt = leadTimeDays(part);
  const cycleArrivalDate = (typeof addDays === "function")
    ? addDays(nextCycleDate, lt)
    : new Date(nextCycleDate.getTime() + lt * DAY_MS);
  // Runout: chain-aware, blanket-blind.
  const chainInfo = (typeof getChainInfo === "function") ? getChainInfo(part.pn) : null;
  let runoutDate = null;
  if (chainInfo && chainInfo.chainRunoutDate) {
    runoutDate = chainInfo.chainRunoutDate;
  } else {
    const stat = (typeof partStatus === "function") ? partStatus(part) : null;
    if (stat && stat.daysOfCover !== Infinity && Number.isFinite(stat.daysOfCover)) {
      runoutDate = (typeof addDays === "function")
        ? addDays(TODAY, stat.daysOfCover)
        : new Date(TODAY.getTime() + stat.daysOfCover * DAY_MS);
    }
  }
  if (!runoutDate) {
    return { cycleArrivalDate, runoutDate: null, gapDays: null, unrecoverable: false };
  }
  const gapDays = Math.round((cycleArrivalDate.getTime() - runoutDate.getTime()) / DAY_MS);
  const unrecoverable = gapDays > 0;
  return { cycleArrivalDate, runoutDate, gapDays, unrecoverable };
}

// Snap a natural order-by date to the supplier's cycle. Returns
//   {
//     snappedDate,          // last cycle date that's ≤ naturalOrderBy AND ≥ today
//                           // (the LAST opportunity to still meet the deadline);
//                           // null when no such date exists.
//     nextCycleDate,        // first cycle date ≥ today (always populated when
//                           // cycle is valid).
//     mustOrderThisCycle,   // true when snappedDate === nextCycleDate — the
//                           // upcoming cycle is the last chance to still meet
//                           // the natural deadline.
//     missedWindow,         // true when naturalOrderBy < nextCycleDate — even
//                           // the next cycle is too late; every choice is
//                           // expedite territory.
//   }
// Edge cases:
//   - naturalOrderBy exactly ON a cycle date → that date counts as makeable
//     (≤ comparison) so it can be the snappedDate.
//   - naturalOrderBy before the anchor → snappedDate = null (no eligible cycle
//     yet); missedWindow depends on where anchor falls vs naturalOrderBy.
//   - naturalOrderBy far in the future → snappedDate is the appropriate
//     later cycle, not the anchor; mustOrderThisCycle = false (multiple
//     cycles available, not urgent).
function cycleSnapOrderBy(naturalOrderByDate, cycle) {
  if (!cycle || !naturalOrderByDate) return null;
  const today = new Date(TODAY.getTime());
  today.setHours(0, 0, 0, 0);
  const upcoming = nextCycleDates(cycle, today, 1);
  const nextCycleDate = upcoming[0] || null;
  const naturalMs = naturalOrderByDate.getTime();
  const missedWindow = !!nextCycleDate && naturalMs < nextCycleDate.getTime();

  let snappedDate = null;
  if (nextCycleDate && naturalMs >= nextCycleDate.getTime()) {
    // Walk forward from nextCycleDate as long as the NEXT hop still lands
    // on-or-before naturalOrderBy; the last valid cursor is the snap point.
    // Calendar-day hops (setDate), for the same DST reason as
    // nextCycleDates: an ms hop lands an hour early after November and
    // a natural order-by that falls exactly ON a cycle date would then
    // snap one cycle too late.
    const interval = Math.max(1, Math.round(Number(cycle.intervalDays)));
    const hop = (d) => { const x = new Date(d.getTime()); x.setDate(x.getDate() + interval); x.setHours(0, 0, 0, 0); return x; };
    let cursor = new Date(nextCycleDate.getTime());
    let last = cursor;
    while (hop(cursor).getTime() <= naturalMs) {
      cursor = hop(cursor);
      last = cursor;
    }
    snappedDate = new Date(last.getTime());
  } else if (missedWindow && nextCycleDate) {
    // Gate-A fix: a natural order-by that's ALREADY PAST the next cycle
    // date doesn't disqualify the part — it makes ordering MORE urgent,
    // not less. The upcoming cycle is still the right place to put it
    // (there is no earlier eligible option). Without this branch the six
    // most-overdue parts fall out of cycle selection entirely, which is
    // exactly backwards. Snap to the next cycle date; missedWindow stays
    // true as the urgency modifier.
    snappedDate = new Date(nextCycleDate.getTime());
  }
  // mustOrderThisCycle now means "belongs on the upcoming cycle order"
  // (the SELECTION predicate). Fires whenever snappedDate === the next
  // cycle — either because the natural deadline lands in this cycle
  // window, OR because we've already missed the window entirely and the
  // upcoming cycle is the earliest possible ship. missedWindow stays a
  // separate urgency flag callers can use to escalate display.
  const mustOrderThisCycle = !!snappedDate && !!nextCycleDate
    && snappedDate.getTime() === nextCycleDate.getTime();
  return { snappedDate, nextCycleDate, mustOrderThisCycle, missedWindow };
}

// Cycle-aware suggested qty. When the part's supplier has no cycle
// configured, this returns exactly what suggestedQty() would return —
// byte-identical fallback for non-cycled suppliers (>99% of parts).
//
// When the supplier IS cycled, we swap the 30-day post-arrival horizon
// for the cycle's intervalDays: an order placed at cycle C arrives at
// C + leadTime and must cover demand through C + intervalDays + leadTime
// (i.e. through the NEXT cycle's arrival). Rest of the composition —
// chain successor's combined on-hand (via _supersessionDemandBoost),
// pre-launch flat-hold (implicit in the demand rate), phasing-out
// short-circuit — carries through unchanged from suggestedQty().
//
// Not yet consumed by any view; called only from the verification
// helper below in Phase A. suggestedQty() is untouched.
function cycleAwareSuggestedQty(part, onPO) {
  if (part && part.phasingOut) return 0;
  const cycle = getSupplierCycle(part && part.supplier);
  if (!cycle) return (typeof suggestedQty === "function") ? suggestedQty(part, onPO) : 0;

  const boost = (typeof _supersessionDemandBoost === "function") ? _supersessionDemandBoost(part) : null;
  const lt = leadTimeDays(part);
  const safety = (DB.settings && Number(DB.settings.safetyDays)) || 0;
  const horizon = cycle.intervalDays; // ← the only real difference vs suggestedQty
  // The PO goes out ON the cycle date, not today. Demand between today
  // and that date still has to come out of what we have, so the window
  // starts at today and runs to (cycle date + lead + one cycle + safety).
  // Without this the order is short by (days until cycle date × daily)
  // — up to a full lead-in window of consumption. 0 on the cycle date
  // itself, so a same-day order is sized exactly as before.
  const _li = (typeof cycleLeadIn === "function") ? cycleLeadIn(cycle, TODAY) : null;
  const daysToCycle = (_li && Number.isFinite(_li.daysUntil)) ? Math.max(0, _li.daysUntil) : 0;
  const dailyRate = boost
    ? Math.max(Number(part.daily) || 0, boost.dailyRate)
    : (Number(part.daily) || 0);
  // Calendar-window → workday-demand conversion via the shared helper.
  // Same fix as suggestedQty — the previous formula multiplied calendar
  // days × per-workday rate directly, over-ordering by ~7/wpw.
  // Passes `part` so a future-dated rateStep splits the window at eff.
  const target = _windowDemandUnits(daysToCycle + lt + safety + horizon, dailyRate, TODAY, part);
  const onPOQty = (typeof onPO === "number")
    ? onPO
    : ((typeof openPOQty === "function") ? openPOQty(part.pn) : 0);
  // Sensourcing-blanket incoming supply nets into `have` (same policy
  // as suggestedQty). This is the production writer of _suggestedQty
  // via partsWithStatus — so this is the netting the "+ Order N" pill
  // actually reads. NOT time-phased.
  const blanketIncoming = (typeof blanketIncomingQty === "function") ? blanketIncomingQty(part.pn) : 0;
  const have = boost
    ? boost.combinedOnHand + onPOQty + blanketIncoming
    : (Number(part.onHand) || 0) + onPOQty + blanketIncoming;
  let qty = Math.max(0, Math.ceil(target - have));
  if (part.moq && qty > 0) qty = Math.max(qty, Number(part.moq));
  if (part.packSize && qty > 0) qty = Math.ceil(qty / Number(part.packSize)) * Number(part.packSize);
  qty = _supplierRuleQty(part, qty);
  return qty;
}

// Resolve the "natural" order-by date for a part — the pre-cycle
// deadline that gets fed into cycleSnapOrderBy. Composition priority
// (matches Phase B's stated composition rules):
//   1. Chain member with an actively-transitioning chain → the chain's
//      chainReorderByDate (already computed by getChainInfo). Chain
//      status math wins because the whole chain shares one deadline.
//   2. Pre-launch part (no chain) → preLaunchOrderBy(part).orderByDate,
//      which is min(by-launch, by-runout) with the C1/C2 semantics we
//      already ship.
//   3. Regular part → today + daysOfCover − leadTime − safety, computed
//      from stat.daysOfCover. Returns null when daysOfCover is Infinity
//      (no projected stockout, no natural deadline).
function naturalOrderByForPart(part) {
  if (!part) return null;
  const chainInfo = (typeof getChainInfo === "function") ? getChainInfo(part.pn) : null;
  if (chainInfo && chainInfo.chainReorderByDate) return chainInfo.chainReorderByDate;
  const preLaunch = (typeof isPreLaunch === "function") && isPreLaunch(part);
  if (preLaunch && typeof preLaunchOrderBy === "function") {
    const pl = preLaunchOrderBy(part);
    if (pl && pl.orderByDate) return pl.orderByDate;
  }
  const stat = (typeof partStatus === "function") ? partStatus(part) : null;
  if (!stat || stat.daysOfCover === Infinity) return null;
  const lt = leadTimeDays(part);
  const safety = (DB.settings && Number(DB.settings.safetyDays)) || 0;
  const daysToReorderBy = stat.daysOfCover - lt - safety;
  return (typeof addDays === "function") ? addDays(TODAY, daysToReorderBy) : null;
}

// Console-callable audit for a cycled supplier. Prints:
//   - the cycle config + next 4 cycle dates from today
//   - a per-part table for every part whose supplier resolves to the same
//     supplierKey: pn / desc / naturalOrderBy / snappedDate / nextCycleDate
//     / mustOrderThisCycle / missedWindow / currentSuggestedQty / cycleAwareQty
// Read-only. Not consumed by any view. Gate A verification only.
function _printSupplierCycleAudit(supplierName) {
  const target = supplierName || "Sensourcing Trading Co.";
  const cycle = getSupplierCycle(target);
  if (!cycle) {
    console.warn(`[cycle] no cycle config for "${target}" — check settings.supplierCycles`);
    return null;
  }
  const targetKey = supplierKey(target);
  const iso = d => d && d.toISOString ? d.toISOString().slice(0, 10) : (d || "-");
  console.log(`=== SUPPLIER CYCLE AUDIT: ${cycle.displayName || target} ===`);
  console.log(`  key: "${targetKey}" · anchor: ${iso(cycle.anchor)} · intervalDays: ${cycle.intervalDays} · leadInDays: ${cycle.leadInDays}`);
  const upcoming = nextCycleDates(cycle, TODAY, 4);
  console.log(`  next cycle dates from today: ${upcoming.map(iso).join(", ")}`);
  const li = cycleLeadIn(cycle, TODAY);
  console.log(`  lead-in window: next=${iso(li.nextCycleDate)} · daysUntil=${li.daysUntil} · inLeadIn=${li.inLeadIn} · pill would ${li.inLeadIn ? "SHOW" : "HIDE"} today`);
  const rows = [];
  for (const p of (DB.parts || [])) {
    if (!p || supplierKey(p.supplier) !== targetKey) continue;
    const natural = naturalOrderByForPart(p);
    const snap = natural ? cycleSnapOrderBy(natural, cycle) : null;
    const arrival = cycleArrivalGap(p, cycle);
    const currentSq = (typeof suggestedQty === "function") ? suggestedQty(p) : 0;
    const cycledSq = cycleAwareSuggestedQty(p);
    rows.push({
      pn: p.pn,
      desc: (p.desc || "").slice(0, 30),
      supplier: p.supplier,
      onHand: Number(p.onHand) || 0,
      daily: Number(p.daily) || 0,
      naturalOrderBy: natural ? iso(natural) : "(none)",
      snappedDate: snap && snap.snappedDate ? iso(snap.snappedDate) : "-",
      nextCycleDate: snap && snap.nextCycleDate ? iso(snap.nextCycleDate) : "-",
      mustOrderThisCycle: snap ? snap.mustOrderThisCycle : "-",
      missedWindow: snap ? snap.missedWindow : "-",
      cycleArrivalDate: arrival && arrival.cycleArrivalDate ? iso(arrival.cycleArrivalDate) : "-",
      runoutDate: arrival && arrival.runoutDate ? iso(arrival.runoutDate) : "-",
      gapDays: arrival ? (arrival.gapDays == null ? "-" : arrival.gapDays) : "-",
      unrecoverable: arrival ? arrival.unrecoverable : "-",
      currentSuggestedQty: currentSq,
      cycleAwareQty: cycledSq,
    });
  }
  rows.sort((a, b) => String(a.pn).localeCompare(String(b.pn)));
  console.table(rows);
  const mustCount = rows.filter(r => r.mustOrderThisCycle === true).length;
  const shortCount = rows.filter(r => r.mustOrderThisCycle === true && r.unrecoverable === true).length;
  console.log(`  ${rows.length} parts for supplier key "${targetKey}" · ${mustCount} on upcoming cycle · ${shortCount} unrecoverable (SHORT)`);
  return rows;
}

// LEGACY DIAGNOSTIC — combined-runout formula from before the hard-cut-in
// fix. VERBATIM STRUCTURAL COPY of the pre-fix code block from
// js/03-calc.js.bak-hardcutin (getChainInfo lines 1097-1113): totalSupply
// = chainOnHand + chainOnPO, cover in workdays via workdaysToCalendarDays,
// horizon-capped at 365. Only diffs from pre-fix are param plumbing —
// values that were closure-scoped in getChainInfo are function params here.
function _legacyChainCombinedRunout(chainOnHand, chainOnPO, chainRate) {
  const totalSupply = chainOnHand + chainOnPO;
  let chainRunoutDays = Infinity;
  let chainRunoutDate = null;
  if (chainRate <= 0) {
    chainRunoutDays = Infinity;
  } else if (totalSupply <= 0) {
    chainRunoutDays = 0;
    chainRunoutDate = new Date(TODAY);
  } else {
    const coverWorkdays = totalSupply / chainRate;
    const cal = workdaysToCalendarDays(coverWorkdays, TODAY);
    chainRunoutDays = cal > 365 ? Infinity : cal;
    if (chainRunoutDays !== Infinity) {
      chainRunoutDate = addDays(TODAY, chainRunoutDays);
    }
  }
  return { runoutDays: chainRunoutDays, runoutDate: chainRunoutDate };
}

// LEGACY DIAGNOSTIC — status ladder from before the fix. VERBATIM
// STRUCTURAL COPY of the pre-fix code block from
// js/03-calc.js.bak-hardcutin (getChainInfo lines 1132-1158): reorder-by
// duration derived from runoutDays−leadDays−safety, then bucketed against
// warnDays. Returns the same four fields the pre-fix code produced
// (chainReorderByDays / chainReorderByDate / chainReorderByPassed /
// chainStatus), plumbed via function params instead of closure vars.
function _legacyChainStatus(chainRunoutDays, chainRunoutDate, leadDays, safety, warnDays) {
  const chainReorderByDays = (chainRunoutDays === Infinity)
    ? Infinity
    : chainRunoutDays - leadDays - safety;
  const chainReorderByDate = (chainRunoutDate && chainReorderByDays !== Infinity)
    ? addDays(TODAY, chainReorderByDays)
    : null;
  const chainReorderByPassed = chainReorderByDays !== Infinity && chainReorderByDays <= 0;

  let chainStatus = "ok";
  if (chainReorderByDays === Infinity) {
    chainStatus = "ok";
  } else if (chainReorderByDays <= 0) {
    chainStatus = "critical";
  } else if (chainReorderByDays <= warnDays) {
    chainStatus = "warning";
  } else {
    chainStatus = "ok";
  }
  return {
    status: chainStatus,
    reorderByDays: chainReorderByDays,
    reorderByDate: chainReorderByDate,
    reorderByPassed: chainReorderByPassed,
  };
}

// LEGACY DIAGNOSTIC — verbatim byte-for-byte copy of the pre-fix
// _supersessionDemandBoost body from js/03-calc.js.bak-hardcutin lines
// 766-776. Only the function name changed to distinguish it. Reads
// view.totalChainStockClamped which is UNCHANGED on the current
// chainSequentialView return (the fix added `hardCutin` alongside; the
// existing fields still compute the same values). This is what the audit
// audits against — the exact boost the pre-fix code produced.
function _legacySupersessionDemandBoost(part) {
  const view = chainSequentialView(part);
  if (!view || !view.isFinal) return null;
  return {
    dailyRate: view.chainRate,
    combinedOnHand: view.totalChainStockClamped,
    anchorPn: view.anchorPn,
    anchor: view.anchor,
    predecessors: view.predecessors,
  };
}

// LEGACY DIAGNOSTIC — verbatim byte-for-byte copy of the pre-fix
// suggestedQty body from js/03-calc.js.bak-hardcutin lines 587-620. Only
// two changes: (a) function name, (b) call _legacySupersessionDemandBoost
// instead of _supersessionDemandBoost (the live one now returns hardCutin-
// aware combinedOnHand — the whole reason we need a retained copy).
function _legacyChainSuggestedQty(part, onPO) {
  if (part && part.phasingOut) return 0;

  const boost = _legacySupersessionDemandBoost(part);

  const lt = leadTimeDays(part);
  const safety = DB.settings.safetyDays || 0;
  const horizon = 30; // beyond reorder, target 30 days of stock after arrival

  // Daily rate. Edge case: if the final part already has its own non-zero
  // usage (real shipments on the new PN already), use the GREATER of
  // (its own daily, the anchor's copied daily) so we never under-order
  // during the cutover window.
  const dailyRate = boost
    ? Math.max(Number(part.daily) || 0, boost.dailyRate)
    : (part.daily || 0);
  const target = (lt + safety + horizon) * dailyRate;

  // Effective supply. When boosted, every predecessor's on-hand counts as
  // stock we'll consume first — only the final part has open POs that we
  // count (predecessor POs are excluded per spec; in practice they're
  // cancelled when a part phases out).
  const onPOQty = (typeof onPO === "number") ? onPO : openPOQty(part.pn);
  const have = boost
    ? boost.combinedOnHand + onPOQty
    : (part.onHand || 0) + onPOQty;

  let qty = Math.max(0, Math.ceil(target - have));
  if (part.moq && qty > 0) qty = Math.max(qty, part.moq);
  if (part.packSize && qty > 0) {
    qty = Math.ceil(qty / part.packSize) * part.packSize;
  }
  return qty;
}

// HARD-CUTIN IMPACT AUDIT — returns ONE string via .map().join('\n') so
// DevTools doesn't collapse it. Attached to window because module-scoped
// functions are unreachable from the console. Header carries
// DB.settings.safetyDays so the reader can verify the byCutin math has
// the same safety subtraction as byRunout.
// Columns: pn | cutinDate | inChain | oldRunout | newRunout | oldOrderBy
// | newOrderBy | oldStatus | newStatus | oldSuggestedQty | newSuggestedQty
// | strandedPredecessorQty
// OLD values come from the retained _legacyChain* helpers above (called
// against the same chainOnHand+chainOnPO+chainRate the current
// getChainInfo still exposes). NEW values come from getChainInfo itself.
function _printHardCutinImpact() {
  const iso = d => (d && d.toISOString) ? d.toISOString().slice(0, 10) : "-";
  const safety = (DB.settings && Number(DB.settings.safetyDays)) || 0;
  const rows = [];
  for (const p of (DB.parts || [])) {
    if (!p || !p.transitionStartDate) continue;
    const parsed = (typeof parseDateLocal === "function")
      ? parseDateLocal(p.transitionStartDate) : null;
    if (!parsed || isNaN(parsed.getTime())) continue;
    const cutinIso = iso(parsed);
    const info = getChainInfo(p.pn);
    const inChain = !!info;
    // NEW (post-fix) values, straight off getChainInfo.
    const newRunout = info ? iso(info.chainRunoutDate) : "-";
    const newOrderBy = info ? iso(info.chainReorderByDate) : "-";
    const newStatus = info ? info.chainStatus : "-";
    const strandedQty = info && info.hardCutin
      ? Math.round(info.hardCutin.strandedPredecessorQty)
      : 0;
    // OLD values via retained legacy helpers.
    let oldRunout = "-", oldOrderBy = "-", oldStatus = "-", oldSuggestedQty = "-";
    if (info) {
      const leg = _legacyChainCombinedRunout(info.chainOnHand, info.chainOnPO, info.chainRate);
      const legSt = _legacyChainStatus(leg.runoutDays, leg.runoutDate, info.chainStatusDetail.leadDays, safety, info.chainStatusDetail.warnDays);
      oldRunout = iso(leg.runoutDate);
      oldOrderBy = iso(legSt.reorderByDate);
      oldStatus = legSt.status;
      try { oldSuggestedQty = _legacyChainSuggestedQty(p); }
      catch (e) { oldSuggestedQty = "err"; }
    }
    // NEW suggested qty via the live suggestedQty (which now reads the
    // hardCutin-aware boost). For a non-chain part with no boost, this
    // returns the same number _legacyChainSuggestedQty would have — the
    // audit still shows both columns for clarity.
    let newSuggestedQty = "-";
    try { newSuggestedQty = suggestedQty(p); } catch (e) { newSuggestedQty = "err"; }
    if (!info) oldSuggestedQty = newSuggestedQty;
    rows.push({
      pn: p.pn, cutinDate: cutinIso, inChain,
      oldRunout, newRunout, oldOrderBy, newOrderBy,
      oldStatus, newStatus,
      oldSuggestedQty, newSuggestedQty,
      strandedPredecessorQty: strandedQty,
    });
  }
  rows.sort((a, b) => String(a.pn).localeCompare(String(b.pn)));
  const header = `[hardcutin audit] safetyDays=${safety} · rule: order-by = min(byCutin, byRunout) − leadDays − safetyDays applied to BOTH branches`;
  const columns = "pn | cutinDate | inChain | oldRunout | newRunout | oldOrderBy | newOrderBy | oldStatus | newStatus | oldSuggestedQty | newSuggestedQty | strandedPredecessorQty";
  const sep = "-".repeat(columns.length);
  const body = rows.map(r =>
    `${r.pn} | ${r.cutinDate} | ${r.inChain} | ${r.oldRunout} | ${r.newRunout} | ${r.oldOrderBy} | ${r.newOrderBy} | ${r.oldStatus} | ${r.newStatus} | ${r.oldSuggestedQty} | ${r.newSuggestedQty} | ${r.strandedPredecessorQty}`
  ).join("\n");
  return [header, columns, sep, body, `(${rows.length} part(s) with a valid transitionStartDate)`].join("\n");
}
window._legacyChainCombinedRunout = _legacyChainCombinedRunout;
window._legacyChainStatus = _legacyChainStatus;
window._legacyChainSuggestedQty = _legacyChainSuggestedQty;
window._legacySupersessionDemandBoost = _legacySupersessionDemandBoost;
window._printHardCutinImpact = _printHardCutinImpact;
// DAY_MS is a top-level `const` (js/01-config.js:28); classic scripts do
// not auto-attach const/let to window. Explicit attach so console snippets
// referencing `window.DAY_MS` resolve.
if (typeof DAY_MS === "number") window.DAY_MS = DAY_MS;

// SPOT-CHECK — one part, one string, everything resolved IN-FILE so the
// console call is just copy(_printChainSpotCheck("JP00021")). Every
// symbol (DB, suggestedQty, DAY_MS, chainSequentialView, getChainInfo,
// the three _legacy* helpers) is in this module's scope — no bare-name
// resolution risk in the console. Returns one string via
// [...].filter(Boolean).join('\n'). Guards every dereference for null.
function _printChainSpotCheck(pn) {
  const target = pn == null ? "" : String(pn).trim();
  if (!target) return "spot-check: no PN provided";
  const p = (typeof DB !== "undefined" && DB && Array.isArray(DB.parts))
    ? DB.parts.find(x => x && x.pn === target) : null;
  if (!p) return `${target}: not in DB.parts`;
  const info = getChainInfo(target);
  if (!info) return `${target}: getChainInfo returned null (no chain)`;
  const s = (DB.settings && Number(DB.settings.safetyDays)) || 0;
  const iso = d => (d && d.toISOString) ? d.toISOString().slice(0, 10) : "-";
  const detail = info.chainStatusDetail || {};
  const leg = _legacyChainCombinedRunout(info.chainOnHand, info.chainOnPO, info.chainRate);
  const legSt = _legacyChainStatus(leg.runoutDays, leg.runoutDate, detail.leadDays, s, detail.warnDays);
  let legSq = "err", newSq = "err";
  try { legSq = _legacyChainSuggestedQty(p); } catch (e) { legSq = "err:" + (e && e.message || e); }
  try { newSq = suggestedQty(p); } catch (e) { newSq = "err:" + (e && e.message || e); }
  const hc = info.hardCutin || null;
  // Coverage resume date — first PO landing strictly after chain runout.
  // chainPOLines element shape (verified from source at getChainInfo
  // construction): { pn, poNum, poId, remaining, expectedDate, isOverdue }
  // where expectedDate is Date-or-null. Guarded here for safety.
  let resumeDate = null;
  if (hc && info.chainRunoutDate && Array.isArray(info.chainPOLines)) {
    const rm = info.chainRunoutDate.getTime();
    for (const l of info.chainPOLines) {
      if (!l || !l.expectedDate || !l.remaining) continue;
      const em = l.expectedDate.getTime();
      if (em <= rm) continue;
      if (resumeDate === null || em < resumeDate.getTime()) resumeDate = l.expectedDate;
    }
  }
  const gapDays = resumeDate && info.chainRunoutDate
    ? Math.round((resumeDate.getTime() - info.chainRunoutDate.getTime()) / DAY_MS)
    : null;
  const hcLine = hc
    ? `    cutinDate=${iso(hc.hardCutinDate)} · predecessorStock=${hc.predecessorStock} · ownStock=${hc.ownStock} · strandedPredecessorQty=${Math.round(hc.strandedPredecessorQty)} · predecessorCoversPhase1=${hc.predecessorCoversPhase1}`
    : "";
  const resumeLine = resumeDate
    ? `${iso(resumeDate)} (gap ${gapDays} calendar days)`
    : "(no PO after runout)";
  return [
    `${target} spot-check`,
    `  safetyDays=${s} · leadDays=${detail.leadDays} · warnDays=${detail.warnDays} · chainRate=${info.chainRate}`,
    `  chainOnHand=${info.chainOnHand} · chainOnPO=${info.chainOnPO} · chainPOLines.length=${(info.chainPOLines || []).length}`,
    `  hardCutin: ${hc ? "active" : "null"}`,
    hcLine,
    `  OLD: runout=${iso(leg.runoutDate)} · orderBy=${iso(legSt.reorderByDate)} · status=${legSt.status} · sq=${legSq}`,
    `  NEW: runout=${iso(info.chainRunoutDate)} · orderBy=${iso(info.chainReorderByDate)} · status=${info.chainStatus} · sq=${newSq}`,
    `  coverage resume: ${resumeLine}`,
  ].filter(Boolean).join("\n");
}
window._printChainSpotCheck = _printChainSpotCheck;

// LEGACY DIAGNOSTIC — verbatim byte-for-byte copy of the pre-fix suggestedQty
// body from js/03-calc.js.bak-workday lines 664-697. Only two changes:
// (a) function name, (b) internal call to `_supersessionDemandBoost(part)`
// remains — that live function is UNCHANGED by this workday fix (it still
// returns `{ dailyRate: view.chainRate, combinedOnHand: view.totalChainStockClamped, ... }`
// exactly as before), so its output here matches pre-fix output. The
// hardCutin work made _supersessionDemandBoost's `combinedOnHand` return
// `hardCutin.ownStock` instead of `totalChainStockClamped` when hardCutin
// is active, but that's the CORRECT current behavior — the "pre-workday"
// legacy this helper mirrors is the state right before the workday fix,
// which was AFTER hardCutin. So this reads live _supersessionDemandBoost.
function _legacySuggestedQtyPreWorkday(part, onPO) {
  if (part && part.phasingOut) return 0;

  const boost = _supersessionDemandBoost(part);

  const lt = leadTimeDays(part);
  const safety = DB.settings.safetyDays || 0;
  const horizon = 30; // beyond reorder, target 30 days of stock after arrival

  // Daily rate. Edge case: if the final part already has its own non-zero
  // usage (real shipments on the new PN already), use the GREATER of
  // (its own daily, the anchor's copied daily) so we never under-order
  // during the cutover window.
  const dailyRate = boost
    ? Math.max(Number(part.daily) || 0, boost.dailyRate)
    : (part.daily || 0);
  const target = (lt + safety + horizon) * dailyRate;

  // Effective supply. When boosted, every predecessor's on-hand counts as
  // stock we'll consume first — only the final part has open POs that we
  // count (predecessor POs are excluded per spec; in practice they're
  // cancelled when a part phases out).
  const onPOQty = (typeof onPO === "number") ? onPO : openPOQty(part.pn);
  const have = boost
    ? boost.combinedOnHand + onPOQty
    : (part.onHand || 0) + onPOQty;

  let qty = Math.max(0, Math.ceil(target - have));
  if (part.moq && qty > 0) qty = Math.max(qty, part.moq);
  if (part.packSize && qty > 0) {
    qty = Math.ceil(qty / part.packSize) * part.packSize;
  }
  return qty;
}
window._legacySuggestedQtyPreWorkday = _legacySuggestedQtyPreWorkday;

// Impact audit for the calendar→workday fix in suggestedQty. Returns ONE
// string via .map(...).join('\n'). Every part whose oldQty != newQty
// (excluding kits and phasing-out returns of 0/0), sorted by absolute delta
// descending. Also runs a 1..200 round-trip sanity check on
// calendarDaysToWorkdays↔workdaysToCalendarDays anchored on TODAY, and
// picks one part whose (lt + safety + horizon) is not a multiple of 7 to
// verify the walker on a non-aligned window.
function _printQtyImpact() {
  const s = (DB.settings && Number(DB.settings.safetyDays)) || 0;
  const horizon = 30;
  const wpw = (typeof effectiveWorkdaysPerWeek === "function") ? effectiveWorkdaysPerWeek() : 5;
  // Round-trip sanity: 1..200. Report any n where wtc(ctw(n)) > n.
  const violations = [];
  for (let n = 1; n <= 200; n++) {
    const back = workdaysToCalendarDays(calendarDaysToWorkdays(n));
    if (back > n) violations.push(`n=${n} → ${back}`);
  }
  // Non-multiple-of-7 sample: pick the first part whose window is not %7==0.
  let sampleLine = "  non-multiple-of-7 window: (no candidate part found — all lt+s+h are 7-aligned)";
  for (const p of (DB.parts || [])) {
    if (!p || !p.pn) continue;
    const lt = leadTimeDays(p);
    const win = lt + s + horizon;
    if (win % 7 === 0) continue;
    const wd = calendarDaysToWorkdays(win);
    const startDow = TODAY.getDay(); // 0=Sun..6=Sat
    const startName = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"][startDow];
    sampleLine =
      `  non-multiple-of-7 window sample: pn=${p.pn} · ltWeeks=${p.ltWeeks||0} · window=${win} cal (from ${startName}) → workdays=${wd}`;
    break;
  }
  // Per-part impact.
  const rows = [];
  let sumOld = 0, sumNew = 0;
  for (const p of (DB.parts || [])) {
    if (!p || !p.pn) continue;
    if (typeof isKit === "function" && isKit(p.pn)) continue;
    let oldQty, newQty;
    try { oldQty = _legacySuggestedQtyPreWorkday(p); } catch (e) { oldQty = null; }
    try { newQty = suggestedQty(p); } catch (e) { newQty = null; }
    if (oldQty == null || newQty == null) continue;
    if (oldQty === newQty) continue;
    rows.push({
      pn: p.pn,
      supplier: p.supplier || "",
      daily: (Number(p.daily) || 0),
      leadDays: leadTimeDays(p),
      onHand: Number(p.onHand) || 0,
      onPO: (typeof openPOQty === "function") ? openPOQty(p.pn) : 0,
      oldQty, newQty,
      delta: newQty - oldQty,
    });
    sumOld += oldQty;
    sumNew += newQty;
  }
  rows.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  const columns = "pn | supplier | daily | leadDays | onHand | onPO | oldQty | newQty | delta";
  const sep = "-".repeat(columns.length);
  const header = `[qty-impact] safetyDays=${s} · horizon=${horizon} · workdaysPerWeek=${wpw}`;
  const roundTripLine = violations.length === 0
    ? `  round-trip 1..200 (wtc∘ctw ≤ n): OK, no violations`
    : `  round-trip 1..200: ${violations.length} violation(s) — ${violations.slice(0, 5).join(", ")}${violations.length > 5 ? " …" : ""}`;
  const summary = `(${rows.length} part(s) changed · total oldQty=${sumOld} · total newQty=${sumNew} · net delta=${sumNew - sumOld})`;
  const body = rows.map(r =>
    `${r.pn} | ${r.supplier} | ${r.daily} | ${r.leadDays} | ${r.onHand} | ${r.onPO} | ${r.oldQty} | ${r.newQty} | ${r.delta}`
  ).join("\n");
  return [header, roundTripLine, sampleLine, columns, sep, body, summary].join("\n");
}
window._printQtyImpact = _printQtyImpact;
window.calendarDaysToWorkdays = calendarDaysToWorkdays;

window.getSupplierCycle = getSupplierCycle;
window.nextCycleDates = nextCycleDates;
window.cycleLeadIn = cycleLeadIn;
window.cycleArrivalGap = cycleArrivalGap;
window.cycleSnapOrderBy = cycleSnapOrderBy;
window.cycleAwareSuggestedQty = cycleAwareSuggestedQty;
window.naturalOrderByForPart = naturalOrderByForPart;
window._printSupplierCycleAudit = _printSupplierCycleAudit;

// CYCLE-QTY COMPARE — for every part whose supplier resolves to a
// getSupplierCycle, print (pn | daily | onHand | onPO | suggestedQty |
// cycleAwareQty | delta). Sensourcing is the only configured supplier
// today; any others added later automatically appear. Returns ONE string.
function _printCycleQtyCompare() {
  const rows = [];
  let sumStd = 0, sumCyc = 0;
  for (const p of (DB.parts || [])) {
    if (!p || !p.pn) continue;
    const cyc = (typeof getSupplierCycle === "function") ? getSupplierCycle(p.supplier) : null;
    if (!cyc) continue;
    let sq = "err", cq = "err";
    try { sq = suggestedQty(p); } catch (e) { sq = "err"; }
    try { cq = cycleAwareSuggestedQty(p); } catch (e) { cq = "err"; }
    const delta = (typeof sq === "number" && typeof cq === "number") ? (cq - sq) : "-";
    if (typeof sq === "number") sumStd += sq;
    if (typeof cq === "number") sumCyc += cq;
    rows.push({
      pn: p.pn,
      supplier: p.supplier || "",
      daily: (Number(p.daily) || 0),
      onHand: Number(p.onHand) || 0,
      onPO: (typeof openPOQty === "function") ? openPOQty(p.pn) : 0,
      sq, cq, delta,
    });
  }
  rows.sort((a, b) => {
    const da = typeof a.delta === "number" ? Math.abs(a.delta) : -1;
    const db = typeof b.delta === "number" ? Math.abs(b.delta) : -1;
    return db - da;
  });
  const columns = "pn | daily | onHand | onPO | suggestedQty | cycleAwareQty | delta";
  const sep = "-".repeat(columns.length);
  const body = rows.map(r =>
    `${r.pn} | ${r.daily} | ${r.onHand} | ${r.onPO} | ${r.sq} | ${r.cq} | ${r.delta}`
  ).join("\n");
  const summary = `(${rows.length} cycled-supplier part(s) · total suggestedQty=${sumStd} · total cycleAwareQty=${sumCyc} · net delta=${sumCyc - sumStd})`;
  return [`[cycle-qty compare]`, columns, sep, body, summary].join("\n");
}
window._printCycleQtyCompare = _printCycleQtyCompare;

// DRAFT-QTY AUDIT — every item currently in DRAFT_ORDER, showing
// storedQty (persisted at add-time) vs currentCycleAwareQty (what a
// fresh add today would compute). qtySource is "cycle" / "standard" /
// "legacy" (last for pre-cyclewire items with no qtySource field).
// Returns ONE string.
function _printDraftQtyAudit() {
  const rows = [];
  const draft = (typeof DRAFT_ORDER !== "undefined") ? DRAFT_ORDER : [];
  let sumStored = 0, sumCurrent = 0, changedCount = 0;
  for (const item of draft) {
    if (!item || !item.pn) continue;
    const p = (DB.parts || []).find(x => x && x.pn === item.pn);
    if (!p) continue;
    let currentCq = "err";
    try {
      const forQty = { ...p, onPO: (typeof openPOQty === "function") ? openPOQty(p.pn) : 0, daily: p.daily };
      currentCq = (typeof cycleAwareSuggestedQty === "function")
        ? cycleAwareSuggestedQty(forQty)
        : (typeof suggestedQty === "function" ? suggestedQty(forQty) : 0);
    } catch (e) { currentCq = "err"; }
    const storedQty = Number(item.qty) || 0;
    const delta = typeof currentCq === "number" ? (currentCq - storedQty) : "-";
    const qtySource = item.qtySource || "legacy";
    if (typeof currentCq === "number") sumCurrent += currentCq;
    sumStored += storedQty;
    if (typeof delta === "number" && delta !== 0) changedCount++;
    rows.push({
      pn: item.pn,
      supplier: p.supplier || "",
      storedQty,
      currentCq,
      delta,
      qtySource,
      addedAt: item.addedAt || "(unset)",
    });
  }
  rows.sort((a, b) => {
    const da = typeof a.delta === "number" ? Math.abs(a.delta) : -1;
    const db = typeof b.delta === "number" ? Math.abs(b.delta) : -1;
    return db - da;
  });
  const columns = "pn | supplier | storedQty | currentCycleAwareQty | delta | qtySource | addedAt";
  const sep = "-".repeat(columns.length);
  const body = rows.map(r =>
    `${r.pn} | ${r.supplier} | ${r.storedQty} | ${r.currentCq} | ${r.delta} | ${r.qtySource} | ${r.addedAt}`
  ).join("\n");
  const summary = `(${rows.length} draft item(s) · ${changedCount} differ from current · total stored=${sumStored} · total currentCycleAware=${sumCurrent})`;
  return [`[draft-qty audit]`, columns, sep, body, summary].join("\n");
}
window._printDraftQtyAudit = _printDraftQtyAudit;

// QUEUE FLAG AUDIT — prints the RELEASE / NO PO decision the queue row
// renderer applies at js/07-page-orders.js, per part. Sensourcing scope
// only (getSupplierCycle non-null). Returns ONE string.
// Columns: pn | supplier | hasBlanket | blanketCount | openPOQty |
//   cutinDate | runoutDate | triggerDate | daysToTrigger | flag
// RELEASE is READ from the row's _blanketQueue (blanketReleaseDecision:
// cover-based, one window) -- this printer no longer recomputes it with
// its own min(cut-in, runout) / 21-day rule, which had drifted from the
// queue. NO PO stays row-local (needs a demand signal: cut-in or runout).
function _printQueueFlagAudit() {
  const iso = d => (d && d.toISOString) ? d.toISOString().slice(0, 10) : "-";
  const rows = [];
  let relCount = 0, noPoCount = 0;
  // One decision per part, read from partsWithStatus (cached), not recomputed here.
  const _bqByPn = new Map();
  for (const s of ((typeof partsWithStatus === "function") ? partsWithStatus() : [])) {
    if (s && s.pn) _bqByPn.set(s.pn, s._blanketQueue || null);
  }
  for (const p of (DB.parts || [])) {
    if (!p || !p.pn) continue;
    const cycle = (typeof getSupplierCycle === "function") ? getSupplierCycle(p.supplier) : null;
    if (!cycle) continue; // Sensourcing-only scope
    if (typeof isKit === "function" && isKit(p.pn)) continue;
    const blk = (typeof findOpenBlanketForPart === "function") ? findOpenBlanketForPart(p.pn) : null;
    const blanketCount = (typeof findOpenBlanketsForPart === "function")
      ? findOpenBlanketsForPart(p.pn).length : 0;
    const openPO = (typeof openPOQty === "function") ? openPOQty(p.pn) : 0;
    // Cut-in date (past or future).
    let cutinDate = null;
    if (p.transitionStartDate && typeof parseDateLocal === "function") {
      const parsed = parseDateLocal(p.transitionStartDate);
      if (parsed && !isNaN(parsed.getTime())) cutinDate = parsed;
    }
    // Runout: chain-aware first, then per-part daysOfCover.
    const chainInfo = (typeof getChainInfo === "function") ? getChainInfo(p.pn) : null;
    let runoutDate = null;
    if (chainInfo && chainInfo.chainRunoutDate) {
      runoutDate = chainInfo.chainRunoutDate;
    } else {
      const stat = (typeof partStatus === "function") ? partStatus(p) : null;
      if (stat && Number.isFinite(stat.daysOfCover) && stat.daysOfCover !== Infinity) {
        runoutDate = addDays(TODAY, stat.daysOfCover);
      }
    }
    // RELEASE: the one decision (blanketReleaseDecision via partsWithStatus).
    // Its need-by / daysToTrigger are the numbers the queue shows.
    const _bq = _bqByPn.get(p.pn) || null;
    const _isRelease = !!(_bq && _bq.kind === "release");
    // NO PO: row-local demand signal, as in js/07 -- a Sensourcing part
    // with no runout and no cut-in has nothing to be late for.
    const signalDate = cutinDate || runoutDate;
    const triggerDate = _isRelease ? (_bq.triggerDate || signalDate) : signalDate;
    const daysToTrigger = _isRelease && Number.isFinite(_bq.daysToTrigger)
      ? _bq.daysToTrigger
      : (triggerDate ? Math.round((triggerDate.getTime() - TODAY.getTime()) / DAY_MS) : null);
    let flag = "none";
    if (_isRelease) flag = "RELEASE";
    else if (!blk && openPO === 0 && signalDate) flag = "NO PO";
    if (flag === "RELEASE") relCount++;
    else if (flag === "NO PO") noPoCount++;
    rows.push({
      pn: p.pn,
      supplier: p.supplier || "",
      hasBlanket: !!blk,
      blanketCount,
      openPOQty: openPO,
      cutinDate: iso(cutinDate),
      runoutDate: iso(runoutDate),
      triggerDate: iso(triggerDate),
      daysToTrigger: daysToTrigger == null ? "-" : daysToTrigger,
      flag,
    });
  }
  rows.sort((a, b) => {
    const rank = f => f === "RELEASE" ? 0 : f === "NO PO" ? 1 : 2;
    const dr = rank(a.flag) - rank(b.flag);
    if (dr !== 0) return dr;
    const at = a.daysToTrigger === "-" ? 9999 : a.daysToTrigger;
    const bt = b.daysToTrigger === "-" ? 9999 : b.daysToTrigger;
    return at - bt;
  });
  const columns = "pn | supplier | hasBlanket | blanketCount | openPOQty | cutinDate | runoutDate | triggerDate | daysToTrigger | flag";
  const sep = "-".repeat(columns.length);
  const body = rows.map(r =>
    `${r.pn} | ${r.supplier} | ${r.hasBlanket} | ${r.blanketCount} | ${r.openPOQty} | ${r.cutinDate} | ${r.runoutDate} | ${r.triggerDate} | ${r.daysToTrigger} | ${r.flag}`
  ).join("\n");
  const summary = `(${rows.length} cycled-supplier part(s) · RELEASE=${relCount} · NO PO=${noPoCount} · none=${rows.length - relCount - noPoCount})`;
  return [`[queue-flag audit]`, columns, sep, body, summary].join("\n");
}
window._printQueueFlagAudit = _printQueueFlagAudit;

// CHAIN REORDER-BY AUDIT -- before/after for every live chain successor.
// "before" = the old unconditional min(byRunout, byCutin); "after" = the
// coverage-aware rule (chainReorderByFromBasis). Prints every successor
// with the numbers that justify its row, then only the rows whose status
// or admission changed. Read-only; console only.
function _printChainReorderByAudit() {
  const stats = (typeof partsWithStatus === "function") ? partsWithStatus() : [];
  const queued = new Set(((typeof queueParts === "function") ? queueParts("base_bom") : []).map(p => p && p.pn));
  const rows = [];
  for (const p of stats) {
    const ci = p && p._chainInfo;
    if (!ci || !p._isChainFinal) continue;
    const d = ci.chainStatusDetail || {};
    const lead = Number(d.leadDays) || 0, safety = Math.max(0, (Number(d.reorderBy) || 0) - lead), warnDays = Number(d.warnDays) || 14;
    const c1 = ci.byCutinDays !== Infinity || ci.coveredThroughCutin === true;   // C1 applied when a cut-in candidate existed
    const oldByCutin = (c1 && Number.isFinite(ci.cutinFromToday)) ? ci.cutinFromToday - lead - safety : Infinity;
    const oldDays = Math.min(ci.byRunoutDays, oldByCutin);
    const oldStatus = oldDays === Infinity ? "ok" : oldDays <= 0 ? "critical" : oldDays <= warnDays ? "warning" : "ok";
    const newStatus = ci.chainStatus;
    const oldAdmit = (oldStatus === "critical" || oldStatus === "warning") && !p._brokenHandoff;
    const newAdmit = queued.has(p.pn);
    rows.push({
      pn: p.pn, supplier: p.supplier || "-",
      chainRunoutDays: ci.chainRunoutDays === Infinity ? "∞" : ci.chainRunoutDays,
      cutinFromToday: ci.cutinFromToday == null ? "-" : ci.cutinFromToday,
      coveredThroughCutin: ci.coveredThroughCutin == null ? "-" : ci.coveredThroughCutin,
      byRunout: ci.byRunoutDays === Infinity ? "∞" : ci.byRunoutDays,
      byCutin_old: oldByCutin === Infinity ? "∞" : oldByCutin,
      reorderBy_before: oldDays === Infinity ? "∞" : oldDays,
      reorderBy_after: ci.chainReorderByDays === Infinity ? "∞" : ci.chainReorderByDays,
      anchor: ci.chainReorderByAnchor,
      status_before: oldStatus, status_after: newStatus,
      admitted_before: oldAdmit, admitted_after: newAdmit,
      brokenHandoff: !!p._brokenHandoff,
      changed: (oldStatus !== newStatus || oldAdmit !== newAdmit) ? "CHANGED" : "",
    });
  }
  console.info(`[chain-reorder-by] ${rows.length} chain successor(s); rule: cut-in anchor applies only when the chain does not run past cut-in`);
  if (rows.length) console.table(rows);
  const changed = rows.filter(r => r.changed);
  console.info(`[chain-reorder-by] ${changed.length} row(s) change status or admission:`);
  if (changed.length) console.table(changed.map(r => ({ pn: r.pn, chainRunoutDays: r.chainRunoutDays, cutinFromToday: r.cutinFromToday, reorderBy_before: r.reorderBy_before, reorderBy_after: r.reorderBy_after, status: `${r.status_before} -> ${r.status_after}`, admitted: `${r.admitted_before} -> ${r.admitted_after}` })));
  return rows;
}
window._printChainReorderByAudit = _printChainReorderByAudit;

// MISSING-CUTIN AUDIT — every part that is a chain successor (some other
// part points at it via supersededBy AND that predecessor has phasingOut
// truthy) BUT has no valid transitionStartDate. These are the parts most
// likely to have lost a cutin to the drawer save bug — a chain
// successor needs a cutin to gate the hard-cutin math; without one, the
// chain falls back to the pre-fix combined runout. Returns ONE string.
function _printMissingCutins() {
  const rows = [];
  const partsByPn = new Map(_allParts().map(p => [p && p.pn, p]));
  for (const p of (DB.parts || [])) {
    if (!p || !p.pn) continue;
    // Find any predecessor pointing at THIS part via supersededBy AND
    // phasingOut truthy — matches the getChainInfo transitioning-chain
    // gate (line 1246, `!!m.phasingOut`).
    let phasingPred = null;
    for (const other of (DB.parts || [])) {
      if (!other || !other.supersededBy) continue;
      if (String(other.supersededBy).trim() !== p.pn) continue;
      if (!other.phasingOut) continue;
      phasingPred = other;
      break;
    }
    if (!phasingPred) continue;
    // Does this successor have a valid transitionStartDate?
    let hasValid = false;
    if (p.transitionStartDate && typeof parseDateLocal === "function") {
      const parsed = parseDateLocal(p.transitionStartDate);
      hasValid = !!(parsed && !isNaN(parsed.getTime()));
    }
    if (hasValid) continue;
    // Anchor for reporting — walk back via supersessionLineage if available.
    const chainInfo = (typeof getChainInfo === "function") ? getChainInfo(p.pn) : null;
    rows.push({
      pn: p.pn,
      desc: (p.desc || "").slice(0, 40),
      supplier: p.supplier || "",
      transitionStartDate: JSON.stringify(p.transitionStartDate),
      inChain: !!chainInfo,
      chainAnchor: chainInfo ? chainInfo.anchorPn : phasingPred.pn,
      phasingOut: !!p.phasingOut,
    });
  }
  rows.sort((a, b) => String(a.pn).localeCompare(String(b.pn)));
  const columns = "pn | desc | supplier | transitionStartDate | inChain | chainAnchor | phasingOut";
  const sep = "-".repeat(columns.length);
  const body = rows.map(r =>
    `${r.pn} | ${r.desc} | ${r.supplier} | ${r.transitionStartDate} | ${r.inChain} | ${r.chainAnchor} | ${r.phasingOut}`
  ).join("\n");
  const summary = `(${rows.length} chain successor(s) missing a valid transitionStartDate)`;
  return [`[missing-cutin audit]`, columns, sep, body, summary].join("\n");
}
window._printMissingCutins = _printMissingCutins;

// QUEUE-vs-CYCLE audit — every queued part's OLD (standard suggestedQty)
// vs NEW (cycleAwareSuggestedQty, now the writer of _suggestedQty).
// Cycled parts should show a delta; non-cycled parts should show delta=0
// (byte-identical delegation). Returns ONE string via .map(...).join('\n').
function _printQueueVsCycle() {
  const rows = [];
  let sumOld = 0, sumNew = 0, cycledCount = 0;
  const stats = (typeof queueParts === "function") ? queueParts() : [];
  for (const p of stats) {
    if (!p || !p.pn) continue;
    const cyc = (typeof getSupplierCycle === "function") ? getSupplierCycle(p.supplier) : null;
    const isCycled = !!cyc;
    // Compute OLD (standard) inline via suggestedQty — the pre-swap writer.
    // Same onPO the row already carries so both values operate on the same
    // supply picture. `newQty` = p._suggestedQty, which is now cycle-aware
    // (Option-A writer swap).
    const onPO = Number(p.onPO) || 0;
    let oldQty = "err", newQty = "err";
    try { oldQty = (typeof suggestedQty === "function") ? suggestedQty(p, onPO) : 0; } catch (e) { oldQty = "err"; }
    try { newQty = Number(p._suggestedQty) || 0; } catch (e) { newQty = "err"; }
    if (typeof oldQty === "number") sumOld += oldQty;
    if (typeof newQty === "number") sumNew += newQty;
    if (isCycled) cycledCount++;
    rows.push({
      pn: p.pn,
      supplier: p.supplier || "",
      oldSuggestedQty: oldQty,
      newSuggestedQty: newQty,
      isCycled,
    });
  }
  // Sort: cycled first (largest positive delta first), then non-cycled by pn.
  rows.sort((a, b) => {
    if (a.isCycled !== b.isCycled) return a.isCycled ? -1 : 1;
    if (a.isCycled) {
      const da = (typeof a.newSuggestedQty === "number" && typeof a.oldSuggestedQty === "number")
        ? Math.abs(a.newSuggestedQty - a.oldSuggestedQty) : -1;
      const db = (typeof b.newSuggestedQty === "number" && typeof b.oldSuggestedQty === "number")
        ? Math.abs(b.newSuggestedQty - b.oldSuggestedQty) : -1;
      return db - da;
    }
    return String(a.pn).localeCompare(String(b.pn));
  });
  const columns = "pn | supplier | oldSuggestedQty | newSuggestedQty | isCycled";
  const sep = "-".repeat(columns.length);
  const body = rows.map(r =>
    `${r.pn} | ${r.supplier} | ${r.oldSuggestedQty} | ${r.newSuggestedQty} | ${r.isCycled}`
  ).join("\n");
  const nonCycledDrift = rows.filter(r => !r.isCycled && typeof r.oldSuggestedQty === "number" && typeof r.newSuggestedQty === "number" && r.oldSuggestedQty !== r.newSuggestedQty).length;
  const summary = `(${rows.length} queued part(s) · ${cycledCount} cycled · sum old=${sumOld} new=${sumNew} · non-cycled parts with drift=${nonCycledDrift} [must be 0])`;
  return [`[queue-vs-cycle qty]`, columns, sep, body, summary].join("\n");
}
window._printQueueVsCycle = _printQueueVsCycle;

// PRE-LAUNCH ROLLUP audit — reads the side channel that
// computeCoverageGaps stashes on window._preLaunchRollupActions. Triggers
// a fresh aggregator run (computeCoverageGaps) to guarantee the side
// channel matches the current DB state. Returns ONE string.
// Columns: suppressedPn | demandMember | overduePoNum | daysPastDue | action
// where action ∈ { merged, synthesized, "skipped: not in a chain",
// "skipped: no demand-carrying predecessor", "no overdue lines" }.
function _printPreLaunchRollup() {
  if (typeof computeCoverageGaps === "function") {
    try { computeCoverageGaps(); } catch (e) { /* ignore — audit still prints last */ }
  }
  const actions = (typeof window !== "undefined" && Array.isArray(window._preLaunchRollupActions))
    ? window._preLaunchRollupActions : [];
  actions.sort((a, b) => {
    // Merged / synthesized first (real routing), then skipped, then no-overdue.
    const rank = a => a.action === "merged" ? 0
      : a.action === "synthesized" ? 1
      : String(a.action).startsWith("skipped") ? 2
      : 3;
    const dr = rank(a) - rank(b);
    if (dr !== 0) return dr;
    return String(a.suppressedPn || "").localeCompare(String(b.suppressedPn || ""));
  });
  const columns = "suppressedPn | demandMember | overduePoNum | daysPastDue | action";
  const sep = "-".repeat(columns.length);
  const body = actions.map(a =>
    `${a.suppressedPn} | ${a.demandMember} | ${a.overduePoNum} | ${a.daysPastDue} | ${a.action}`
  ).join("\n");
  const merged = actions.filter(a => a.action === "merged").length;
  const synthesized = actions.filter(a => a.action === "synthesized").length;
  const skipped = actions.filter(a => String(a.action).startsWith("skipped")).length;
  const noOverdue = actions.filter(a => a.action === "no overdue lines").length;
  const summary = `(${actions.length} pre-launch part(s) processed · merged=${merged} · synthesized=${synthesized} · skipped=${skipped} · no-overdue=${noOverdue})`;
  return [`[pre-launch rollup]`, columns, sep, body, summary].join("\n");
}
window._printPreLaunchRollup = _printPreLaunchRollup;

// Most recent PO line for this SKU. "Latest" = newest PO createdDate that is
// NOT in the future (guards the known future-dated createdDate typos); if all
// candidates are future/invalid, fall back to newest regardless.
function lastPOPrice(pn) {
  if (!pn || !Array.isArray(DB.pos)) return null;
  const cands = [];
  for (const po of DB.pos) {
    for (const ln of (po.lines || [])) {
      if (ln.pn !== pn) continue;
      const d = po.createdDate ? new Date(po.createdDate) : null;
      cands.push({ cost: ln.cost || 0, qty: ln.qty || 0, date: d, poNum: po.num || po.id });
    }
  }
  if (!cands.length) return null;
  const notFuture = cands.filter(c => c.date && !isNaN(c.date) && c.date <= TODAY);
  const pool = notFuture.length ? notFuture : cands;
  pool.sort((a, b) => (b.date ? b.date.getTime() : 0) - (a.date ? a.date.getTime() : 0));
  return pool[0]; // { cost, qty, date, poNum }
}

// Every vendor that has ever supplied `pn`, from PO history in DB.pos.
// Mirrors lastPOPrice's walk (all PO statuses — received/closed included
// via the sync's additive retention; per-supplier future-date guard so a
// typo-dated PO doesn't crown a vendor's "last cost" with a future date).
// Returns [{ supplier, lastCost, lastDate, poNum, orderCount }] sorted
// most-recent-first. Empty array when no PO history exists for the pn.
//
// Consumers: draft-order supplier input (per-part datalist + cost-lookup
// on pick). Nothing else in the app reads this today. Never writes.
function suppliersForPart(pn) {
  if (!pn || !Array.isArray(DB.pos)) return [];
  const groups = new Map();  // supplier → [{cost, qty, date, poNum, status}]
  for (const po of DB.pos) {
    const supplier = String(po.supplier || "").trim();
    if (!supplier) continue;
    for (const ln of (po.lines || [])) {
      if (String(ln.pn || "").trim() !== pn) continue;
      const d = po.createdDate ? new Date(po.createdDate) : null;
      if (!groups.has(supplier)) groups.set(supplier, []);
      groups.get(supplier).push({
        cost: Number(ln.cost) || 0,
        qty: Number(ln.qty) || 0,
        date: d,
        poNum: po.num || po.id,
        status: po.status || ln.status || "",
      });
    }
  }
  const results = [];
  for (const [supplier, cands] of groups.entries()) {
    // Per-supplier future-date guard: prefer non-future dates when any exist,
    // fall back to newest regardless when every candidate is future/invalid.
    const notFuture = cands.filter(c => c.date && !isNaN(c.date) && c.date <= TODAY);
    const pool = notFuture.length ? notFuture : cands;
    pool.sort((a, b) => (b.date ? b.date.getTime() : 0) - (a.date ? a.date.getTime() : 0));
    const latest = pool[0];
    results.push({
      supplier,
      lastCost: latest.cost,
      lastDate: latest.date,
      poNum: latest.poNum,
      orderCount: cands.length,
    });
  }
  results.sort((a, b) => (b.lastDate ? b.lastDate.getTime() : 0) - (a.lastDate ? a.lastDate.getTime() : 0));
  return results;
}

// Unit cost decision for SUGGESTED-ORDER pricing. Returns a full provenance
// record so the part drawer can show *which* side won and why. Two pricing
// sources compete:
//   • the manual cost in part.cost, stamped at edit time as part.costUpdatedAt
//   • the last PO line's unit cost (lastPOPrice(pn)), dated by PO createdDate
//
// Rule: NEWER WINS. Tie → manual (the user edited it just now, give them the
// benefit). If manual lacks a costUpdatedAt (legacy / never edited since this
// feature shipped), fall back to the prior behavior — last PO wins — so old
// parts keep pricing from purchase history until someone re-saves them.
//
// Returns { cost, source, date, poNum }:
//   source = "manual" | "po" | "none"
//   date   = Date | null   (the winning side's stamp, for the UI tag line)
//   poNum  = string | null (only populated when source === "po")
//
// On-hand inventory valuation and the inventory-value KPI still read raw
// part.cost — only the suggested-order math reaches through this.
function orderUnitCostSource(part) {
  const manualCost = Number(part?.cost) || 0;
  const manualDateRaw = part?.costUpdatedAt || null;
  const manualDate = manualDateRaw ? new Date(manualDateRaw) : null;
  const manualValid = !!manualDate && !isNaN(manualDate);

  const lp = lastPOPrice(part?.pn);
  const poCost = (lp && lp.cost > 0) ? lp.cost : 0;
  const poDate = (lp && lp.date && !isNaN(lp.date)) ? lp.date : null;

  // Both sides usable AND we have a manual edit date → compare recency.
  if (poCost > 0 && manualCost > 0 && manualValid && poDate) {
    if (manualDate.getTime() >= poDate.getTime()) {
      return { cost: manualCost, source: "manual", date: manualDate, poNum: null };
    }
    return { cost: poCost, source: "po", date: poDate, poNum: lp.poNum || null };
  }
  // Either no manual edit date or one side is zero — last-PO-wins fallback.
  if (poCost > 0) {
    return { cost: poCost, source: "po", date: poDate, poNum: lp.poNum || null };
  }
  if (manualCost > 0) {
    return { cost: manualCost, source: "manual", date: manualValid ? manualDate : null, poNum: null };
  }
  return { cost: 0, source: "none", date: null, poNum: null };
}

function orderUnitCost(part) {
  return orderUnitCostSource(part).cost;
}

// True when there's no usable purchase price (no PO history AND no stored
// cost). Mostly kit/FG SKUs that are built, not bought. Used to keep these
// out of suggested-value rollups and to flag them visually.
function hasNoOrderCost(part) {
  return orderUnitCost(part) <= 0;
}

// Snapshot all parts with computed status — heavy compute, cache?
let _statusCache = null;
let _statusCacheVer = 0;
function bumpStatusCache() { _statusCacheVer++; _statusCache = null; }

// PARTS OVERRIDE -- v-backup-buy.
//
// The Backup Buy Queue runs the EXACT reorder math against shadow parts
// (clones with onHand := modeled on-hand). Every helper that used to
// read DB.parts internally now reads _allParts(), which returns DB.parts
// unless an override is set. With no override every existing caller is
// byte-identical. The override is set only for the synchronous span of
// partsWithStatus({ parts }) / getChainInfo(pn, parts) and restored in a
// finally, so no async work can observe it and nothing persists.
//
// Helpers switched to _allParts(): supersessionChain, supersessionLineage,
// chainSequentialView, chainDisplayDailySource, getChainInfo (map + pred
// lookup), chainActiveMemberInfo, evaluateChainHandoff, partsWithStatus,
// and the _printMissingCutins diagnostic (same string, harmless).
let _partsOverride = null;
function _allParts() { return _partsOverride || DB.parts || []; }

// Supplier mute — independent from itemType="do_not_order". A muted
// supplier's parts keep their TRUE computed status in _rawStatus, but their
// public-facing status is forced to "ok" so they fall out of every alert
// filter (header counts, dashboard tiles, queues, suggested-order $).
// Supplier-facing surfaces should read (p._rawStatus || p.status) instead.
//
// Comparison uses supplierKey() (js/02-utils.js) on BOTH sides so muting
// "FASTENAL COMPANY" also mutes parts/POs whose supplier field arrives
// from Acumatica as "Fastenal" or "Fastenal, Inc." The stored list keeps
// the ORIGINAL name as entered — normalization is compare-time only, so
// the Suppliers settings surface can still show the user what they typed.
function isSupplierMuted(name) {
  if (!name) return false;
  const list = (DB.settings && DB.settings.mutedSuppliers) || [];
  const k = supplierKey(name);
  if (!k) return false;
  return list.some(s => supplierKey(s) === k);
}

function toggleSupplierMute(name) {
  if (!name) return;
  if (!Array.isArray(DB.settings.mutedSuppliers)) DB.settings.mutedSuppliers = [];
  const list = DB.settings.mutedSuppliers;
  // Matching uses supplierKey() on BOTH sides so an unmute click on
  // "Fastenal" correctly targets a previously-stored "FASTENAL COMPANY"
  // (or any other spelling that folds to the same key). Without this,
  // the raw case-insensitive compare would miss and the else-branch
  // below would APPEND a duplicate — leaving the supplier permanently
  // muted with a dead unmute button.
  //
  // Unmute uses filter() (not splice-at-first-match) so a pre-existing
  // duplicated state — e.g. ["FASTENAL COMPANY", "Fastenal"] from a
  // pre-fix era where the buggy toggle appended variants — fully
  // clears in one click. One user intent = one operation, regardless
  // of how many equivalent entries were sitting in the list.
  //
  // On ADD, we still push the ORIGINAL `name` as entered so the stored
  // list reflects what the user typed; normalization is compare-time
  // only. Same rule isSupplierMuted follows.
  const targetKey = supplierKey(name);
  const wasMuted = list.some(s => supplierKey(s) === targetKey);
  if (wasMuted) {
    // In-place: strip every matching entry so any consumer holding the
    // array reference stays valid. Mutation invariant matches the rest
    // of DB.settings.* — assign length + push, never reassign.
    const kept = list.filter(s => supplierKey(s) !== targetKey);
    list.length = 0;
    for (const s of kept) list.push(s);
  } else {
    list.push(name);
  }
  saveDB();
  bumpStatusCache();
  logAudit("settings", `${wasMuted ? "Unmuted" : "Muted"} supplier alerts: ${name}`, { supplier: name });
  openSupplierDetail(name); // re-render drawer in new state
  refresh();                // re-render underlying page
}

/* ============================================================
   BLANKET-SUPPLIER QUEUE ADMISSION — v-blanket-queue

   Sensourcing (and any future BLANKET_SUPPLIER_TOKENS supplier)
   runs on a standing blanket: you don't cut a discrete PO, you
   release against the authorization when it's time. Normal
   reorder rules therefore ask the wrong question for these parts
   — "order N" when the operational answer is "release N", or
   nothing at all when the blanket already covers it.

   Three-way rule, evaluated per part:

     1. NO ACTIVE BLANKET  → ADMIT as an ordinary buy.
        Normal reorder rules still decide WHETHER it's due; this
        branch only changes the wording to "Order N from
        <supplier>".

     2. ACTIVE BLANKET + RELEASE TRIGGER → ADMIT as a release.
        Fires on whichever comes first:
          (a) blanket authorization ages out within
              BLANKET_RELEASE_WINDOW_DAYS, or
          (b) the part's projected runout -- ctx.daysOfCover, which
              is already chain-aware (chainRunoutDays ?? daysOfCover)
              and for an unstocked successor lands at cut-in --
              falls within the same window. One cover-based rule;
              there is no separate transition-date branch.
        Action: "Release N against blanket <PO> — need by <date>".

     3. ACTIVE BLANKET, NEITHER TRIGGER → SILENT.
        This is the branch that SUPPRESSES rows the old rules
        admitted: a Sensourcing part 50-77 days from runout reads
        "warning" under partStatus (reorderBy = LT 56 + safety 7,
        + 14 warn) but needs no action yet, because the release
        is a short-lead pull, not a lead-time buy.

   (a) reads ln.blanketExpires — the authorization end date — NOT
   ln.expectedDate. The ticket wrote "expected date" but its stated
   rationale is "authorization aging out; cut a fresh release or
   renew", which is the expiry. expectedDate is the next scheduled
   receipt against the blanket and would fire constantly. Falls
   back to expectedDate only when no expiry is recorded.

   Read-only. Never writes to parts or POs.
   ============================================================ */
const BLANKET_RELEASE_WINDOW_DAYS = 50;
function blanketReleaseDecision(part, ctx) {
  ctx = ctx || {};
  if (!part || !part.pn) return null;
  if (typeof isBlanketSupplierPart !== "function" || !isBlanketSupplierPart(part)) return null;
  const blk = (typeof findOpenBlanketForPart === "function") ? findOpenBlanketForPart(part.pn) : null;
  const supplierName = String(part.supplier || part.vendor || part.vendorName || "Sensourcing").trim();
  const qty = Number.isFinite(Number(ctx.suggestedQty))
    ? Math.max(0, Math.round(Number(ctx.suggestedQty)))
    : (typeof cycleAwareSuggestedQty === "function"
        ? Math.max(0, Math.round(Number(cycleAwareSuggestedQty(part, Number(ctx.onPO) || 0)) || 0))
        : 0);

  // 1. No active blanket → ordinary buy; normal rules gate admission.
  if (!blk) {
    return {
      isBlanketSupplier: true, hasActiveBlanket: false, blanket: null,
      kind: "order", admitOverride: null, supplier: supplierName, qty,
      triggerDate: null, daysToTrigger: null, triggerReason: null,
      // Same basis fields as the blanket branches so the audit print
      // shows one uniform population.
      cover: Number.isFinite(Number(ctx.daysOfCover)) ? Math.round(Number(ctx.daysOfCover)) : null,
      daysToExpiry: null,
      action: `Order ${qty} from ${supplierName}`,
    };
  }

  // 2/3. Active blanket → release trigger, else silent.
  const ln = blk.line || {};
  const expiryRaw = ln.blanketExpires || ln.expectedDate || null;
  let expiryDate = null;
  if (expiryRaw && typeof parseDateLocal === "function") {
    const d = parseDateLocal(expiryRaw);
    if (d && !isNaN(d.getTime())) expiryDate = d;
  }
  const daysToExpiry = expiryDate
    ? Math.round((expiryDate.getTime() - TODAY.getTime()) / DAY_MS) : null;

  // (b) ONE cover-based rule. ctx.daysOfCover is already chain-aware
  // (chainRunoutDays ?? status.daysOfCover), and for an unstocked
  // successor that cover lands exactly at cut-in -- so the old
  // "substitute transitionStartDate" branch could only ever fire EARLY,
  // never usefully. Live noise case: JP00021, chain cover 171d, cut-in
  // ~6 weeks out, admitted at 47d via the transition branch. Deleted.
  // No finite cover inside the horizon = no need date = does not fire.
  const cover = Number(ctx.daysOfCover);
  const needDate = (Number.isFinite(cover) && typeof addDays === "function") ? addDays(TODAY, cover) : null;
  const daysToNeed = needDate ? Math.round(cover) : null;

  const expiryFires = daysToExpiry !== null && daysToExpiry <= BLANKET_RELEASE_WINDOW_DAYS;
  const needFires = daysToNeed !== null && daysToNeed <= BLANKET_RELEASE_WINDOW_DAYS;

  // Every branch below carries the two numbers the decision was made
  // from, so the audit can assert the inverse (a part inside the window
  // MUST be admitted) and the operator print can show the population.
  const basis = { cover: Number.isFinite(cover) ? Math.round(cover) : null, daysToExpiry };

  if (!expiryFires && !needFires) {
    return {
      isBlanketSupplier: true, hasActiveBlanket: true, blanket: blk,
      kind: "silent", admitOverride: false, supplier: supplierName, qty,
      triggerDate: null, daysToTrigger: null, triggerReason: null,
      blanketPo: blk.po ? blk.po.num : null, blanketOpen: blk.open,
      ...basis,
      action: "",
      why: `blanket ${blk.po ? blk.po.num : "?"} covers it — ${daysToExpiry === null ? "no expiry recorded" : daysToExpiry + "d to expiry"}, ${daysToNeed === null ? "no runout in horizon" : daysToNeed + "d to need"}; both beyond the ${BLANKET_RELEASE_WINDOW_DAYS}d window`,
    };
  }

  // Whichever fires first is the need-by date the buyer works to.
  let triggerDate = null, daysToTrigger = null, triggerReason = null;
  const pick = (d, n, why) => {
    if (d === null || n === null) return;
    if (triggerDate === null || n < daysToTrigger) { triggerDate = d; daysToTrigger = n; triggerReason = why; }
  };
  if (expiryFires) pick(expiryDate, daysToExpiry, "blanket authorization expires");
  if (needFires) pick(needDate, daysToNeed, "projected runout");

  const poNum = blk.po ? blk.po.num : "?";
  const dateTxt = (typeof fmtDate === "function" && triggerDate) ? fmtDate(triggerDate) : "?";
  return {
    isBlanketSupplier: true, hasActiveBlanket: true, blanket: blk,
    kind: "release", admitOverride: true, supplier: supplierName, qty,
    triggerDate, daysToTrigger, triggerReason,
    blanketPo: poNum, blanketOpen: blk.open,
    ...basis,
    action: `Release ${qty} against blanket ${poNum} — need by ${dateTxt}`,
  };
}

// opts.parts (OPTIONAL): run the whole status pipeline against a shadow
// parts array instead of DB.parts. Bypasses the live cache in both
// directions -- the live cache is neither read nor overwritten -- and the
// override is restored in finally. With no opts every caller is
// byte-identical. Used by the Backup Buy Queue.
/* ------------------------------------------------------------------
   v-frame-queue: Base BOM Queue admission for the six Mor-Ryde frames
   (FRAME_PNS, js/25). The frame schedule decides what Mor-Ryde ships,
   so lead-time / days-of-cover math must never put a frame in the
   queue. A frame is admitted ONLY when open POs do not cover what is
   scheduled inside the lock window (current Monday .. Monday +
   LOCK_HORIZON_DAYS):
     required = sum of the frame's scheduled qty per in-window week,
                read from the mirror (DB.frameSchedule.weeks[iso].qty;
                a qtyOverride for the cell replaces it). Closed weeks
                (0 workdays) contribute 0. Current week only:
                max(0, scheduled - receivedSinceMonday), never
                subtracting more than this week's own scheduled qty
                (Mor-Ryde ships early and late, so this week's receipts
                can belong to earlier weeks).
     covered  = open qty on NORMAL lines (Open AND On Hold), via the
                planner's isLineOpen gate (blanket lines excluded,
                PO dates ignored). Acumatica's openQty when present,
                else qty - qtyReceived.
     short    = required - covered. > 0 -> admit, status critical,
                suggested = short rounded UP to a pack of 3.
                <= 0 -> never in the queue.
   Mirror not loaded -> frames are not admitted at all (no fallback
   to days-of-cover). Read-only: never writes the mirror, DB.pos or
   DB.poReceipts. Console audit: _printFrameQueue().
   ------------------------------------------------------------------ */
const _FRAME_QUEUE_PNS_FALLBACK = ["UT101001", "UT101002", "UT101003", "UT101004", "UT101005", "UT101006"];
const _FRAME_QUEUE_PACK = 3;
function _frameQueuePns() {
  return (typeof FRAME_PNS !== "undefined" && Array.isArray(FRAME_PNS) && FRAME_PNS.length) ? FRAME_PNS : _FRAME_QUEUE_PNS_FALLBACK;
}
function isFrameQueuePn(pn) {
  return _frameQueuePns().indexOf(pn) >= 0;
}
function _frameQueueLocalIso(d) {
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}
// Lock window as ISO Mondays: current Monday .. current Monday + LOCK_HORIZON_DAYS.
function _frameQueueWindow() {
  const lockDays = (typeof LOCK_HORIZON_DAYS === "number" && Number.isFinite(LOCK_HORIZON_DAYS)) ? LOCK_HORIZON_DAYS : 42;
  const mon = new Date(TODAY);
  mon.setHours(0, 0, 0, 0);
  mon.setDate(mon.getDate() - ((mon.getDay() + 6) % 7));
  const end = new Date(mon);
  end.setDate(end.getDate() + lockDays);
  return { curMondayIso: _frameQueueLocalIso(mon), horizonEndIso: _frameQueueLocalIso(end) };
}
// The frame-schedule mirror, or null when it has not loaded this session.
function _frameQueueMirror() {
  const fs = (typeof DB !== "undefined" && DB) ? DB.frameSchedule : null;
  if (!fs || !fs.loaded || !(fs.weeks instanceof Map)) return null;
  return fs;
}
function _frameQueueWeekIsClosed(iso) {
  return typeof _fsWorkdaysFor === "function" && _fsWorkdaysFor(iso) === 0;
}
// Effective scheduled qty of one frame in one mirror week.
function _frameQueueWeekQty(wk, pn) {
  if (!wk) return 0;
  if (wk.qtyOverride && typeof wk.qtyOverride === "object" && Object.prototype.hasOwnProperty.call(wk.qtyOverride, pn)) {
    return Math.max(0, Math.floor(Number(wk.qtyOverride[pn]) || 0));
  }
  return Math.max(0, Math.round(Number(wk.qty && wk.qty[pn]) || 0));
}
// Receipts of one frame dated on/after isoFrom (DB.poReceipts, populated
// by the daily PO-receipts sync; receiptDate is YYYY-MM-DD).
function _frameQueueReceivedSince(pn, isoFrom) {
  const recs = (typeof DB !== "undefined" && DB && Array.isArray(DB.poReceipts)) ? DB.poReceipts : [];
  let total = 0;
  for (const rec of recs) {
    if (!rec || rec.pn !== pn) continue;
    const d = String(rec.receiptDate || "").slice(0, 10);
    if (!d || d < isoFrom) continue;
    total += Math.max(0, Number(rec.qty) || 0);
  }
  return total;
}
// Covered = open qty on normal lines. `lines` is the part's
// _buildOpenPOLineIndex slice (already isLineOpen-gated, so blanket
// and closed lines are gone); On Hold is split out for the audit.
function _frameQueueCovered(pn, lines) {
  let coveredOpen = 0, coveredOnHold = 0;
  const detail = [];
  for (const e of (lines || [])) {
    const ln = e && e.ln, po = e && e.po;
    if (!ln || isBlanketLine(ln)) continue;
    const q = (ln.openQty !== undefined && ln.openQty !== null && Number.isFinite(Number(ln.openQty)))
      ? Math.max(0, Number(ln.openQty)) : (Number(e.remaining) || 0);
    if (q <= 0) continue;
    const onHold = String((po && po.acumStatus) || "").trim() === "On Hold"
                || String(ln.acumStatus || "").trim() === "On Hold";
    if (onHold) coveredOnHold += q; else coveredOpen += q;
    detail.push({ po: (po && po.num) || "", qty: q, onHold });
  }
  return { coveredOpen, coveredOnHold, covered: coveredOpen + coveredOnHold, lines: detail };
}
function _frameQueueFmtWeek(iso) {
  const d = iso && typeof parseDateLocal === "function" ? parseDateLocal(iso) : null;
  if (!d || isNaN(d.getTime())) return iso || "";
  return (d.getMonth() + 1) + "/" + d.getDate() + "/" + d.getFullYear();
}
// The decision. Null for non-frame parts.
function frameQueueDecision(p, lines, opts) {
  if (!p || !isFrameQueuePn(p.pn)) return null;
  const muted = !!(opts && opts.muted);
  const win = _frameQueueWindow();
  const cov = _frameQueueCovered(p.pn, lines);
  const mirror = _frameQueueMirror();
  if (!mirror) {
    return {
      loaded: false, required: null, covered: cov.covered, coveredOpen: cov.coveredOpen, coveredOnHold: cov.coveredOnHold,
      coveredLines: cov.lines, short: null, suggestedQty: 0, firstShortWeek: null, weeks: [],
      receivedThisWeek: 0, curMondayIso: win.curMondayIso, horizonEndIso: win.horizonEndIso,
      admitOverride: false, muted, reason: "Frame schedule not loaded yet; frames stay out of the queue",
    };
  }
  const isos = [];
  for (const iso of mirror.weeks.keys()) {
    if (typeof iso === "string" && iso >= win.curMondayIso && iso <= win.horizonEndIso) isos.push(iso);
  }
  isos.sort();
  let required = 0, receivedThisWeek = 0;
  const weeks = [];
  for (const iso of isos) {
    const scheduled = _frameQueueWeekIsClosed(iso) ? 0 : _frameQueueWeekQty(mirror.weeks.get(iso), p.pn);
    let counted = scheduled;
    if (iso === win.curMondayIso) {
      receivedThisWeek = _frameQueueReceivedSince(p.pn, win.curMondayIso);
      counted = Math.max(0, scheduled - Math.min(scheduled, receivedThisWeek));
    }
    weeks.push({ iso, scheduled, counted });
    required += counted;
  }
  const short = required - cov.covered;
  let firstShortWeek = null, running = 0;
  for (const w of weeks) {
    running += w.counted;
    if (running > cov.covered) { firstShortWeek = w.iso; break; }
  }
  const suggestedQty = short > 0 ? Math.ceil(short / _FRAME_QUEUE_PACK) * _FRAME_QUEUE_PACK : 0;
  const reason = short > 0
    ? "Short " + short + " for locked weeks \u2014 first short week " + _frameQueueFmtWeek(firstShortWeek)
    : "Covered: " + cov.covered + " open on PO vs " + required + " scheduled in the locked weeks";
  return {
    loaded: true, required, covered: cov.covered, coveredOpen: cov.coveredOpen, coveredOnHold: cov.coveredOnHold,
    coveredLines: cov.lines, short, suggestedQty, firstShortWeek, weeks,
    receivedThisWeek, curMondayIso: win.curMondayIso, horizonEndIso: win.horizonEndIso,
    admitOverride: short > 0 && !muted, muted, reason,
  };
}
// Cheap signature of every frame-queue input that lives OUTSIDE
// DB.parts / DB.pos (the mirror's in-window maps + this week's frame
// receipts). partsWithStatus drops its cache when it moves, so a pin,
// qty edit or Replan on the Frame Schedule tab (which never calls
// bumpStatusCache) reaches the queue on the next read.
function _frameQueueSig() {
  const mirror = _frameQueueMirror();
  if (!mirror) return "fs:unloaded";
  const win = _frameQueueWindow();
  const pns = _frameQueuePns();
  const parts = [win.curMondayIso];
  const isos = [];
  for (const iso of mirror.weeks.keys()) if (typeof iso === "string" && iso >= win.curMondayIso && iso <= win.horizonEndIso) isos.push(iso);
  isos.sort();
  for (const iso of isos) {
    const wk = mirror.weeks.get(iso);
    parts.push(iso + ":" + pns.map(pn => _frameQueueWeekQty(wk, pn)).join(","));
  }
  parts.push("rcv:" + pns.map(pn => _frameQueueReceivedSince(pn, win.curMondayIso)).join(","));
  return parts.join("|");
}
// Console audit, one row per frame.
function _printFrameQueue() {
  const stats = partsWithStatus();
  const queued = new Set(queueParts("base_bom").map(p => p && p.pn));
  const rows = [];
  for (const pn of _frameQueuePns()) {
    const p = stats.find(s => s && s.pn === pn);
    const fq = p && p._frameQueue;
    if (!fq) { rows.push({ pn, note: p ? "no decision" : "not in DB.parts" }); continue; }
    const thisWeek = fq.weeks.length && fq.weeks[0].iso === fq.curMondayIso ? fq.weeks[0] : null;
    rows.push({
      pn,
      window: fq.curMondayIso + ".." + fq.horizonEndIso,
      required: fq.required === null ? "n/a (mirror not loaded)" : fq.required,
      thisWeekScheduled: thisWeek ? thisWeek.scheduled : 0,
      receivedSinceMonday: fq.receivedThisWeek,
      thisWeekCounted: thisWeek ? thisWeek.counted : 0,
      coveredOpen: fq.coveredOpen,
      coveredOnHold: fq.coveredOnHold,
      covered: fq.covered,
      short: fq.short === null ? "n/a" : fq.short,
      suggested: fq.suggestedQty,
      firstShortWeek: fq.firstShortWeek || "-",
      inQueue: queued.has(pn),
      reason: fq.reason,
    });
  }
  console.log("[frame-queue] required = scheduled qty in the locked weeks (current week net of receipts since Monday, capped at this week's schedule); covered = open NORMAL PO lines, Open + On Hold, blanket excluded; short = required - covered; suggested = short rounded up to a pack of 3");
  console.table(rows);
  return rows;
}

function partsWithStatus(opts) {
  if (opts && Array.isArray(opts.parts)) {
    const prevOverride = _partsOverride;
    const savedCache = _statusCache;
    _partsOverride = opts.parts;
    _statusCache = null;
    try {
      return partsWithStatus();          // computes fresh over _allParts()
    } finally {
      _statusCache = savedCache;         // shadow result never becomes the live cache
      _partsOverride = prevOverride;
    }
  }
  // v-frame-queue: the cache also keys on the frame-schedule mirror +
  // this week's frame receipts (neither lives in DB.parts / DB.pos, and
  // the Frame Schedule tab never bumps the cache).
  const _frameSig = _frameQueueSig();
  if (_statusCache && _statusCache._frameSig !== _frameSig) _statusCache = null;
  if (_statusCache) return _statusCache;
  // Build the per-PN open-PO-line index ONCE and reuse it so we don't
  // rescan DB.pos for every part during the .map below.
  const lineIndex = _buildOpenPOLineIndex();
  // Sensourcing-blanket-aware supply index — same shape, admits blanket
  // lines that pass isLineIncomingSupply. Only Sensourcing parts route
  // through this; non-Sensourcing parts continue to read lineIndex.
  const supplyIndex = (typeof _buildSupplyLineIndex === "function") ? _buildSupplyLineIndex() : new Map();
  const out = _allParts().map(p => {
    const lines = lineIndex.get(p.pn);
    const onPO = lines ? openPOQty(p.pn, lines) : 0;
    const isKitVal = typeof isKit === "function" ? isKit(p) : false;
    // Cycled-supplier scope (Sensourcing today). Non-null → route status
    // through partStatusBlanketAware; null → byte-identical to production.
    const _cycleForStatus = (typeof getSupplierCycle === "function") ? getSupplierCycle(p.supplier) : null;
    const _supplySlice = _cycleForStatus ? (supplyIndex.get(p.pn) || []) : null;

    // Phase 2: every member of an actively-transitioning chain gets an
    // effective view fed to partStatus, so the sequential burn-down shows up
    // in days-of-cover / status / runway for ALL of them — not just the
    // final part. cumulativeStockThroughThis is "everything ahead of me in
    // line plus what I have", so the anchor depletes first (0 if stocked
    // out), then each successor in order. Anchor's daily is the chain rate.
    const view = chainSequentialView(p);
    const effectiveForStatus = view
      ? { ...p, onHand: view.cumulativeStockThroughThis, daily: Math.max(Number(p.daily) || 0, view.chainRate) }
      : p;
    // Sensourcing branch: status is computed against the SUPPLY-inclusive
    // slice, so a blanket landing that keeps oh > 0 through the horizon
    // yields status OK. Non-Sensourcing branch: partStatus with the OPEN
    // slice — byte-identical to production. _openStatus is retained on
    // Sensourcing parts as the pre-blanket runout (_openDaysOfCover on
    // the row), which the order queue shows as the runout date on
    // blanket RELEASE rows. The release decision itself is
    // blanketReleaseDecision -> _blanketQueue, one window
    // (BLANKET_RELEASE_WINDOW_DAYS).
    const _openStatus = _cycleForStatus
      ? partStatus(effectiveForStatus, lines)
      : null;
    // v-gap-routing: WHICH runout grades the part for the order queue.
    //   partStatus            -> daysUntilStockout = the LAST day with
    //                            stock (final runout). A stockout that a
    //     scheduled receipt already ends is a timing gap, not a buy —
    //     Coverage Gaps owns it (computeCoverageGap / projectOnHand).
    //     This is how every non-cycled part has always been graded.
    //   partStatusBlanketAware -> daysUntilFirstZero = the FIRST day at
    //     zero. Right for a part whose gap is bridged by BLANKET supply,
    //     because the fix for that gap IS a queue action (release from
    //     the blanket), and blanketReleaseDecision's trigger reads this
    //     cover.
    // The cycle work routed EVERY cycled supplier through the blanket-
    // aware branch, so a Schafer part with 278 on hand + 378 on PO and a
    // 5-week gap in February before the PO lands (19440) went red in the
    // buy queue with a qty that lands in May — an expedite wearing a
    // buy's urgency. Blanket-aware grading now applies only when the
    // part's supply slice actually carries blanket lines; otherwise a
    // cycled part is graded on its final runout like everyone else.
    // Non-cycled parts: byte-identical (the else branch is unchanged).
    const _hasBlanketSupply = !!(_supplySlice && _supplySlice.some(s => s && s.ln && typeof isBlanketLine === "function" && isBlanketLine(s.ln)));
    const status = (_cycleForStatus && _hasBlanketSupply)
      ? partStatusBlanketAware(effectiveForStatus, _supplySlice)
      : partStatus(effectiveForStatus, lines);

    // (The old 15-day "force-admit as release" predicate lived here. It
    // was a second, narrower copy of the blanket release trigger --
    // min(cut-in, runout) within 15d, onPO === 0 only -- and every
    // consumer now reads the single decision in _blanketQueue instead.
    // See blanketReleaseDecision.)

    const muted = isSupplierMuted(p.supplier);
    // Pre-launch superseding parts are gated the same way muted-supplier parts
    // are: keep the TRUE computed status in _rawStatus, but force the public
    // status to "ok" so they fall out of every alert/queue surface (queues,
    // dashboard KPIs, nav badges, topbar). Order soon/behind for a pre-launch
    // part is computed relative to its start date on the Model Year page, not
    // here. Evaluated after mute so either condition silences the part.
    const preLaunch = isPreLaunch(p);
    // Compute the pre-launch order-by ONCE per pass so downstream
    // consumers (Parts Catalog row "ORDER NOW" pill, drawer banner,
    // any future dashboard aggregate) all read the same value from
    // the shared helper. undefined for non-pre-launch parts (0 memory).
    const preLaunchOB = preLaunch ? preLaunchOrderBy(p) : null;

    // PRE-LAUNCH FORCE-ADMIT — the "MY27 successor sitting at 0/0 with
    // no queue signal" fix. A pre-launch base_bom part whose order-by
    // has passed with NO covering supply needs surfacing NOW; the
    // existing pre-launch override silences it (status="ok") which
    // hides it through its entire ordering window. This flag re-admits
    // it. Blanket-covered parts stay on the RELEASE tier
    // (_blanketQueue kind "release" handles them). PO-covered parts are
    // already ordered — no signal needed.
    //
    // Trigger conditions (all required):
    //   1. isPreLaunch (transitionStartDate in the future)
    //   2. itemType === "base_bom"  (queue-eligible + user's scope)
    //   3. onPO === 0  (no normal PO placed yet)
    //   4. findOpenBlanketForPart(pn) === null  (no covering blanket)
    //   5. preLaunchOB.orderByPassed === true. Order-by is on-hand-
    //      aware post the runout-anchored rewrite of preLaunchOrderBy
    //      — a part with 100 on hand + 1.83/day at Oct 5 cut-in gets
    //      order-by ~late October, not mid-August, so no false surface
    //      for stocked pre-launch parts. Chain successors (0 on hand)
    //      fall to the launch-anchored branch and STILL surface.
    //
    // Applied REGARDLESS of chainInfo — chain routing catches critical
    // chain successors independently.
    let _forceAdmitAsPreLaunchOrder = false;
    let _preLaunchOrderByDaysPast = null;
    let _preLaunchForceOrderByDate = null;
    // Condition 3 is now the BRIDGE test (see preLaunchBridgeAdmit): a
    // PO that does not carry the part to today + lead + safety is not
    // coverage. runoutDays is status.daysOfCover -- partStatus over the
    // chain-aware effective view WITH open lines, i.e. the PO-inclusive,
    // cut-in-aware runout the drawer banner prints. onPO === 0 remains
    // an admit on its own, so the zero-PO path is unchanged.
    const _plSafety = (typeof DB !== "undefined" && DB && DB.settings && Number(DB.settings.safetyDays)) || 0;
    if (preLaunchForceAdmitEligible({
          preLaunch,
          itemType: p.itemType,
          onPO,
          hasBlanket: !!(typeof findOpenBlanketForPart === "function" && findOpenBlanketForPart(p.pn)),
          orderByPassed: !!(preLaunchOB && preLaunchOB.orderByPassed),
          runoutDays: status ? status.daysOfCover : Infinity,
          leadDays: leadTimeDays(p),
          safetyDays: _plSafety,
        })) {
      _forceAdmitAsPreLaunchOrder = true;
      _preLaunchForceOrderByDate = preLaunchOB.orderByDate;
      _preLaunchOrderByDaysPast = Math.floor((TODAY.getTime() - preLaunchOB.orderByDate.getTime()) / 86400000);
    }
    // CHAIN AWARENESS (Phase B): if the part is in an actively-
    // transitioning supersession chain, override status + daysOfCover
    // with combined chain values from getChainInfo(). Every downstream
    // consumer reading p.status (queueParts, dashboard KPIs, follow-ups
    // grouping) and p.daysOfCover automatically becomes chain-aware —
    // one source of truth, no per-view drift risk. The chain has ONE
    // status; a phasing-out predecessor covered by its successor is
    // NOT critical.
    //
    // Precedence: mute > chain > pre-launch. Muted is user-explicit
    // silence and always wins. Chain wins over pre-launch because a
    // chain is "actively transitioning" — the predecessor is currently
    // consuming, so the pre-launch flat-hold doesn't apply. Standalone
    // pre-launch parts (no phasing-out predecessor) return null from
    // getChainInfo and fall through to preLaunch logic unchanged.
    const chainInfo = (typeof getChainInfo === "function") ? getChainInfo(p.pn) : null;
    // v-cycle-admit: SUPPLIER-CYCLE ADMISSION. A cycled supplier only
    // takes a PO on its cycle dates, so "do I need to act" is not
    // answered by lead-time status alone: a part can be comfortably OK
    // on cover today and still have to go on the UPCOMING cycle order,
    // because the cycle after that lands too late. cycleSnapOrderBy
    // already answers this (mustOrderThisCycle = the upcoming cycle is
    // the last one that still meets the part's natural order-by date);
    // until now nothing in the queue read it, so OK-status parts fell
    // through the cycle. Computed only for cycled suppliers (null for
    // everyone else — their rows stay byte-identical). Gated the same
    // way the other admissions are: mute wins and phasing-out
    // predecessors never order. Pre-launch parts are NOT excluded:
    // naturalOrderByForPart already routes them through
    // preLaunchOrderBy (launch-anchored, on-hand-aware), so the cycle
    // snap reads the right deadline. The pre-launch force-admit
    // (preLaunchForceAdmitEligible) is a separate, later signal — it
    // fires once the order-by has PASSED; this fires while the cycle
    // can still be made. Both may land on one row (CP00576-style:
    // force-admit critical + CYCLE pill) and that is correct. The first
    // cut of this excluded standalone pre-launch parts and silently
    // dropped the MY27 F1 shocks (CP00575/77/78) from a cycle their
    // own order-by required.
    //   _cycleDue      → true only inside the lead-in window AND the
    //                    upcoming cycle is this part's last chance.
    //                    queueParts admits on it when the cycle qty > 0.
    //   _cycleOrderBy  → the cycle date the PO must go out on.
    //   _cycleMissed   → natural order-by is already behind the cycle
    //                    date (order on it anyway; urgency modifier).
    //   _cycleNaturalOrderBy → the pre-cycle deadline, for the pill.
    let _cycleDue = false, _cycleOrderBy = null, _cycleMissed = false, _cycleNaturalOrderBy = null;
    if (_cycleForStatus && !muted && !p.phasingOut
        && typeof cycleLeadIn === "function" && typeof cycleSnapOrderBy === "function"
        && typeof naturalOrderByForPart === "function") {
      const _cli = cycleLeadIn(_cycleForStatus, TODAY);
      let _natural = naturalOrderByForPart(p);
      // Standalone pre-launch: naturalOrderByForPart routes through
      // preLaunchOrderBy, which is on-hand-only (blind to open POs) and
      // called a part with 200 on PO "overdue since September". For the
      // cycle decision use the open-lines runout instead (_openStatus:
      // PO-inclusive, cut-in-aware — the same number the drawer banner
      // and the pre-launch bridge test read) minus lead + safety. Same
      // formula as the regular branch of naturalOrderByForPart. A
      // runout beyond the horizon (Infinity) means no deadline.
      // naturalOrderByForPart itself is untouched (the Cycle Counts
      // "verify this week" list reads it too).
      if (preLaunch && !chainInfo && _openStatus) {
        _natural = Number.isFinite(_openStatus.daysOfCover)
          ? addDays(TODAY, _openStatus.daysOfCover - leadTimeDays(p) - _plSafety)
          : null;
      }
      const _snap = _natural ? cycleSnapOrderBy(_natural, _cycleForStatus) : null;
      _cycleNaturalOrderBy = _natural || null;
      if (_cli.inLeadIn && _snap && _snap.mustOrderThisCycle) {
        _cycleDue = true;
        _cycleOrderBy = _snap.nextCycleDate;
        _cycleMissed = !!_snap.missedWindow;
      }
    }
    // v-handoff: evaluated once per chain member per pass (cheap — reads
    // only fields getChainInfo already computed). Muted chains skip it
    // like every other chain override.
    const _handoff = (chainInfo && !muted && typeof evaluateChainHandoff === "function")
      ? evaluateChainHandoff(chainInfo) : null;
    const _handoffBroken = !!(_handoff && _handoff.broken);
    const _handoffOverridden = _handoffBroken && (typeof isHandoffQueueOverride === "function") && isHandoffQueueOverride(chainInfo.anchorPn);
    // v-blanket-queue: blanket-supplier admission decision. Null for every
    // non-blanket part, so their admission stays byte-identical. Muted
    // parts skip it — mute is user-explicit and always wins.
    const _blanketQueue = (!muted && typeof blanketReleaseDecision === "function")
      ? blanketReleaseDecision(p, {
          onPO,
          daysOfCover: chainInfo ? chainInfo.chainRunoutDays : status.daysOfCover,
          suggestedQty: undefined,
        })
      : null;
    // v-frame-queue: frame admission is decided by the frame schedule
    // (frameQueueDecision). Null for every non-frame part, so their
    // rows stay byte-identical.
    const _frameQueue = frameQueueDecision(p, lines, { muted });
    return {
      ...p,
      onPO,
      isKit: isKitVal,
      ...status,
      // Sensourcing: pre-blanket (open-lines-only) runout, kept for the
      // order-queue runout-date display. The release call-to-action
      // itself is _blanketQueue (below) -- the one decision every
      // consumer reads.
      ...(_cycleForStatus ? {
        _openDaysOfCover: _openStatus ? _openStatus.daysOfCover : null,
        // v-cycle-admit (see above). Only cycled rows carry these.
        _cycleDue,
        _cycleOrderBy,
        _cycleMissed,
        _cycleNaturalOrderBy,
      } : {}),
      // MUTED-supplier override.
      ...(muted ? { _muted: true, _rawStatus: status.status, status: "ok", urgency: 9999 } : {}),
      // PRE-LAUNCH override — skipped when in an active chain (chain
      // wins). Standalone pre-launch (no chain) behaves exactly as
      // before the chain wiring.
      ...(preLaunch && !chainInfo ? {
        _preLaunch: true,
        status: "ok",
        urgency: 9999,
        _preLaunchOrderBy: preLaunchOB && preLaunchOB.orderByDate ? preLaunchOB.orderByDate : null,
        _preLaunchOrderByPassed: !!(preLaunchOB && preLaunchOB.orderByPassed),
      } : {}),
      // CHAIN override — the wiring for Phase B. Skipped when muted
      // (mute wins). Every field consumed by downstream views is
      // reassigned to the chain-level value; per-part values are
      // preserved on _perPartStatus / _perPartDaysOfCover for
      // drawer footnotes.
      //
      // Dedupe: _isChainRepresentative marks the successor (final)
      // as the representative for LIST views (Coverage Gaps). Other
      // members are silenced there so a chain shows once. Dashboard
      // counts naturally dedupe via queueParts's !p.phasingOut
      // filter (predecessors don't reach the queue).
      ...(chainInfo && !muted ? {
        _chainInfo: chainInfo,
        _isChainMember: true,
        _isChainAnchor: chainInfo.anchorPn === p.pn,
        _isChainFinal: chainInfo.finalPn === p.pn,
        _isChainRepresentative: chainInfo.finalPn === p.pn,
        // v-handoff: SAFE/BROKEN routing flags. _brokenHandoff is what
        // queueParts excludes; _handoffOverridden means the operator
        // clicked "Move to Base BOM Queue" (14d TTL) so it re-admits.
        _handoff,
        _brokenHandoff: _handoffBroken && !_handoffOverridden,
        _handoffOverridden,
        _perPartStatus: status.status,
        _perPartDaysOfCover: status.daysOfCover,
        status: chainInfo.chainStatus,
        urgency: chainInfo.chainRunoutDays === Infinity ? 9999 : chainInfo.chainRunoutDays,
        daysOfCover: chainInfo.chainRunoutDays,
        stockoutDay: chainInfo.chainRunoutDays,
        leadDays: chainInfo.chainStatusDetail.leadDays,
        reorderBy: chainInfo.chainStatusDetail.reorderBy,
      } : {}),
      // PRE-LAUNCH FORCE-ADMIT override — placed LAST (after pre-launch
      // and chain) so it wins the status/urgency race. Elevates a
      // standalone pre-launch part (status was "ok" from pre-launch
      // override) or a chain successor whose chain routing didn't
      // catch it (status was chainStatus which may be "ok") to
      // "critical" with urgency reflecting how far past order-by we
      // are (negative → sorts to top of most-urgent-first views).
      // Muted stays silent — mute is user-explicit and always wins.
      ...(_forceAdmitAsPreLaunchOrder && !muted ? {
        _forceAdmitAsPreLaunchOrder: true,
        _preLaunchOrderByDaysPast,
        _preLaunchForceOrderByDate,
        status: "critical",
        urgency: -Number(_preLaunchOrderByDaysPast || 0),
      } : {}),
      ...(_blanketQueue ? { _blanketQueue } : {}),
      _suggestedQty: cycleAwareSuggestedQty(p, onPO),
      ...(view && view.isFinal ? { _chainBoost: _supersessionDemandBoost(p) } : {}),
      // v-frame-queue: placed LAST. The frame's suggested qty is the
      // locked-week shortfall (0 when covered) so the queue row, Est $
      // and "+ Add" all read it; a short frame is critical with urgency
      // = days until the first short week.
      ...(_frameQueue ? {
        _frameQueue,
        _suggestedQty: _frameQueue.suggestedQty,
        ...(_frameQueue.admitOverride === true ? {
          status: "critical",
          urgency: _frameQueue.firstShortWeek && typeof parseDateLocal === "function"
            ? Math.max(0, Math.round((parseDateLocal(_frameQueue.firstShortWeek).getTime() - TODAY.getTime()) / 86400000))
            : 0,
        } : {}),
      } : {}),
    };
  });
  out._frameSig = _frameSig;
  _statusCache = out;
  return out;
}

/* ============================================================
   CHAIN HANDOFF HEALTH — v-handoff
   For a part in an actively-transitioning supersession chain
   (getChainInfo non-null), decide whether the predecessor →
   successor handoff is SAFE or BROKEN using the SAME chain math
   the part drawer already renders. BROKEN chains leave the Base
   BOM Queue and surface on Coverage Gaps › Transition gaps;
   SAFE chains follow the normal queue rules.

   BROKEN if any of:
     (a) chain out of coverage per existing math (chainShort > 0):
         successor's covering PO isn't projected before the chain
         runs out.
     (b) predecessor's own stock runs out before the successor's
         cut-in (hard cut-in present, chainRunoutDate < cut-in;
         under hard cut-in the successor's stock can't be consumed
         pre-cut-in, so chain runout == predecessor runout).
     (c) cut-in is today or past and the successor has 0 on hand.
     (d) chain order-by has passed and NO PO exists for the
         successor.
   SAFE otherwise (and cut-in, when present, is in the future).

   Non-chain parts never reach this — they carry no _chainInfo.
   Read-only: never writes to parts.
   ============================================================ */
const _HANDOFF_OVERRIDE_LS = "landmaster.handoffQueueOverride.v1";
const _HANDOFF_OVERRIDE_DAYS = 14;
function _handoffOverrides() {
  try {
    const o = JSON.parse(localStorage.getItem(_HANDOFF_OVERRIDE_LS) || "{}");
    return (o && typeof o === "object") ? o : {};
  } catch (_) { return {}; }
}
// Operator chose "Move to Base BOM Queue" for this chain (keyed on
// the chain anchor so one click covers every member). 14-day TTL.
function isHandoffQueueOverride(anchorPn) {
  if (!anchorPn) return false;
  const at = _handoffOverrides()[anchorPn];
  if (!at) return false;
  return (Date.now() - new Date(at).getTime()) < _HANDOFF_OVERRIDE_DAYS * 86400000;
}
function setHandoffQueueOverride(anchorPn, on) {
  if (!anchorPn) return;
  const o = _handoffOverrides();
  if (on) o[anchorPn] = new Date().toISOString(); else delete o[anchorPn];
  try { localStorage.setItem(_HANDOFF_OVERRIDE_LS, JSON.stringify(o)); } catch (_) {}
  if (typeof bumpStatusCache === "function") bumpStatusCache();
}
/* ------------------------------------------------------------
   BLANKET-AGREEMENT SUPPLIERS — v-handoff-blanket.
   Suppliers on a standing blanket pull releases as needed, so the
   presence or absence of a DISCRETE PO on their parts is not a
   coverage signal. Add a future blanket supplier as one more token.
   Matched case-insensitively as a substring against every
   supplier-ish field a parts row has historically been written
   under (the same alias list the cycle-count VMI filter reads).
   ------------------------------------------------------------ */
const SENSOURCING_TOKENS = ["sensourcing"];
const BLANKET_SUPPLIER_TOKENS = SENSOURCING_TOKENS;
const _SUPPLIER_FIELD_ALIASES = ["supplier", "vendor", "vendorName", "supplierName", "Supplier", "SupplierName"];
function _supplierMatchesTokens(part, tokens) {
  if (!part || !Array.isArray(tokens) || tokens.length === 0) return false;
  for (const f of _SUPPLIER_FIELD_ALIASES) {
    const norm = String(part[f] || "").toLowerCase().trim();
    if (!norm) continue;
    for (const t of tokens) if (t && norm.indexOf(t) !== -1) return true;
  }
  return false;
}
function isBlanketSupplierPart(part) { return _supplierMatchesTokens(part, BLANKET_SUPPLIER_TOKENS); }

/* ------------------------------------------------------------
   CHAIN ACTIVE MEMBER — browser port of the server-side
   classifyChainRole shape (lib/supersession-server.js), scoped to
   the one question evaluateChainHandoff needs: which member is the
   line running TODAY, and is it the last one in the lineage?

     QUEUED  own transitionStartDate strictly in the future
     ACTIVE  earliest non-queued member with stock > 0
             (fallback: first non-queued; then lineage[0])
     terminalActive  ACTIVE is lineage[last] — nothing after it to
             switch to, so there is no pending handoff at all.
   ------------------------------------------------------------ */
function chainActiveMemberInfo(ci) {
  const lineage = (ci && Array.isArray(ci.chainParts)) ? ci.chainParts.slice() : [];
  if (lineage.length === 0) return { lineage, activeIdx: -1, activePn: null, terminalActive: false, queued: new Set() };
  const byPn = new Map(_allParts().map(p => [p && p.pn, p]));
  const today = new Date(TODAY.getTime()); today.setHours(0, 0, 0, 0);
  const queued = new Set();
  for (const pn of lineage) {
    const p = byPn.get(pn);
    const raw = p && p.transitionStartDate;
    if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(raw)) continue;
    const d = (typeof parseDateLocal === "function") ? parseDateLocal(raw) : null;
    if (d && !isNaN(d.getTime()) && d.getTime() > today.getTime()) queued.add(pn);
  }
  let activeIdx = -1;
  for (let i = 0; i < lineage.length; i++) {
    if (queued.has(lineage[i])) continue;
    const p = byPn.get(lineage[i]);
    if ((Number(p && p.onHand) || 0) > 0) { activeIdx = i; break; }
  }
  if (activeIdx < 0) {
    for (let i = 0; i < lineage.length; i++) { if (!queued.has(lineage[i])) { activeIdx = i; break; } }
  }
  if (activeIdx < 0) activeIdx = 0;
  return {
    lineage, activeIdx, activePn: lineage[activeIdx],
    terminalActive: activeIdx === lineage.length - 1,
    queued,
  };
}

function evaluateChainHandoff(ci) {
  /* ------------------------------------------------------------
     v-handoff-timeline. ONE question: is the line covered every
     workday from today through the successor's steady-state?

     Day-by-day timeline per chain across the same horizon the
     drawer's runway chart draws. Each day: usable inventory of
     the ACTIVE member (predecessor until cut-in, successor from
     cut-in on). PO arrivals credit on their expected date;
     consumption debits chain rate on workdays. Predecessor stock
     left the day before cut-in strands (disappears from the line
     on cut-in day). BROKEN iff usable < 0 on any day.

     Two things are NOT handoff failures and never reach the walk:
       * TERMINAL-ACTIVE — the member the line is running today is
         the last in the lineage. There is nothing to switch to, so
         running low is an ordinary reorder signal the Base BOM
         Queue owns, not a broken handoff. Guarded first.
       * BLANKET SUPPLY — a successor supplied on a standing
         blanket (Sensourcing) always has releases available, so a
         successor-side shortfall is suppressed by injecting the
         release the day it's needed, provided that day is at least
         one lead time out. Inside lead time, no release can land
         in time and the gap is real.

     Remediation is EVALUATED by re-running the same simulator with
     the lever applied (expedite = move the PO; order/release = add
     units; defer = move cut-in), so "feasible" means "the timeline
     goes non-negative", not a heuristic.

     The timeline array is returned for every downstream surface
     (drawer, Coverage Gaps row, suggested-action text) to read —
     one source, so they cannot disagree.
     ------------------------------------------------------------ */
  if (!ci || !ci.finalPn) return null;
  const DAY = 86400000;
  const fd = (d) => (d && typeof fmtDate === "function") ? fmtDate(d) : (d ? d.toISOString().slice(0, 10) : "?");
  const fn = (n) => (typeof fmtNum === "function") ? fmtNum(n) : String(Math.round(n));
  const fm = (v) => "$" + Math.round(Number(v) || 0).toLocaleString();
  const today = new Date(TODAY.getTime()); today.setHours(0, 0, 0, 0);
  const add = (i) => (typeof addDays === "function") ? addDays(today, i) : new Date(today.getTime() + i * DAY);
  const wpw = (typeof effectiveWorkdaysPerWeek === "function") ? effectiveWorkdaysPerWeek() : 5;
  const isWd = (d) => (typeof isWorkday === "function") ? isWorkday(d, wpw) : (((d.getDay() + 6) % 7) < wpw);
  const anchor = ci.anchor || null;
  const succ = ci.final || null;
  const finalPn = ci.finalPn;
  const predPns = (ci.chainParts || []).filter(pn => pn !== finalPn);
  const predPnSet = new Set(predPns);
  const predLabel = predPns.length ? predPns[predPns.length - 1] : ci.anchorPn;
  const rate = Number(ci.chainRate) || 0;
  const rateOn = (d) => (anchor && typeof hasActiveRateStep === "function" && hasActiveRateStep(anchor) && typeof dailyOnDate === "function")
    ? (Number(dailyOnDate(anchor, d)) || 0) : rate;
  const hc = ci.hardCutin || null;
  const cutinDate = (hc && hc.hardCutinDate) ? hc.hardCutinDate : null;
  const cutinDays = cutinDate ? Math.round((cutinDate.getTime() - today.getTime()) / DAY) : null;
  const cutinOffset = cutinDate ? Math.max(0, cutinDays) : null;
  const leadDays = (succ && typeof leadTimeDays === "function") ? leadTimeDays(succ) : 0;
  const safetyDays = (typeof DB !== "undefined" && DB && DB.settings && Number(DB.settings.safetyDays)) || 0;
  const partsByPn = new Map(_allParts().map(p => [p && p.pn, p]));
  const predStock0 = predPns.reduce((s, pn) => { const p = partsByPn.get(pn); return s + Math.max(0, Number(p && p.onHand) || 0); }, 0);
  const succStock0 = Math.max(0, Number(succ && succ.onHand) || 0);
  const roleInfo = chainActiveMemberInfo(ci);
  const sensourcing = isBlanketSupplierPart(succ);

  // Shared SAFE shape so every early return carries the fields the
  // panel / sanity assertions read.
  const safeShape = (kind, why) => ({
    broken: false, timeline: [], horizon: 0,
    gapStart: null, gapStartOffset: -1, gapEnd: null,
    gapUnits: 0, negDays: 0, minUsable: 0, minUsableDate: null, stranded: 0,
    primary: null, alternatives: [], infeasible: [], options: [],
    action: "", actionKind: "", reasons: [], safeKind: kind, safeReason: why,
    terminalActive: roleInfo.terminalActive, activePn: roleInfo.activePn,
    sensourcing, blanketReleases: [], blanketReleasedQty: 0, negPhases: [],
    predPn: ci.anchorPn, predLabel, succPn: finalPn,
    cutinDate, cutinDays,
    predOnHand: predStock0, predDaysCover: ci.chainRunoutDays,
    succOnHand: succStock0, succOnPO: 0,
    succArrival: null, succArrivalPo: "", succArrivalQty: 0, succArrivalPoId: null,
  });

  // GUARD 1 — terminal-active. The line is already running the last
  // member of the chain; there is no successor to hand off to, so a
  // handoff cannot be broken. Whether that member needs reordering
  // is the queue's question, answered by partStatus, not here.
  if (roleInfo.terminalActive) {
    return safeShape("terminal-active", `${roleInfo.activePn} is the terminal member of ${(ci.chainParts || []).join(" → ")} — no successor to hand off to`);
  }

  // GUARD 2 — no cut-in date anywhere on the chain. The successor
  // simply takes over the day the predecessor empties: one pool, one
  // rate, no discontinuity, nothing strands. Its only possible "gap"
  // is the pooled chain running out, and the horizon is defined as
  // runout + 14, so the walk is guaranteed to find one — the same
  // by-construction failure the terminal-active guard fixes. These
  // belong in the ordering queue on normal reorder rules.
  //
  // NOTE a PAST cut-in is deliberately NOT guarded here. cutinDate is
  // non-null then, the discontinuity already happened, and the walk
  // models it correctly (cutinOffset clamps to 0, the predecessor pool
  // is dropped on day 0, and an unstocked successor goes negative
  // immediately). That is a real broken handoff and must still fire.
  if (!cutinDate) {
    return safeShape("no-cutin", `${(ci.chainParts || []).join(" → ")} has no cut-in date — ${finalPn} takes over when ${predLabel} empties; depletion is an ordering-queue signal, not a handoff gap`);
  }

  // Horizon — same shape the drawer's runway chart uses (js/10):
  // max(90, runout+14, cutin+LT+14), capped at 365.
  let horizon = Math.max(90, leadDays + 14);
  if (Number.isFinite(ci.chainRunoutDays)) horizon = Math.max(horizon, ci.chainRunoutDays + 14);
  if (cutinDays != null) horizon = Math.max(horizon, cutinDays + leadDays + 14);
  horizon = Math.min(365, Math.max(1, Math.round(horizon)));

  // Receipts from the chain's PO lines (same list the drawer plots).
  // Overdue / undated lines are assumed to land today — the drawer's
  // projectOnHand convention — so the timeline matches the chart.
  // Discrete Sensourcing lines credit here exactly like any other:
  // the blanket is a fallback, never a replacement.
  const receipts = [];
  for (const l of (ci.chainPOLines || [])) {
    if (!l) continue;
    const qty = Number(l.remaining) || 0;
    if (qty <= 0) continue;
    const member = l.pn === finalPn ? "succ" : (predPnSet.has(l.pn) ? "pred" : null);
    if (!member) continue;
    let offset = 0;
    if (l.expectedDate) offset = Math.round((l.expectedDate.getTime() - today.getTime()) / DAY);
    // v-overdue-reproject: a past-due line is not on the shelf. Same
    // grace window projectOnHand uses, keyed on the member that owns it.
    if (offset < 0) {
      const ownerPart = partsByPn.get(l.pn) || succ;
      offset = (typeof overdueReprojectOffset === "function") ? overdueReprojectOffset(ownerPart) : 1;
    }
    receipts.push({
      key: String(l.poNum || "") + "|" + String(l.pn) + "|" + String(l.poId || ""),
      offset, pn: l.pn, qty, poNum: l.poNum || "", poId: l.poId || null,
      isOverdue: !!l.isOverdue, expectedDate: l.expectedDate || null, member,
    });
  }

  // --- the simulator -------------------------------------------------
  // opts.cutin      offset | null  (null = no hard cut-in: sequential burn,
  //                                 no stranding — successor takes over the
  //                                 day the predecessor can't cover usage)
  // opts.moved      Map<key, newOffset>   (expedite lever)
  // opts.extraSucc  [{offset, qty}]       (order / release lever)
  // opts.noBlanket  true = disable the Sensourcing substitution (used to
  //                 measure what the blanket is actually covering)
  function simulate(opts) {
    opts = opts || {};
    const cutin = (opts.cutin === undefined) ? cutinOffset : opts.cutin;
    const useBlanket = sensourcing && !opts.noBlanket;
    const rec = receipts.map(r => ({ ...r, offset: (opts.moved && opts.moved.has(r.key)) ? opts.moved.get(r.key) : r.offset }));
    for (const x of (opts.extraSucc || [])) {
      rec.push({ key: "new|" + x.offset, offset: x.offset, pn: finalPn, qty: x.qty, poNum: "(new)", poId: null, isOverdue: false, expectedDate: null, member: "succ" });
    }
    let pred = predStock0;
    let sc = succStock0;
    let stranded = 0;
    const tl = [];
    const blanketReleases = [];
    const negPhases = new Set();
    let firstNeg = -1, minUsable = Infinity, minIdx = -1, negDays = 0, gapEnd = -1;
    for (let i = 0; i <= horizon; i++) {
      const d = add(i);
      const events = [];
      if (cutin != null && i === cutin) events.push(`cut-in → ${finalPn}`);
      for (const r of rec) {
        if (r.offset !== i) continue;
        if (r.member === "pred") {
          if (cutin != null && i >= cutin) { events.push(`PO${r.poNum} +${fn(r.qty)} ${r.pn} lands after cut-in — stranded`); continue; }
          pred += r.qty;
        } else {
          sc += r.qty;
        }
        events.push(`PO${r.poNum} +${fn(r.qty)} ${r.pn}${r.isOverdue ? " (overdue, assumed today)" : ""}`);
      }
      let active = (cutin != null) ? (i < cutin ? "pred" : "succ") : (pred > 0 ? "pred" : "succ");
      if (i > 0 && isWd(d)) {
        const use = rateOn(d);
        if (cutin == null && active === "pred" && pred < use) { sc -= (use - pred); pred = 0; active = "succ"; }
        else if (active === "pred") pred -= use;
        else sc -= use;
      }
      // BLANKET SUBSTITUTION — successor short on a blanket supplier.
      // Releases are pulled as needed, so coverage lands on the
      // operationally-needed date and a SUCCESSOR-side shortfall is
      // never a gap signal. Deliberately no lead-time gate: gating on
      // the part's discrete-PO lead would make the blanket worth
      // nothing (a cut-in inside lead time would still read BROKEN),
      // which is the exact false positive this guard exists to kill.
      //
      // PREDECESSOR-side shortfalls are NOT suppressed — the successor
      // isn't live yet, so no release on it can cover the old part
      // running dry before cut-in. That stays a real broken handoff.
      if (useBlanket && active === "succ" && sc < 0) {
        const shortBy = -sc;
        sc = 0;
        blanketReleases.push({ offset: i, date: d, qty: shortBy });
        events.push(`blanket release +${fn(shortBy)} ${finalPn} (Sensourcing — pulled on need date)`);
      }
      if (cutin != null && i === cutin - 1 && pred > 0) {
        stranded = pred;
        events.push(`${fn(pred)} ${predLabel} strands at tomorrow's cut-in`);
      }
      if (cutin != null && i === cutin) pred = 0;
      const usable = (active === "pred") ? pred : sc;
      const wasNeg = tl.length > 0 && tl[tl.length - 1].usable < 0;
      if (usable < 0) {
        negDays++;
        negPhases.add(active);
        if (firstNeg < 0) { firstNeg = i; events.push("gap-start"); }
      } else if (wasNeg) {
        events.push("gap-end");
        if (gapEnd < 0) gapEnd = i;
      }
      if (usable < minUsable) { minUsable = usable; minIdx = i; }
      tl.push({
        offset: i, date: d, iso: d.toISOString().slice(0, 10),
        activeMember: active === "pred" ? predLabel : finalPn,
        usable: Math.round(usable * 100) / 100,
        workday: isWd(d),
        events,
      });
    }
    return {
      timeline: tl, broken: firstNeg >= 0, gapStart: firstNeg,
      gapEnd: (firstNeg >= 0 && gapEnd < 0) ? horizon + 1 : gapEnd,
      minUsable: (minUsable === Infinity) ? 0 : minUsable, minIdx, stranded, negDays,
      blanketReleases, negPhases: [...negPhases],
    };
  }

  const base = simulate();
  const broken = base.broken;
  const blanketReleasedQty = base.blanketReleases.reduce((s, r) => s + r.qty, 0);

  // Audit the substitution at evaluate time, once per pn per session.
  if (sensourcing && base.blanketReleases.length > 0) {
    if (!evaluateChainHandoff._blanketAudited) evaluateChainHandoff._blanketAudited = new Set();
    if (!evaluateChainHandoff._blanketAudited.has(finalPn)) {
      evaluateChainHandoff._blanketAudited.add(finalPn);
      const first = base.blanketReleases[0];
      console.info(`[sensourcing-blanket] treating ${finalPn} as covered (no discrete PO expected) — ${fn(blanketReleasedQty)} units across ${base.blanketReleases.length} day(s), first needed ${fd(first.date)}`);
    }
  }

  const needIdx = broken ? base.gapStart : -1;
  const needDate = needIdx >= 0 ? add(needIdx) : null;
  const gapUnits = broken ? Math.ceil(-base.minUsable) : 0;
  const succReceipts = receipts.filter(r => r.member === "succ");
  const succOnPO = succReceipts.reduce((s, r) => s + r.qty, 0);
  let succArrival = null, succArrivalPo = "", succArrivalQty = 0, succArrivalPoId = null;
  for (const r of succReceipts) {
    if (!r.expectedDate) continue;
    if (!succArrival || r.expectedDate.getTime() < succArrival.getTime()) {
      succArrival = r.expectedDate; succArrivalPo = r.poNum; succArrivalQty = r.qty; succArrivalPoId = r.poId;
    }
  }

  // --- remediation levers (each one re-simulated) ---------------------
  const options = [];
  let primary = null;
  if (broken) {
    if (sensourcing) {
      // Blanket supplier: never recommend a discrete order or a PO
      // expedite — the relationship handles replenishment. The only
      // ask is a release, sized to the gap plus the normal buffer.
      const qty = Math.max(1, Math.ceil(gapUnits + safetyDays * rate));
      options.push({
        lever: "release", feasible: true,
        text: `Release ${fn(qty)} against Sensourcing blanket — arrival needed ${fd(needDate)}`,
        qty, needBy: needDate,
      });
    } else {
      // 1. EXPEDITE — earliest successor PO landing after the gap opens
      //    that, pulled in to the gap-start day, makes the timeline
      //    non-negative (or at least pushes the first gap past this one).
      const after = succReceipts.filter(r => r.expectedDate && r.offset > needIdx).sort((a, b) => a.offset - b.offset);
      for (const r of after) {
        const sim = simulate({ moved: new Map([[r.key, needIdx]]) });
        const closes = !sim.broken || sim.gapStart > base.gapEnd;
        const pull = r.offset - needIdx;
        const text = `Expedite PO${r.poNum} for ${fn(r.qty)} ${finalPn} — pull in ${pull} day${pull === 1 ? "" : "s"} (arriving ${fd(r.expectedDate)} → need ${fd(needDate)})`;
        if (closes) {
          options.push({ lever: "expedite", feasible: true, text: text + (sim.broken ? ` — closes this gap; a later gap remains from ${fd(add(sim.gapStart))}` : ""), poNum: r.poNum, poId: r.poId, qty: r.qty, pullInDays: pull, needBy: needDate, resultBroken: sim.broken });
          break;
        }
        if (!options.some(o => o.lever === "expedite")) {
          options.push({ lever: "expedite", feasible: false, text: text + ` — only ${fn(r.qty)} units; does not close the ${fn(gapUnits)}-unit gap alone`, poNum: r.poNum, poId: r.poId, qty: r.qty, pullInDays: pull, needBy: needDate });
        }
      }
      // 2. ORDER — smallest N landing on the gap-start day that keeps the
      //    whole horizon non-negative, plus the normal safety buffer.
      let qty = Math.max(1, Math.ceil(gapUnits + safetyDays * rate));
      let sim = simulate({ extraSucc: [{ offset: needIdx, qty }] });
      let guard = 0;
      while (sim.broken && guard++ < 8) {
        qty += Math.max(1, Math.ceil(-sim.minUsable));
        sim = simulate({ extraSucc: [{ offset: needIdx, qty }] });
      }
      const ltWeeks = succ ? (Number(succ.ltWeeks) || 0) : 0;
      const earliest = add(leadDays);
      const lateBy = Math.round((earliest.getTime() - needDate.getTime()) / DAY);
      options.push({
        lever: "order", feasible: true,
        text: `Order ${fn(qty)} ${finalPn} — supplier LT is ${ltWeeks}w, arrival must be by ${fd(needDate)} to avoid stockout` +
              (lateBy > 0 ? ` (standard LT lands ${fd(earliest)}, ${lateBy}d late — needs an expedited order)` : ""),
        qty, needBy: needDate, ltWeeks, lateByDays: Math.max(0, lateBy),
      });
    }
    // 3. DEFER CUT-IN — only with a hard cut-in still ahead, and only if
    //    the predecessor (with its own pre-cut-in receipts) can carry the
    //    line to a later date that the simulator confirms is covered.
    if (cutinOffset != null && cutinOffset > 0 && rate > 0) {
      let ps = predStock0, P = null;
      for (let i = 0; i <= horizon; i++) {
        const d = add(i);
        for (const r of receipts) if (r.member === "pred" && r.offset === i) ps += r.qty;
        if (i > 0 && isWd(d)) ps -= rateOn(d);
        if (ps < 0) { P = i; break; }
      }
      if (P == null) P = horizon;
      if (P > cutinOffset) {
        const cands = new Set([P]);
        for (const r of succReceipts) if (r.offset > cutinOffset && r.offset <= P) cands.add(r.offset);
        let best = null;
        for (const c of [...cands].sort((a, b) => a - b)) {
          const sim = simulate({ cutin: c });
          if (!sim.broken) { best = { c, sim }; break; }
        }
        if (best) {
          options.push({
            lever: "defer", feasible: true,
            text: `Defer cut-in to ${fd(add(best.c))} (+${best.c - cutinOffset}d) — ${predLabel} carries the line until then; ${fn(best.sim.stranded)} ${predLabel} still strand`,
            newCutinDate: add(best.c), newCutinOffset: best.c, strands: best.sim.stranded,
          });
        } else {
          options.push({ lever: "defer", feasible: false, text: `Defer cut-in — ${predLabel} only covers to ${fd(add(P))}; no later cut-in date is fully covered` });
        }
      } else {
        options.push({ lever: "defer", feasible: false, text: `Defer cut-in — ${predLabel} runs out ${fd(add(P))}, on or before the ${fd(cutinDate)} cut-in` });
      }
    }
    // 4. RUN DOWN — predecessor surplus that would strand is worth more
    //    than the gap; burn it first (needs a feasible defer to lean on).
    if (cutinOffset != null && base.stranded > 0) {
      const predCost = predPns.reduce((s, pn) => { const p = partsByPn.get(pn); return Math.max(s, Number(p && p.cost) || 0); }, 0);
      const succCost = Number(succ && succ.cost) || 0;
      const strandValue = base.stranded * predCost;
      const gapValue = gapUnits * succCost;
      const defer = options.find(o => o.lever === "defer" && o.feasible);
      if (defer && strandValue > gapValue) {
        options.push({
          lever: "rundown", feasible: true,
          text: `Run down ${fn(base.stranded)} ${predLabel} first (${fm(strandValue)} would strand vs ${fm(gapValue)} gap) — move cut-in to ${fd(defer.newCutinDate)}`,
          strandValue, gapValue, newCutinDate: defer.newCutinDate,
        });
      }
    }
    primary = options.find(o => o.lever === "release")
           || options.find(o => o.lever === "expedite" && o.feasible)
           || options.find(o => o.lever === "order")
           || null;
  }
  const alternatives = options.filter(o => o !== primary && o.feasible);
  const infeasible = options.filter(o => !o.feasible);

  const minDate = base.minIdx >= 0 ? add(base.minIdx) : null;
  const reasons = broken ? [{
    code: "gap",
    text: `usable ${base.timeline[needIdx].activeMember} inventory goes negative ${fd(needDate)} (min ${fn(base.minUsable)} on ${fd(minDate)}; ${base.negDays} day${base.negDays === 1 ? "" : "s"} below zero${base.gapEnd <= horizon ? `, recovers ${fd(add(base.gapEnd))}` : ", no recovery in horizon"})` +
          (sensourcing ? ` — ${finalPn} is on the Sensourcing blanket, so this is a predecessor-side gap no successor release can cover` : ""),
  }] : [];

  return {
    broken,
    timeline: base.timeline,
    horizon,
    gapStart: needDate, gapStartOffset: needIdx,
    gapEnd: (broken && base.gapEnd <= horizon) ? add(base.gapEnd) : null,
    gapUnits, negDays: base.negDays,
    minUsable: base.minUsable, minUsableDate: minDate,
    stranded: base.stranded,
    primary, alternatives, infeasible, options,
    action: primary ? primary.text : "",
    actionKind: primary ? primary.lever : "",
    reasons,
    terminalActive: false, activePn: roleInfo.activePn,
    sensourcing,
    blanketReleases: base.blanketReleases,
    blanketReleasedQty,
    negPhases: base.negPhases,
    predPn: ci.anchorPn, predLabel, succPn: finalPn,
    cutinDate, cutinDays,
    predOnHand: predStock0, predDaysCover: ci.chainRunoutDays,
    succOnHand: succStock0, succOnPO, succArrival, succArrivalPo, succArrivalQty, succArrivalPoId,
  };
}

/* ============================================================
   QUEUE ELIGIBILITY — single source of truth for "what parts
   show up in an order queue today". Used by the queue page, the
   topbar, the dashboard KPIs, and the nav badges so they can
   never drift apart.
   ============================================================ */

// True iff `part.itemType` is one of the three queue itemTypes
// (base_bom / options / service). Parts with a blank/undefined
// itemType — OR itemType === "do_not_order" — are NOT queue-eligible
// and don't get counted anywhere visible. The dashboard surfaces
// any critical parts that fall outside this set as "(+N untagged)"
// so they don't silently disappear.
const _QUEUE_ITEM_TYPES = new Set(["base_bom", "options", "service"]);
function isQueueEligible(part) {
  return !!(part && _QUEUE_ITEM_TYPES.has(part.itemType));
}

// TRUE when a part is intentionally excluded from reorder signals — either
// itemType === "do_not_order" (the ITEM TYPE dropdown in the part drawer;
// see js/10-page-parts.js) OR phasingOut === true (the "Stop reordering —
// burn down existing stock" checkbox on the same drawer). Both flags mean
// "no future PO should be placed for this part," so critical/warning
// counters on any supplier-facing / queue-facing surface should skip it.
//
// Single-place predicate so the composite rule doesn't drift. Existing
// call sites (Dashboard "untagged critical" safety net, nav badges,
// queueParts, order queue) inline the same two checks today and can be
// refactored to call this helper in a follow-up commit; this turn adds
// it and wires it into the Suppliers aggregation.
function isReorderSuppressed(part) {
  if (!part) return false;
  if (part.itemType === "do_not_order") return true;
  if (part.phasingOut) return true;
  return false;
}

// PRE-LAUNCH GATE — a superseding part carries a planner-owned
// transitionStartDate (the cut-in date it's allowed to go live). While that
// date is still in the FUTURE the part is "pre-launch": not real demand yet,
// so it must not throw purchasing signals (critical/warn, days-cover stockout,
// the three order queues, reorder-overdue copy) as if it were live.
//
// This is the single shared predicate. It's applied in ONE place that gates all
// of the above — partsWithStatus() forces a pre-launch part's public status to
// "ok" (the same mechanism supplier-mute already uses), so every status-driven
// surface (queues via queueParts, dashboard KPIs, nav badges, topbar counts)
// drops it without any of them forking their own date logic. The part drawer
// and the Model Year page read this predicate directly for their own copy.
//
// Returns false for a blank / invalid / today-or-past date, so parts without a
// start date — or already launched — behave exactly as before.
function isPreLaunch(part) {
  if (!part || !part.transitionStartDate) return false;
  const d = (typeof parseDateLocal === "function")
    ? parseDateLocal(part.transitionStartDate)
    : null;
  if (!d) return false;
  return d.getTime() > TODAY.getTime();
}

// PRE-LAUNCH ORDER-BY — deadline by which a replenishment must be placed
// for a pre-launch part. On-hand-aware, single formula (no min() of two
// constraints):
//
//   Runout-anchored (when daily > 0 AND onHand > 0):
//       orderByDate = projectedRunout − leadDays − safetyDays
//       where projectedRunout = cut-in + workdaysToCalendarDays(
//           onHand / daily, cut-in)
//     A part with 100 units on hand and 1.83/day at cut-in consumes
//     ~55 workdays post-launch → runout ~Dec 21. Order-by = Dec 21
//     minus 8w lead minus safety = late October. This is the "reorder
//     BEFORE post-launch stockout" constraint.
//
//   Launch-anchored fallback (when onHand <= 0 OR daily <= 0):
//       orderByDate = cut-in − leadDays − safetyDays
//     No stock → need arrival AT launch (chain successors, brand-new
//     parts). No rate → conservative (can't project runout, so treat
//     as if arrival needs to land at launch).
//
// Prior formula was min(C1 = cut-in − lead, C2 = runout − lead) with
// C1 gated on "onHand ≤ 0 OR c1 in future" and no safety. That
// over-fired for pre-launch parts with staging stock: any part with
// c1 still in the future (say cut-in Oct 5, 8w lead → c1 = Aug 10)
// would pick c1 as the earlier deadline even though 100 units on
// hand meant no arrival was needed at cut-in. Runout-only fixes that.
//
// Returns { orderByDate, orderByPassed }. Never returns null except
// on !isPreLaunch or unparseable transitionStartDate.
//
// SINGLE SOURCE OF TRUTH: drawer banner + Parts Catalog "ORDER NOW"
// pill + partsWithStatus's _preLaunchOrderBy field + the queue
// admission flag (_forceAdmitAsPreLaunchOrder) all call this or its
// direct field output. Any surface showing a pre-launch order-by MUST
// come here (grep-verifiable).
function preLaunchOrderBy(part) {
  if (!part || !isPreLaunch(part)) return null;
  const startD = (typeof parseDateLocal === "function")
    ? parseDateLocal(part.transitionStartDate)
    : null;
  if (!startD) return null;
  const leadDays = leadTimeDays(part);
  const safetyDays = Number((DB && DB.settings && DB.settings.safetyDays) || 0);
  const daily = Number(part.daily) || 0;
  const onHand = Number(part.onHand) || 0;
  const nowMs = TODAY.getTime();

  let orderByDate;
  if (daily > 0 && onHand > 0) {
    // Runout-anchored. Consume onHand at daily rate starting from
    // cut-in (pre-launch parts hold flat before cut-in per the runway
    // math), workday-convert to calendar days for date arithmetic.
    const coverWorkdays = onHand / daily;
    const coverCalendar = workdaysToCalendarDays(coverWorkdays, startD);
    const runoutD = addDays(startD, coverCalendar);
    orderByDate = addDays(runoutD, -(leadDays + safetyDays));
  } else {
    // Launch-anchored fallback: no stock or no rate.
    orderByDate = addDays(startD, -(leadDays + safetyDays));
  }

  const orderByPassed = orderByDate.getTime() < nowMs;
  return { orderByDate, orderByPassed };
}

// Returns the parts that would appear in an order queue before any
// toolbar/header filters are applied. Callers can narrow further
// (e.g. dashboard wants critical-only; queue applies search/supplier/
// buyer/days-cover filters on top of this).
//
// Rules — kept in lock-step with renderOrderQueueFor's needsOrder:
//   - itemType:
//       passed value  → exact match for that queue (base_bom/options/service)
//       null/undef    → union of all three real queues (isQueueEligible)
//   - !isKit              (kits are tracked separately; can't be ordered)
//   - !phasingOut         (no order to place for a phasing-out part;
//                          the chain's final successor still appears
//                          under its own itemType)
//   - status in { critical, warning }
//   - status here is the effective status from partsWithStatus, which
//     already forces muted-supplier parts to "ok" — so muted parts
//     naturally drop out without an extra check.
//
// queueParts() (no arg) === union of queueParts("base_bom"), queueParts("options"),
// queueParts("service") — same predicate, no untagged leakage.
// opts.parts (OPTIONAL) -> shadow admission via partsWithStatus({ parts }).
// Same filters, same gates; only the parts array differs.
function queueParts(itemType, opts) {
  let stats = partsWithStatus(opts);
  // Route-param compare normalized on both sides so case/whitespace variants
  // (e.g. a part tagged "Service") still route to the intended queue.
  const _wantType = String(itemType || "").toLowerCase().trim();
  if (_wantType) stats = stats.filter(p => String(p.itemType || "").toLowerCase().trim() === _wantType);
  else stats = stats.filter(p => isQueueEligible(p));
  stats = stats.filter(p => !p.isKit);
  // Admission: critical / warning as always, PLUS
  //   - Sensourcing base_bom rows force-admitted as RELEASE (blanket-
  //     aware runout inside 21d trigger, blanket present, no normal PO).
  //     Force-admit is populated only for cycled Sensourcing rows in
  //     partsWithStatus. Blanket-covered Sensourcing parts outside the
  //     21d window stay SILENT — the drawer's chain-reorder-by copy is
  //     the only signal until RELEASE fires.
  //   - PRE-LAUNCH base_bom rows force-admitted when their order-by
  //     has passed with NO covering supply (no open PO, no blanket).
  //     Fills the gap that left MY27 successors unordered at 0/0
  //     through their entire order window. Blanket-covered pre-launch
  //     parts are handled by the RELEASE tier above; PO-covered ones
  //     are already ordered. The status/urgency elevation happens in
  //     partsWithStatus (status="critical"), so the status-based check
  //     also admits — the flag is kept in the filter as defense-in-
  //     depth (if someone later reverts the status elevation, the flag
  //     still admits).
  return stats.filter(p => {
    if (p.phasingOut) return false;
    // v-handoff: BROKEN chain handoffs are routed to Coverage Gaps ›
    // Transition gaps instead of the queue (see evaluateChainHandoff),
    // unless the operator overrode via "Move to Base BOM Queue".
    // Non-chain parts never carry the flag, so their admission is
    // byte-identical to before.
    if (p._brokenHandoff) return false;
    // v-blanket-queue: for a blanket-supplier part the release decision
    // is AUTHORITATIVE, because "do I need to act" is answered by the
    // blanket's release window, not by lead-time reorder math.
    //   release → admit (even when normal rules would stay quiet)
    //   silent  → suppress (even when normal rules say warning/critical)
    //   order   → no active blanket; fall through to normal rules
    // v-frame-queue: for the six frames the frame schedule is
    // AUTHORITATIVE -- admitted only when open POs do not cover the
    // locked weeks (frameQueueDecision); never on days-of-cover, status,
    // cycle or blanket rules. Mirror not loaded -> suppressed.
    // Non-frame parts carry no _frameQueue and are unaffected.
    const fq = p._frameQueue;
    if (fq && fq.admitOverride === true) return true;
    if (fq && fq.admitOverride === false) return false;
    // Non-blanket parts carry no _blanketQueue and are unaffected.
    const bq = p._blanketQueue;
    if (bq && bq.admitOverride === true) return true;
    if (bq && bq.admitOverride === false) return false;
    // Order queue = parts with something to BUY. A critical/warning part
    // whose suggested qty is 0 is covered by QUANTITY (enough on hand +
    // on PO) and is only short on TIMING — a PO lands after a brief
    // runout. There is nothing to order, so it does not belong here as a
    // $0 line; the arrival-vs-runout gap is surfaced by Coverage Gaps
    // (computeCoverageGaps / projectOnHand). Pre-launch force-admit keeps
    // its own admission (it is specifically a BUY signal); blanket
    // overrides already returned above and are unaffected.
    const _hasQtyToOrder = (Number(p._suggestedQty) || 0) > 0;
    // v-cycle-admit: a cycled-supplier part that must go on the UPCOMING
    // cycle order (inside the lead-in window, and the cycle after this
    // one lands too late) is admitted even at status OK — it has
    // something to buy and one date to buy it on. Still a BUY signal, so
    // the qty gate applies: cycle qty 0 means the cycle order needs
    // nothing for this part. Blanket decisions above keep authority
    // (a blanket-covered cycled part stays on the release path); mute,
    // phasing-out and broken handoffs were excluded above. Non-cycled
    // parts never carry _cycleDue, so their admission is unchanged.
    if (p._cycleDue && _hasQtyToOrder) return true;
    return ((p.status === "critical" || p.status === "warning") && _hasQtyToOrder)
            || p._forceAdmitAsPreLaunchOrder;
  });
}

/* ------------------------------------------------------------------
   v-blanket-queue audit. Counts the three branches and asserts that no
   blanket-supplier part reached the queue without a trigger firing.
   Fired once per session from computeCoverageGaps (js/22), which runs
   on every badge refresh; console-callable as _printSensourcingQueue().
   ------------------------------------------------------------------ */
let _sensourcingQueueReported = false;
// The OLD rule, reproduced from row fields, so the operator print can
// show before/after per part. Two pieces made up "before":
//   (1) blanketReleaseDecision's transition-date branch: need date =
//       transitionStartDate when it is in the future, else runout.
//   (2) the deleted 15-day force-admit: min(runout, transition) <= 15d,
//       onPO === 0, status ok, blanket present.
// Either admitting = "release" before. Read-only; diagnostics only.
function _sensourcingOldRuleBranch(p, bq) {
  if (!bq) return null;
  if (bq.kind === "order") return "order";
  const window = BLANKET_RELEASE_WINDOW_DAYS;
  let transDays = null;
  if (p.transitionStartDate && typeof parseDateLocal === "function") {
    const t = parseDateLocal(p.transitionStartDate);
    if (t && !isNaN(t.getTime()) && t.getTime() > TODAY.getTime()) transDays = Math.round((t.getTime() - TODAY.getTime()) / DAY_MS);
  }
  const cover = Number.isFinite(bq.cover) ? bq.cover : null;
  const oldNeed = transDays !== null ? transDays : cover;
  const oldNeedFires = oldNeed !== null && oldNeed <= window;
  const expiryFires = bq.daysToExpiry !== null && bq.daysToExpiry !== undefined && bq.daysToExpiry <= window;
  if (oldNeedFires || expiryFires) return "release";
  // (2) the 15-day force-admit
  const openCover = Number.isFinite(p._openDaysOfCover) ? p._openDaysOfCover : (cover === null ? Infinity : cover);
  const minTrig = Math.min(Number.isFinite(openCover) ? openCover : Infinity, transDays === null ? Infinity : transDays);
  if ((p.onPO || 0) === 0 && p.status === "ok" && Number.isFinite(minTrig) && minTrig <= 15) return "release";
  return "silent";
}

// v-blanket-queue audit, both directions:
//   FORWARD  no blanket-supplier part reaches the queue without a fired
//            trigger (or the no-blanket ORDER path).
//   INVERSE  every blanket-supplier part with an active blanket whose
//            finite cover <= window OR daysToExpiry <= window IS admitted.
// A miss in either direction is a console.error naming the pn.
function sensourcingQueueAudit() {
  const stats = (typeof partsWithStatus === "function") ? partsWithStatus() : [];
  const queued = new Set(((typeof queueParts === "function") ? queueParts("base_bom") : []).map(p => p && p.pn));
  const window = BLANKET_RELEASE_WINDOW_DAYS;
  let scanned = 0, release = 0, order = 0, silent = 0;
  const violations = [];
  const inverseMisses = [];
  const rows = [];          // queued rows (as before)
  const population = [];    // EVERY Sensourcing part, for the operator print
  for (const p of stats) {
    const bq = p && p._blanketQueue;
    if (!bq) continue;
    scanned++;
    const inQueue = queued.has(p.pn);
    if (bq.kind === "silent") silent++;
    else if (inQueue && bq.kind === "release") release++;
    else if (inQueue && bq.kind === "order") order++;

    const coverTxt = bq.cover == null ? "∞" : bq.cover;
    const expTxt = bq.daysToExpiry == null ? "-" : bq.daysToExpiry;
    const oldBranch = _sensourcingOldRuleBranch(p, bq);
    population.push({
      pn: p.pn, supplier: p.supplier || "-", cover: coverTxt, daysToExpiry: expTxt,
      branch: bq.kind, reason: bq.triggerReason || (bq.kind === "silent" ? "covered" : "-"),
      daysToTrigger: bq.daysToTrigger == null ? "-" : bq.daysToTrigger,
      inQueue, blanket: bq.blanketPo || "-", open: bq.blanketOpen || 0,
      before: oldBranch, changed: oldBranch !== bq.kind ? (bq.kind === "release" ? "APPEARS" : "DISAPPEARS") : "",
    });

    if (inQueue) {
      rows.push({
        pn: p.pn, kind: bq.kind, qty: bq.qty,
        blanket: bq.blanketPo || "-", open: bq.blanketOpen || 0,
        trigger: bq.triggerReason || "-",
        daysToTrigger: bq.daysToTrigger == null ? "-" : bq.daysToTrigger,
        action: bq.action,
      });
      if (bq.kind === "silent") {
        violations.push(`${p.pn}: in Base BOM Queue but decision is SILENT (${bq.why || "no trigger"})`);
      } else if (bq.kind === "release" && bq.daysToTrigger == null) {
        violations.push(`${p.pn}: admitted as RELEASE but no trigger date resolved`);
      }
    }

    // INVERSE: inside the window on either number => must be admitted.
    if (bq.hasActiveBlanket) {
      const coverIn = Number.isFinite(bq.cover) && bq.cover <= window;
      const expiryIn = bq.daysToExpiry != null && bq.daysToExpiry <= window;
      if ((coverIn || expiryIn) && !inQueue) {
        inverseMisses.push(`${p.pn}: cover ${coverTxt}d / expiry ${expTxt}d inside the ${window}d window but NOT admitted (decision ${bq.kind}${bq.why ? " — " + bq.why : ""})`);
      }
    }
  }
  for (const m of inverseMisses) console.error(`[sensourcing-queue] INVERSE MISS ${m}`);
  return { scanned, release, order, silent, violations, inverseMisses, rows, population };
}

// Operator print: the WHOLE Sensourcing population -- pn, cover,
// daysToExpiry, branch, reason -- plus what the old rule would have
// done, so every row that appears or disappears carries the number
// that justifies it.
function _printSensourcingQueue() {
  const a = sensourcingQueueAudit();
  console.info(`[sensourcing-queue] ${a.scanned} Sensourcing parts scanned · ${a.release} admitted (release), ${a.order} admitted (order — no blanket), ${a.silent} silent (blanket covers) · window ${BLANKET_RELEASE_WINDOW_DAYS}d`);
  if (a.population.length) console.table(a.population);
  const changed = a.population.filter(r => r.changed);
  if (changed.length) {
    console.info(`[sensourcing-queue] ${changed.length} row(s) differ from the old rule:`);
    console.table(changed.map(r => ({ pn: r.pn, before: r.before, after: r.branch, change: r.changed, cover: r.cover, daysToExpiry: r.daysToExpiry, reason: r.reason })));
  } else {
    console.info("[sensourcing-queue] no row differs from the old rule");
  }
  if (a.violations.length) {
    console.error(`[sensourcing-queue] FORWARD violations: ${a.violations.length}\n  ` + a.violations.join("\n  "));
  } else {
    console.info("[sensourcing-queue] forward: none — every queued Sensourcing part has a fired trigger or no blanket");
  }
  if (a.inverseMisses.length) {
    console.error(`[sensourcing-queue] INVERSE misses: ${a.inverseMisses.length}\n  ` + a.inverseMisses.join("\n  "));
  } else {
    console.info(`[sensourcing-queue] inverse: none — every part inside the ${BLANKET_RELEASE_WINDOW_DAYS}d window on cover or expiry is admitted`);
  }
  return a;
}

/* ============================================================
   AUDIT
   ============================================================ */
function logAudit(type, msg, detail = {}) {
  DB.audit.unshift({
    id: "audit_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8),
    ts: new Date().toISOString(),
    type, msg, detail,
  });
  // cap audit log
  if (DB.audit.length > 2000) DB.audit.length = 2000;
}
