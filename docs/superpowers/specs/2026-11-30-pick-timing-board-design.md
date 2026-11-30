# Pick Timing Board and Stat Retirement — Design

**Date:** 2026-11-30
**Status:** Approved by the owner 2026-11-30
**Supersedes:** the ranking role of `2026-08-01-card-worth-model-design.md` and
`2026-08-02-desire-metric-design.md` (Worth, PVI, Desire, `pick_value`,
`first_pick_score`). Those specs stay in the repo as history.

## Why

The worth model's validation fell from pooled ρ 0.16 to 0.05 once the September
and October decklists were ingested. A three-stage review (2026-11-30, run
offline on a database snapshot) found the cause was not a bug: the app's stats
split into two groups.

**Stats about what drafters do hold up.** Pick Score predicts the next
session's pick order (walk-forward Spearman 0.68 [0.65, 0.70] over 29 pods).
The lognormal "taken before your next turn" probability is close to calibrated
below about 0.3. Play rate persists between sessions (correlation 0.59).

**Stats about which cards win do not.** With 306 decklists, a card's win rate
cannot be told apart from luck:

- Reassigning decks to random seats within each draft (300 shuffles) reproduces
  the model's card-quality spread: 2.57% real vs 2.52% [1.93, 3.07] shuffled.
  The count of cards rated +2% or better is 40 real vs 41 [9, 75] shuffled.
- A card's worth does not predict its later win rate (walk-forward slope
  −0.00 [−0.37, 0.37]; 1.0 would be perfect).
- The real spread between cards beyond price is 0 to about 1.7 points; a
  typical card's win rate carries about ±8 points of uncertainty. Pinning one
  card down needs it in roughly 400 decks; cards are in 20 to 30.
- The overdue floor (`overdueDanger`) says 86–98% where 15–19% happens.

The owner's goal is unchanged: draw on the player pool's experience to decide
what to take, and above all to know **what can be floated** — which cards will
still be there next turn. That is a timing question, and timing is the part
the data can answer and can be tested on thousands of picks per session.

## Goals

1. Show, for every card, **when it usually goes** as a range, not one number.
2. Show, for every available card, **the chance it is gone before the viewer's
   next pick**, using measured frequencies.
3. Show, for a card, the **cards it has most often been played with**, and
   whether they are still available.
4. Show an **off-color count** for the deck being built.
5. Replace `pnpm worth:validate` with a **session report** that tests every
   displayed prediction walk-forward and exits non-zero when one fails.
6. **Retire** every stat that rests on per-card win rates beyond price.
7. Fix the Pick Score artifact that scores an opted-out seat's cards as
   "nobody took it".

## Non-goals

- No quality number per card. No replacement for Worth.
- No single "cost of passing" score (considered and declined; see Approaches).
- No "fit" or partner term in any ranking. Deck coherence did not predict wins
  (ρ 0.05 [−0.10, 0.19]); the partner list is a description only.
