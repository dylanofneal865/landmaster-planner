# Adjustments & Holds: go-live steps

The tab takes the Inventory Reconciliation slot in the sidebar. Until the steps below are done it shows a setup notice and nothing else changes.

## What was added

| File | What it is |
|---|---|
| `js/29-page-inv-watch.js` | The tab |
| `lib/inv-watch-engine.js` | Triggers, investigation, verdicts, email wording, fixed check |
| `netlify/functions/inv-watch-sync.js` | 15-minute tick; hands off to the background run |
| `netlify/functions/inv-watch-sync-background.js` | The pull from Acumatica and the flag pass |
| `netlify/functions/inv-watch-probe.js` | Read-only feed check |
| `netlify/functions/inv-watch-write.js` | Status changes (emailed, reason, close, reopen) |
| `sql/inv-watch.sql` | Three new tables |
| `test/` | Engine, sync and writer tests |

Changed: one sidebar button and two script tags in `index.html`, one schedule stanza in `netlify.toml`. No other existing file is touched. `js/26-page-cycle-counts.js` stays loaded because the Backup Buy Queue, the part drawer and Flag for count use it; its page is still reachable from **Count ledger** on the new tab.

## Steps, in order

1. **Run `sql/inv-watch.sql`** in the Supabase SQL editor. New tables only.
2. **Deploy.** No new environment variables are required. Optional ones are listed at the top of `inv-watch-sync.js`. Deploying pulls nothing: the sync stays off until step 4.
3. **Open the tab and press Check Acumatica feed.** Nothing is written. Confirm:
   - every field in `fieldMap` is filled and `notFound` is empty or harmless;
   - `docTypes` shows adjustments and transfers under names the engine reads (`kinds` has `adjustment` and `transfer`);
   - `transfersSample` shows either a To Location on the out-line or a second in-line.
4. **Press Sync now.** This turns the sync on and starts the first load: about 325k lines, one week at a time. How many runs it takes depends on how fast the GI answers; the tab shows how far it has loaded, and a run that is cut short picks up at the same page. After that it runs every 15 minutes. If the GI answers slowly, set `INV_WATCH_PAGE_SIZE` lower (default 1000).
5. **Set Send to** on the tab to the inventory address.
6. **Acceptance check** before any email goes to inventory. Compare the tab against the manual digs:

| Part | What the manual dig found |
|---|---|
| 18362-2 | WIA00001929 on 10/13 added 132 at LM0301 with no receipt or transfer behind it |
| 18328 | Only 45 ever received. CIA00000896 (+68, LM0407) and CIA00001960 (+13, LM0403) added 81. WIR000039381 moved 27 to INVHOLD |
| 18175 | WIR000040984 on 11/17 moved 172 from RMSTOR-LM to INVHOLD. Receipt RC000006213 was 170 |
| 18199-2 | 44 moved to INVHOLD on 11/30. 26 traced to rack LM0101 and looked real; 18 went back to a July count problem |
| 19797 | 13 in INVHOLD, about 4 looked real |
| 18391 | System showed 61 on 11/11 with 3 on the line |

   Flags are only opened for the last 30 days, so for older documents open the part's flag drawer and read the totals and ledger, or query `inv_transactions` for the part.

## First live load, 12/14/2026

Run from the deploy preview before merging.

- **Feed:** every column mapped. Transfers come as two lines (out-line with To Location, in-line at the destination). Adjust-outs come as negative Qty with Direction +1. The reason for an adjustment is the document description; the reason code is always INADJUST.
- **Load:** 356,365 lines from 1/1/2026 in two runs.
- **Flags:** 275 open for 11/14 to 12/14 on parts the planner buys or builds with; 249 once flags under $50 are dropped (cheap hardware was crowding the top).

Checked against the manual digs by running the engine over each part's real lines:

| Part | Manual dig | Engine on live data |
|---|---|---|
| 18362-2 | WIA00001929 added 132 at LM0301 with nothing behind it | Same. The 132 moved LM0301 to INVHOLD on WIR000039708 trace to it (129 of 132) |
| 18328 | 81 added by CIA00000896 and CIA00001960; 27 in INVHOLD likely not real | Same 81. 20 of the 27 trace to the adjust-ins |
| 18199-2 | 26 from rack LM0101 looked real | 26 covered by receipts, and since moved back out of hold |
| 19797 | About 4 of 13 in hold looked real | The 4 moved on WIR000041898 are covered by receipts |
| 18391 | 9 in INVHOLD; system far above the line | Hold balance 9. WIA00000918 added 33 at LM0528 with nothing behind it |
| 18175 | 172 moved to INVHOLD matched receipt RC000006213 (170), so probably real | **Differs.** CIA00001299 adjusted in 173 on 6/25, eight days after RC000006213 received 170 on 6/17. 145 of the 172 trace to adjustments |

