# Dashboard flow audit

What the four everyday tasks cost on the dashboard, before and after the changes of 5 Dec 2026, and the
budget each one should stay within. Counts are **traced** from the code (`web/src/core.js` navigation,
`Shell.jsx`, the screens), not measured with a walked browser session. Persona: a returning user with
the page open at its top. Phone counts taps; desktop counts clicks and gives a Keystroke-Level Model
time (M 1.35 s, P 1.1 s, B 0.1 s, H 0.4 s, K 0.28 s). KLM models an expert making no errors, so use it
to compare versions, not to promise a duration.

## 1. See where this month's money went

| # | Screen | Action | Phone before | Phone after | Desktop before | Desktop after |
|---|---|---|---|---|---|---|
| 1 | page | tap the Cash flow tab | 1 | 1 | 0 (pane already shows spends) | 0 |
| 2 | Cash flow | open the period control | 1 | 0 (period remembered) | 1 | 0 |
| 3 | period panel | pick 1M | 1 | 0 | 1 | 0 |
| 4 | Cash flow | tap the spends row | 1 | 1 | 0 | 0 |
| | **Total** | | **4 taps** | **2 taps** | **2 clicks, 5.3 s** | **0 clicks** |

The first visit still costs the before column: the period starts at "all time" until one is picked.

## 2. Re-tag a transaction

| # | Screen | Action | Phone | Desktop |
|---|---|---|---|---|
| 1 | Transactions | tap the row | 1 | 1 |
| 2 | transaction | tap the category pill | 1 | 1 |
| 3 | transaction | Confirm | 1 | 1 |
| | **Total** | | **3 taps** | **3 clicks, 7.95 s** |

Unchanged. Applying the tag on the pill tap would save one step, but a tag is remembered for every row
of that merchant, so the confirmation is kept.

## 3. Find one transaction by merchant (6 characters typed)

| # | Screen | Action | Phone | Desktop before | Desktop after |
|---|---|---|---|---|---|
| 1 | Transactions | open search | 1 tap | click, 2.65 s | press `/`, 1.63 s |
| 2 | search | type the merchant (the field focuses itself) | 6 chars | 3.43 s | 3.03 s |
| 3 | search | tap the row | 1 tap | 3.05 s | 3.05 s |
| | **Total** | | **2 taps + 6 chars** | **2 clicks, 9.13 s** | **1 click, 7.71 s** |

With several accounts the Transactions heading is below the first screen on a phone, which adds one tap
on the tab.

## 4. Check when a recurring payment is next due

| # | Screen | Action | Before | After |
|---|---|---|---|---|
| 1 | page | tap the Recurring tab | 1 | 1 |
| 2 | Recurring | step the card with Next until the payment shows | 0 to n−1 | 0 (each row shows "next ~date") |
| | **Total** | | **1 to n taps** (5 for the fifth payment) | **1 tap** |

## What changed

| Change | Saves | Trade-off |
|---|---|---|
| The period is remembered between visits (`sl-period` in localStorage) | 2 taps on task 1, every visit | A returning user sees their last period, not "all time"; the period pill always names it |
| Each recurring row shows its next expected date | up to n−1 taps on task 4 | The row no longer shows the usual day of the month; the date implies it |
| `/` opens search, `Esc` goes back | 1 click, 1.4 s on task 3 (desktop) | None; the keys are ignored while typing in a field |
| Desktop pane starts on the spends breakdown | 2 clicks on task 1 (desktop) | The pane shows spends until something else is opened |

## Budget

| Task | Phone taps | Desktop clicks | Fields |
|---|---|---|---|
| 1. Where this month's money went (returning) | 2 | 0 | 0 |
| 2. Re-tag a transaction | 3 | 3 | 0 |
| 3. Find a transaction by merchant | 3 | 1 | 1 |
| 4. Next due date of a recurring payment | 1 | 1 | 0 |

These budgets are not enforced by a test yet. Doing so needs a browser test runner (Playwright), which
the project does not have.

## Not verified

- No count was measured in a running browser; all are traced from the code.
- Phone times are not given: the KLM values are for mouse and keyboard.