- No correction of the win-rate intervals shown in the modal (they are about
  1.3× too narrow because a deck's games are not independent). Follow-up.
- No production exposure of anything new (see Constraints).
- No trend or "rising/falling" flag. Recent sessions alone predict worse than
  the long-run score; the session report's movers list covers this instead.

## Anti-goals

- A number that looks like a probability but is a policy. The overdue floor
  was that. Every displayed percentage must be a measured frequency that the
  session report checks.
- A validation that cannot fail. The old script always exited 0; its pin was a
  doc comment nothing enforced, and a threshold chosen after seeing the result
  cannot decide anything. Every tolerance in §6 is fixed in this document,
  before the first run.
- A description presented as a prediction. The partner list and off-color
  count are labelled as what was played, not what wins.

## Constraints

- **Privacy.** Seats only, no cross-draft identity. Opted-out seats have no
  picks or decks stored. Nothing here may infer or reveal what an opted-out
  seat took.
- **Visibility (owner-approved 2026-11-30).** Everything new is local-only,
  gated the way Desire is today: `NODE_ENV !== "production"` on routes and
  `isLocalClient()` on the client. The public site changes in one way only:
  Pick Score values shift slightly from the artifact fix.
- **Turso read volume.** New server data follows the existing pattern: one
  bulk dev-only fetch, memoized on a hash that changes only when its inputs do.
- **Quality gates.** `pnpm precommit` (typecheck, lint, knip, unit, e2e) must
  pass; knip allows no unused exports, so retirements and replacements land
  together.
- **Two repos.** `read-the-bones` and `rtb-mcp-server` (whose
  `skill/SKILL.md` is the source of the `mtg-roto-draft` skill).

## Approaches

Three were laid out; the owner picked the second.

1. **Timing board only.** Usual range and gone-by-next-pick, retire the rest.
   Smallest and fully provable, but drops the partner list the owner asked for.
2. **Timing board plus deck helpers (chosen).** Adds the partner list and the
   off-color count, labelled as descriptions. Gives the float information and
   the "goes well with" view while keeping predictions and descriptions apart.
3. **Timing board plus a single "cost of passing" score** (price as value ×
   chance gone). One number to sort by, but the value half restates the
   group's opinion and the product can only be validated in halves — the same
   shape that let Desire overstate what it knew.

## Design

### 1. Timing model

A pure module (working name `src/core/pickTiming.ts`) replaces
`worthModel.ts`. It keeps the lognormal pick-position functions that already
exist there (`pickCdf`, `danger`) and adds per-card spread.

- **Center.** The card's Pick Score (geomean), unchanged in definition.
- **Per-card spread.** `s_c` = weighted SD of ln(position) over the card's
  Pick Score observations (same weights as Pick Score, and including the
  unpicked-at-pool-size observations, as the evidence did). Shrunk toward the
  pooled spread: `σ_c² = (k·σ_pooled² + W·s_c²) / (k + W)`, `W` = the card's
  total observation weight, `k = 3`. `σ_pooled` is computed as `worth.ts`
  computes `sigma` today.
  *Evidence:* scatter is a stable card trait (walk-forward Spearman 0.46
  [0.41, 0.50]; 0.22 after controlling for price). Per-card spread beat pooled
  spread in every population tested (log loss 0.188 vs 0.200; paired
  difference −0.012 [−0.021, −0.005]). At a predicted 85%, cards were taken
  81% of the time, against 54% with pooled spread.
- **Usual range.** The 10th to 90th percentile of the card's lognormal:
  `geomean × exp(±1.2816·σ_c)`, clipped to `[1, total picks]`. Read as "four
  times in five it goes inside this range". *Not yet measured:* the plan's
  first task is to measure walk-forward coverage for both the lognormal range
  and weighted empirical quantiles of the card's own observations. The one
  whose pooled coverage is closer to 80% is used; it must then pass the fixed
  gate in §6.
- **Gone by next pick.** `danger(n, window, geomean, σ_c)`, where `n` is the
  current pick and `window` is the number of picks strictly between now and
  the viewing seat's next turn: `picksUntilNextTurn − 1`, as
  `rankedAvailable.ts` already computes it (the seat's own next pick is not a
  chance for someone else to take the card; a window of 0 gives 0%). With no
  seat selected, `picksUntilNextTurn` is taken as `2 × numSeats`. With no
  draft in progress, `n = 1`. The existing local "Set pick to" override stays
  and now drives this column.
- **Copies.** Both columns describe a card's **first copy**, which is what the
  evidence measured. Once the first copy of a multi-copy card is taken,
  gone-by-next-pick shows "—" for the remaining copy; there is no tested
  model for later copies.
- **Draft selection.** The usual range is centred on the Pick Score shown
  beside it, so spread is computed in the same pass, over the same selected
  drafts, as that Pick Score. The ranked endpoint computes both over all
  stats-phase drafts, as it does for its geomean today.
- **Overdue cards.** A card is overdue when `pickCdf(n) ≥ 0.5` (it is past its
  usual position). For overdue cards the model's number is replaced by a
  **measured take rate** for overdue cards at that horizon, estimated from
  past drafts and flagged `overdue`. *Evidence:* overdue cards are taken
  within one snake turn about 15% of the time, and no predictor tried
  separates them further (observed survival ran only 0.76–0.87 across model
  deciles). The rate must depend on `h`; how (a per-pick hazard, or a table by
  horizon bucket) is the builder's choice, subject to the gate in §6.
- **`overdueDanger` and `actBy` are deleted.** The owner ruled on 2026-11-30
  that the measured probability replaces the floor.

### 2. Card table

Local-only columns replacing Worth, PVI and Desire:

```
Card                      P#   Usual range   Gone by next pick
Phelia, Exuberant Sheph.  38   24–61         71%
Glimmer Lens             142   88–230         9%
Swords to Plowshares       3   1–6           15% (overdue)
```

- Usual range sorts by its low end. Gone-by-next-pick sorts numerically.
- The column header carries the evaluation pick, as "Desire (n)" does today.
- Cards with no Pick Score show "—" in both columns.
- The table container keeps the local-only widening it has today.

### 3. Card modal

- The dev-only "Worth Model" block (Worth, PVI, Games and Desire rows) and
  the "Desire by Pick" chart are removed. The win-rate (GPWR) row stays.
- A local-only **Played with** section lists the top three partners:

```
Played with            together   status
Overlord of the Mist.  18 of 28   available
Unexpectedly Absent    12 of 28   taken, pick 31
Giver of Runes         13 of 28   available
```

- **Unit.** One maindeck per (draft, seat) in stats-phase drafts; non-land
  cards; card identity by name.
- **Expected co-play.** `e_AB = Σ_c N_c · p_A(c) · p_B(c)` over deck color
  labels `c` from the project's `inferSeatColors`, where `p_X(c)` is the share
  of label-`c` decks containing `X`. This is what "more often than their
  colors explain" means.
- **Ranking (author's call).** By excess decks, `n_AB − e_AB`, among partners
  with `n_AB ≥ 5`. Ranking by lift ratio puts five-deck pairs on top; excess
  favours partners the card is actually seen with. Under it Phelia's top
  partner is Overlord of the Mistmoors (18 together, 11.7 expected).
- **Status** comes from the selected draft: available, taken (with pick
  number), or not in this cube. With no draft selected, the column is omitted.
- Fewer than three qualifying partners: show what qualifies; none: omit the
  section.
- Served by a dev-only route, memoized like `/api/cards/win-stats` (on the
  `deck_hashes` fingerprint — partners change only when decklists do).
- The raw win record stays in the modal, unchanged.

### 4. Deck builder

- A local-only readout: **Off-color cards: N** — non-land maindeck cards whose
  color identity is not contained in the deck's label (`inferDeckColor` on the
  current maindeck; colorless is never off-color).
- The hover Worth/PVI on deck cards is removed.
- *Evidence, stated as a lead:* each off-color maindeck card went with about
  1.5 points lower game win rate [0.75, 2.5], p = 0.007 within draft, one hit
  among 18 models tested. The readout is a neutral count with no advice text.

### 5. Ranked endpoint, MCP server and skill

- `/api/drafts/[id]/available/ranked`: remove the per-card `worth`, `danger`,
  `pick_value`, `color_flag` and `first_pick_score`, the top-level
  `pair_supply`, the `committed_colors` parameter and the `pick_value` /
  `first_pick_score` sort values. Keep the top-level `horizon`. Add
  `usual_range: { low, high }`, `gone_by_next_pick`, `overdue`, and a
  `gone_by_next_pick` sort value, all dev-gated behind the existing
  `include_worth` mechanism (renamed as the builder sees fit). The public sort
  values (`geomean_pick`, `win_rate`, `play_rate`) stay.
- `/api/cards/worth` (which is where `pvi` and `act_by` live) is removed. A
  dev-only route supplies whatever the client cannot compute from the pick
  data it already holds — at minimum the measured overdue take rate.
- `rtb-mcp-server`: `get_worth_table`, `WorthSortKey` and `limitWorthResults`
  in `src/tools.ts` are replaced by a timing-table tool;
  `rank_available_cards` follows the endpoint.
- `skill/SKILL.md`:
  - Remove the worth, pvi, desire/danger, color_flag and pair_supply
    definitions, the "Pick Recommendations (Worth Model)" procedure, the rule
    "NEVER advise waiting on a card because it has already wheeled", the
    advice to gate urgency with win rate, and the advice to compare a card's
    win rate across color filters.
  - Add definitions for usual range, gone-by-next-pick and overdue, including
    the plain statement that an overdue card is still there next turn about
    four times in five and that the user decides whether to take that bet.
  - New recommendation procedure: deck fit and replaceability first (judgment
    from the roto log), then among wanted cards take the one most likely to
    be gone and float the ones likely to wheel. A named-opponent read still
    overrides the market number.
  - Win rate is described as a record with wide uncertainty, never a ranker.

### 6. Session report (replaces `pnpm worth:validate`)

A script (working name `scripts/stats-validate.ts`, `pnpm stats:validate`).
Everything is **walk-forward**: for each session with enough earlier sessions,
fit on drafts dated before it and score that session's drafts.

**Where it runs.** By hand, after a session's picks and decklists are in —
the same moment `worth:validate` was run. It is not part of `precommit` or the
pre-push hook: it needs the database. It loads the stats-phase drafts once and
walks forward in memory, so one run costs one bulk read.

**Gated — the script exits non-zero if any fails.** Every number below is
fixed here, before the first run. Gates are scored on target drafts with
complete pick records (no opted-out seat), because a redacted seat's missing
picks make cards look untaken; drafts with a redacted seat are reported
beside them, ungated.

- **Gone-by-next-pick.** Rows are (target draft, seat turn, available card,
  first copy only): predicted chance the card is taken before that seat's next
  turn, at the seat's real window, against what happened.
  - **Beats the base rate.** The base rate knows the draft stage and the
    window but nothing about the card: the earlier folds' take rate for rows
    in the same (round, window-length bucket). Pooled log loss must be lower
    than the base rate's, with the draft-bootstrap 95% interval of the
    difference excluding zero.
  - **Calibration.** In every predicted band of width 0.1 holding at least 300
    rows, observed take rate within 0.10 of the mean prediction. Overdue rows,
    as one group: within 0.05.
  - **Newest session.** Its log loss is not higher than the base rate's
    (point estimate).
- **Usual range.** Share of picked first copies whose position fell inside
  the stated range: 75–85% pooled, 70–90% for the newest session.

**If gone-by-next-pick fails on the first run**, in this order: (1) pass the
prediction through a monotone recalibration learned on earlier folds only (the
review's `recal_card_sigma`), and re-run the same gates; (2) if that fails
too, the column does not ship — the table gets the usual range only, and the
result goes back to the owner. Tolerances are not widened.

**If the usual range fails** with both the lognormal and the empirical
method, it does not ship either, and the result goes back to the owner.

Thresholds are named constants in the script.

**Reported, not gated:**

- **Pick Score forecast** per session: typical error (mean |ln actual −
  ln predicted|), bias, Spearman. Reference values from the review: 0.397,
  −0.089, 0.679.
- **Biggest movers.** Cards that landed outside their usual range in the same
  direction in every pod of the newest session, with the cross-pod pick-order
  agreement. This is how a group-wide re-rating like August's becomes visible.
- **Tracked leads**, with intervals, so later sessions test them instead of
  being mined: the off-color coefficient (within draft, price-controlled;
  reference −1.65 [−2.57, −0.90]) and the price-to-wins coefficient (deck
  mean ln price; reference −17.5 points per unit [−26.5, −8.3]).

*Would this have caught the August drop?* It would have refused Worth before
August: on pre-August data alone the walk-forward card-level slope was
0.18 [−0.33, 0.69], indistinguishable from zero. The August re-rating itself
moved specific cards, not the average, so it shows in the movers list, not in
an overall error number.

### 7. Retirements

Removed outright, with their tests: the fit, shrinkage, PVI, pair-edge,
`colorFlag`, `pairSupply`, `overdueDanger` and `actBy` parts of
`worthModel.ts`; `stats/worth.ts`; `/api/cards/worth`; `desireCurve.ts` and
`DesireCurveChart.tsx`; the Worth, PVI and Desire columns; the deck-builder
hover worth; `scripts/worth-validate.ts` and its package script; the worth
sections of `read-the-bones/CLAUDE.md` (including its claim that
`worth:validate` "gates on a pinned minimum", which was never true). In
`rtb-mcp-server` the worth content is in `skill/SKILL.md` and `src/tools.ts`
(§5). `todo.md`'s `worth.ts:406` item is closed by §8.

`scripts/export-card-csv.ts` reads the worth table for its card universe and
writes a PVI column and an "Overrated / Underrated" rating built from it. The
rating is exactly the per-card inference the review could not support. See
"Card CSV export" below.

### 8. Pick Score artifact fix

Today a card with no stored pick in a draft gets a half-weight observation at
pool size. In the 12 drafts with an opted-out seat, that seat's cards have no
stored picks, so first-five-round cards show as unpicked 10.2% of the time
there against 0.8% elsewhere.

- **Rule.** A draft with at least one `privacy_opt_outs` row contributes **no**
  unpicked observations. Its real picks count as before.
- **Banned cards.** `stats/pickStats.ts` and `getCards.ts` already drop a
  draft in which the card was banned; `stats/worth.ts` and
  `stats/rankedAvailable.ts` do not. `worth.ts` is retired; the ranked
  endpoint's `geomean_pick` gains the same filter (author's call — it closes
  the `todo.md` item and makes the REST/MCP number agree with the table).
- *Evidence:* walk-forward bias −0.089 → −0.052; error on top-30 cards
  0.632 → 0.613 (−0.019 [−0.028, −0.009]); Spearman −0.003. For wheel
  prediction the corrected center was marginally worse with pooled spread
  (Brier +0.0003); the session report will show the effect with per-card
  spread.
- Observations are assembled in four places today: `stats/pickStats.ts`,
  `stats/worth.ts`, `stats/rankedAvailable.ts`, and `getCards.ts`
  (`buildAllPicks` creates the unpicked pool-size rows that
  `calculateStats.ts` consumes for the main table). The fix must reach every
  surviving site; consolidating them is encouraged.
- This is the one change visible on the public site: the main table's Pick
  Score, and `geomean_pick` on the REST API.

## Card CSV export (owner decision 2026-11-30)

`scripts/export-card-csv.ts` drops the PVI and Rating columns, gains the usual
range, and takes its card universe from the pick data instead of the worth
table.

## Left to the builder

- Module, route, tool and script names.
- How the overdue take rate depends on the window, subject to the §6 gate.
- The window-length buckets for the base rate.
- Where the client computes versus the server, within the read-volume rule
  and the draft-selection rule in §1.
- Phasing. A natural order: session report and timing model first (so the
  gates exist before the UI), then table and modal, then endpoint/MCP/skill,
  with retirements landing alongside their replacements.

## Reference measurements

Reproducible with the review's offline tools (toolsmith catalog, project
scope `read-the-bones-a8faec`): `rtb-shuffle-null`, `rtb-pickscore-forecast`,
`rtb-danger-calibration`, `rtb-wheel-models`, `rtb-aux-persistence`,
`rtb-deck-coherence`, `rtb-deck-composition`. They run against a local
snapshot and are cross-checks, not part of the shipped code. Note that the
wheel-model evidence used a fixed horizon of one snake turn; the seat-aware
horizon in §6 is new and its numbers will differ.