## Known limits

- **The GI's OData feed answers in a few seconds a page from Netlify.** A test call from a signed-in browser session hung; that was the session, not the feed. Every request still has a 100-second limit.
- **History starts 1/1/2026** until the GI's date filter is pushed back to go-live. Every verdict is marked low confidence with "History incomplete" until `INV_WATCH_HISTORY_COMPLETE=1` is set (and `INV_WATCH_HISTORY_START` to the new date before the first sync).
- **Flags open only for planner item types base_bom, options, service and kit.** Finished units and do-not-order items are stored but not flagged (`INV_WATCH_FLAG_ITEM_TYPES`).
- **Production order materials (GI641759) are not synced yet.** "Used, not recorded" is called from repeat adjust-outs, not from built-versus-issued.
- **Hold balance comes from the transaction ledger,** not from a location snapshot, so it is only as complete as the history.

## Tests

```
NODE_PATH=<folder with @supabase/supabase-js> node --test test/*.test.js
```

## Daily email (automated)

The sync builds the day's email on every run and stores it whole in
`inv_watch_state` key `digest` (subject, body, addresses, and the flag
behind each numbered line). It picks:

- up to 10 new flags, fewest days of cover first, then dollars
- flags sent 3+ workdays ago with no reason back (follow-up, at most two)
- flags answered a week ago that Acumatica still shows (asked again weekly)

After two follow-ups with no reason, a flag stops going to inventory and
is listed for purchasing instead (`digest.forOwner`).

Whatever sends the email (a scheduled Claude task today) never edits a
flag. It only inserts rows into `inv_watch_inbox`:

| action | meaning |
|---|---|
| `emailed` | the flag went out in the daily email |
| `followup` | it went out again |
| `answer` | inventory's reason, in their words (`text`) |
| `digest_drafted`, `digest_sent`, `reply_seen` | the task's own bookkeeping; the sync leaves these alone |

The sync applies `emailed` / `followup` / `answer` through the same rules
as the tab: a reason is required, a closed flag is not touched, and a
flag closes only when it has a reason and Acumatica shows the fix.

The addresses come from Send to / CC on the tab (stored in
`inv_watch_state.config.contacts`).

## What the page is for (rework, 12/15/2026)

Not running out of a part because of a transfer or an adjustment.

**Line at risk.** The inventory sync stores what is physically in the
warehouse per part and what sits in each usable location. The difference
is stock that is in the building but cannot be used (hold, mostly). The
view `inv_watch_stuck` works that out and lines it up with the hold
ledger and the last transfer into hold. `riskOf()` in the engine then
grades each part the planner buys or builds with:

| Level | Rule (cover = available / use per workday) |
|---|---|
| out | nothing available, and the stuck stock would put at least a day back |
| urgent | 5 workdays of cover or less |
| short | cover under the lead time (or under 10 days when the lead time is shorter) |

A part used less than once in about ten days is never graded above
short. Open POs are not part of the grade; the page shows the next PO
beside it. This does not depend on how far back the transaction history
goes.

**Adjusted in, not counted.** Every open adjust-in, with the days of
cover the part would have if those pieces are not really there.

**Documents.** Every adjustment and hold move since `config.flagStart`
(a fixed date; nothing older is ever listed), one row per document. A
move into hold or an adjust-out is flagged at $50 and up, or at any
value when the part is thin (cover under the lead time) and the quantity
is at least a day of use.

No verdict labels are shown and no email quotes a receipt. The verdict
logic still decides which adjustments are quiet (count-backed,
corrections).

A part the line needs with no open hold-move flag gets a flag of type
`STUCK` so there is something to mark as sent and to record the reason
against. It closes when a reason is in and nothing is stuck any more.

The daily email leads with "Needed on the line now" (out and urgent
parts, repeated every day until fixed), then one numbered item per
document. Each stored line carries `keys` (every flag it covers) and
`action` (`emailed` the first time, `followup` after).

