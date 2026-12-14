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

## Known limits

- **The GI is heavy.** Its screen cannot produce a record count, and a test call to its OData feed from a signed-in browser got no answer in 150 seconds on 12/14. That may be how the browser session authenticates rather than the feed itself, but the first Sync now is the real test. Every request has a 100-second limit and a stopped run leaves its reason on the tab.

- **History starts 1/1/2026** until the GI's date filter is pushed back to go-live. Every verdict is marked low confidence with "History incomplete" until `INV_WATCH_HISTORY_COMPLETE=1` is set (and `INV_WATCH_HISTORY_START` to the new date before the first sync).
- **Production order materials (GI641759) are not synced yet.** "Used, not recorded" is called from repeat adjust-outs, not from built-versus-issued.
- **Hold balance comes from the transaction ledger,** not from a location snapshot, so it is only as complete as the history.

## Tests

```
NODE_PATH=<folder with @supabase/supabase-js> node --test test/*.test.js
```