## First measured run (2026-11-30)

`pnpm stats:validate` against a snapshot taken 2026-11-29: 37 drafts, 11
scored sessions, newest scored session 2026-10-27. Gates are scored on drafts
with no redacted seat.

| Gate | Result | Measured |
| --- | --- | --- |
| Beats the base rate | pass | log loss 0.1226 vs 0.1401; difference [−0.0192, −0.0158] over 1,994,656 rows |
| Calibration | pass | worst band with ≥ 300 rows: predicted 64.6%, observed 73.0% (322 rows); overdue cards predicted 13.4%, observed 12.5% (261,302 rows) |
| Newest session | pass | log loss 0.1465 vs 0.1690 |
| Usual range | pass | see below |

**Range method: empirical.** Pooled coverage was 83.9% for the lognormal range
(6,821 of 8,129 picked first copies) and 78.6% for the weighted empirical
quantiles (6,127 of 7,799); newest session 82.9% and 78.0%. The empirical
range gives no range to a card with fewer than five recorded positions, so the
two figures cover different cards — but on the cards both methods cover, the
lognormal's coverage is bounded between 83.2% and 87.5% whatever happened to
the other 330, so the empirical range is the closer to 80% on a like-for-like
basis too. By the rule in §1 the usual range shown is therefore the weighted
10th–90th percentile of the card's own recorded positions, and a card with
fewer than five recorded positions shows "—". The lognormal range stays in the
report as a comparison. Gone-by-next-pick is unchanged: it uses the lognormal
with per-card spread, which is what its gates measured.