## Draft selected, and replies to emails drafted from the tab (12/15/2026)

Every row on In hold now, Documents and Adjusted in has a tick-box. Ticks
stay as you switch tabs; **Draft selected** puts everything ticked into
one numbered email (parts in hold, then documents, then adjust-ins), up
to 50 items. Its subject ends with the date and time so a reply can be
told apart from the daily email. A part nobody had flagged starts being
tracked when it is asked about (writer op `askStuck`).

Every email drafted from the tab (one part, one document, a selection,
or today's email) is kept in `inv_watch_inbox` as `manual_sent`, word
for word with the flags behind each line (writer op `recordSent`). The
scheduled task matches inventory's replies to those subjects and files
the reasons the same way it does for the daily email.

A mailto link longer than about 1,900 characters opens with the address
and subject only and puts the body on the clipboard, because Outlook
cuts long links off.

## 12/15 (later): emails ask inventory to locate the parts; feeds shown live

**Emails.** Every email now opens with one ask, by what is in it:
"Can you please locate the parts below and let me know why they were moved?
If they are located, move them back so they show as available." (count and why
for adjust-ins, why for adjust-outs, both for a mix). Each item is the part
number and description, then one line of facts:

    53U00001 - CLIP, 5/8 E-CLIP STEERING SHAFT
    600 in INVHOLD, moved from LM0417 on 12/14 on WIR000043929. 0 available, needed today.

Documents list each part with its description and from-location. Subjects
for hold-only emails start "Please locate" (single part, document, or
"Please locate - N parts in hold - M/D h:mm PM" from Draft selected). The
daily email's subject is unchanged. The from/to of the last move into hold
comes from two new columns on inv_watch_stuck (last_in_from, last_in_to);
until the view has them, the line reads "600 in hold, moved on ...".

**Live from Acumatica.** The tab shows when each feed last read Acumatica
(transactions, stock by location), refreshes itself every 2 minutes, and
shows a red banner if a feed stops (transactions over 30 minutes, stock by
location over 15). Sync now waits for the read to finish and reloads. The
transaction read runs every 5 minutes (was 15).

**Buy queues.** Order, Base BOM, Options and Service queues show a small
"600 in hold" pill next to a part with stock in hold. It is a flag only:
on hand and available are not changed. Clicking it opens the part here.

## Count checks (12/31/2026)

`lib/inv-count-checks.js` looks at adjustments and hold moves from the last
45 days and opens a flag of type `COUNT_CHECK` (key `ref::part::COUNT`) when
a balance is most likely wrong: posted twice, counted on top, swapped, found
but still in hold, same stock in two locations, removed with nothing behind
it, or a warehouse total that does not fit receipts less usage.

- **Settings:** `DEFAULTS.countCheck` in `lib/inv-watch-engine.js` (10 pieces
  AND 20%, 45 days, 15 items). Raise `COUNT_RULES_VERSION` in the sync when a
  rule changes so every part is looked at again.
- **Balances** walk back from what `part_locations` shows now. The total
  check runs only when the part's ledger adds up to the warehouse total.
- **When:** inside the existing sync, only for parts with new transactions. A
  part whose newest line is under 15 minutes old waits for the next run. The
  first run after deploy looks at every candidate part once.
- **Closing:** a reply never closes one. A later adjustment or transfer that
  fixes the balance does, or a person on the tab. One nobody was asked about
  is withdrawn if it stops being true.
- Any part the planner knows is checked, do-not-order parts included.

**The daily email now has two sections,** Needed on the line and Please
count. Hold moves, adjustments and follow-ups stay on the tab and nothing on
the tab closes because of that. An unanswered count goes back in the next
email with "Asked before, on M/D." The digest also stores `sheet`, which
`tools/count-sheet.py` prints as the count sheet PDF.

## The page (12/31/2026): Count Checks replaces Adjustments & Holds

Same route (`inv-watch`), new page: Needed on the line, Please count,
Counted but not fixed, and Closed. The In hold list, Adjusted in, Documents,
Draft selected and By person are gone. The sync still records those flags,
because Needed on the line is built from them. Email and page share one order
(`countOrder`): removals and total checks last, then biggest percent off.
The old page read only the newest 1,000 open flags; reads are now paged.