Two things the run showed that are not gated. Between predicted 30% and 90%
the model under-predicts by three to nine points — inside the 0.10 tolerance,
but a consistent direction. And in drafts with a redacted seat every
prediction reads high (overdue cards: 12.9% predicted, 7.9% observed), because
a card the redacted seat took is recorded as never taken; the numbers shown
during such a draft overstate the risk by about that much.

## Amendments from the final review (2026-11-30)

Four things the whole-branch review changed. Where they differ from the
sections above, these win.

**The timing pick (amends §1 and §5).** Gone-by-next-pick is measured from one
pick: the last pick of the asking seat's current-or-next run of consecutive
own picks. If the seat is on the clock for a single pick, that is the current
pick, as §1 describes. If another seat is on the clock, it is the asking
seat's next own pick — §1's formula counted from the draft's current pick
whoever owned it, which left out the picks before the seat's turn and read 0%
one pick before it. If the seat picks twice or more in a row, it is the last
of those picks, because nobody else picks in between and the run is one
decision; §1's "a window of 0 gives 0%" therefore no longer appears on screen.
The window is the other seats' picks between the timing pick and the seat's
following turn, and overdue is judged at the timing pick. The card table's
header shows the timing pick; the ranked endpoint returns it as `timing_pick`.
This is the quantity the session report scores (the seat on the clock at that
pick), so the gates cover every number shown.

**Overdue wording (amends §5).** The skill does not say an overdue card is
still there "about four times in five" — that was the pre-build estimate at a
fixed horizon. It quotes the card's own number and gives the measured run-wide
figure as context: overdue cards were taken before the next turn about one
time in eight. Overdue cards at the same horizon all share one rate, so the
number cannot rank them against each other.

**Newest-session gates (amends §6).** Gates score only drafts with no redacted
seat, so a session in which every pod has one cannot be scored. The two
newest-session gates use the newest scored session that has such a draft, and
the report prints the date used and any newer sessions it skipped. No
tolerance changed.

**Base rate by exact round (corrects the build to §6).** The first measured
run bucketed the base rate by five-round stage; §6 says the same round. Keyed
on the exact round (falling back to the five-round cell, then the overall
rate, where an exact-round cell has under 200 earlier rows), the base-rate
figures in the table above become: pooled log loss 0.1226 vs 0.1399,
difference [−0.0190, −0.0157]; newest session 0.1465 vs 0.1685. Every gate
still passes and no model number moved.

**Usual range with no draft selected.** It is clipped to the longest draft in
the history (540 picks at the time of writing) rather than a fixed 450.
