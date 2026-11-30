/**
 * Walk-forward session report for the pick-timing model.
 *
 * For each drafting session with enough earlier sessions, fit the timing
 * table on earlier drafts only and score that session's drafts. The gates
 * below were fixed in the spec before the first run and are not tuned to the
 * output: docs/superpowers/specs/2026-11-30-pick-timing-board-design.md §6.
 * The process exits 1 when any gate fails.
 *
 * Usage: pnpm stats:validate
 */

import { getClient } from "../src/core/db/client";
import { loadDraftHistories } from "../src/core/db/queries/stats/draftHistories";
import { loadEnv } from "../src/core/db/ingest/utils";
import { buildTimingTable, type TimingTable } from "../src/core/timingTable";
import { baseRatePredictor } from "./lib/statsValidation/baseRate";
import { loadDeckOutcomes } from "./lib/statsValidation/deckOutcomes";
import { forecastScores } from "./lib/statsValidation/forecast";
import {
  buildFolds,
  newestCompleteRecordSession,
  type Fold,
} from "./lib/statsValidation/folds";
import { trackedLeads, type Estimate } from "./lib/statsValidation/leads";
import { biggestMovers, crossPodAgreement } from "./lib/statsValidation/movers";
import {
  rangeCoverage,
  rangeCoverageDetail,
  type RangeMethod,
} from "./lib/statsValidation/rangeCoverage";
import {
  calibrationBands,
  logLoss,
  pairedBootstrap,
  rowLogLoss,
} from "./lib/statsValidation/scoring";
import { tryUngated, type UngatedFailure } from "./lib/statsValidation/ungated";
import { wheelRows, type WheelRow } from "./lib/statsValidation/wheelRows";

const CALIBRATION_BAND_MIN_ROWS = 300;
const CALIBRATION_TOLERANCE = 0.1;
const OVERDUE_TOLERANCE = 0.05;
const RANGE_COVERAGE_POOLED = { min: 0.75, max: 0.85 };
const RANGE_COVERAGE_NEWEST = { min: 0.7, max: 0.9 };
const BOOTSTRAP_ITERATIONS = 2000;
const PRNG_SEED = 42;
const MOVERS_SHOWN = 15;

/**
 * The usual-range method whose coverage is gated; both are always printed.
 * Must name the method the app displays (pickRange in calculateCardStats).
 */
const RANGE_METHOD: RangeMethod = "empirical";
const RANGE_METHODS: RangeMethod[] = ["lognormal", "empirical"];

interface ScoredRow {
  row: WheelRow;
  baseRate: number;
}

interface Coverage {
  inside: number;
  picked: number;
}

const pct = (value: number) => `${(value * 100).toFixed(1)}%`;
const num = (value: number) => value.toFixed(4);
const signed = (value: number, digits: number) => (value >= 0 ? "+" : "") + value.toFixed(digits);
const mean = (values: number[]) =>
  values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : NaN;
const formatEstimate = (estimate: Estimate) =>
  `${signed(estimate.points, 2)} [${signed(estimate.low, 2)}, ${signed(estimate.high, 2)}]`;

const modelLossOf = (scored: ScoredRow[]) =>
  logLoss(scored.map((item) => ({ predicted: item.row.predicted, taken: item.row.taken })));
const baseLossOf = (scored: ScoredRow[]) =>
  logLoss(scored.map((item) => ({ predicted: item.baseRate, taken: item.row.taken })));

function addCoverage(into: Coverage, from: Coverage): void {
  into.inside += from.inside;
  into.picked += from.picked;
}

function share(coverage: Coverage): number {
  return coverage.picked > 0 ? coverage.inside / coverage.picked : NaN;
}

function verdict(passed: boolean): string {
  return passed ? "PASS" : "FAIL";
}

function within(value: number, range: { min: number; max: number }): boolean {
  return value >= range.min && value <= range.max;
}

/** Log loss, calibration and overdue measures for one set of scored rows. */
function describeRows(scored: ScoredRow[], newestDate: string | null) {
  const modelLoss = modelLossOf(scored);
  const baseLoss = baseLossOf(scored);

  const byDraft = new Map<string, { a: number[]; b: number[] }>();
  for (const item of scored) {
    if (!byDraft.has(item.row.draftId)) byDraft.set(item.row.draftId, { a: [], b: [] });
    const entry = byDraft.get(item.row.draftId)!;
    entry.a.push(rowLogLoss(item.row.predicted, item.row.taken));
    entry.b.push(rowLogLoss(item.baseRate, item.row.taken));
  }
  const interval = pairedBootstrap(byDraft, BOOTSTRAP_ITERATIONS, PRNG_SEED);

  const bands = calibrationBands(scored.map((item) => item.row));
  const overdueRows = scored.filter((item) => item.row.overdue);
  const overduePredicted = overdueRows.reduce((sum, item) => sum + item.row.predicted, 0);
  const overdueTaken = overdueRows.filter((item) => item.row.taken).length;
  const overdue = {
    rows: overdueRows.length,
    predicted: overdueRows.length > 0 ? overduePredicted / overdueRows.length : NaN,
    observed: overdueRows.length > 0 ? overdueTaken / overdueRows.length : NaN,
  };

  const newest = scored.filter((item) => item.row.sessionDate === newestDate);
  return {
    rows: scored.length,
    modelLoss,
    baseLoss,
    interval,
    bands,
    overdue,
    newestRows: newest.length,
    newestModelLoss: modelLossOf(newest),
    newestBaseLoss: baseLossOf(newest),
    takeRate: scored.filter((item) => item.row.taken).length / Math.max(scored.length, 1),
  };
}

function printMeasures(measures: ReturnType<typeof describeRows>): void {
  console.log(
    `  rows ${measures.rows}, take rate ${pct(measures.takeRate)}, ` +
      `model log loss ${num(measures.modelLoss)}, base rate ${num(measures.baseLoss)}`
  );
  console.log(
    `  difference (model - base) 95% CI [${num(measures.interval.low)}, ${num(measures.interval.high)}]`
  );
  console.log("  calibration (band: rows, predicted, observed)");
  for (const band of measures.bands) {
    console.log(
      `    ${(band.band / 10).toFixed(1)}-${((band.band + 1) / 10).toFixed(1)}: ${band.rows}, ` +
        `${pct(band.predicted)}, ${pct(band.observed)}`
    );
  }
  console.log(
    `  overdue: ${measures.overdue.rows} rows, predicted ${pct(measures.overdue.predicted)}, ` +
      `observed ${pct(measures.overdue.observed)}`
  );
  console.log(
    `  newest session: ${measures.newestRows} rows, model ${num(measures.newestModelLoss)}, ` +
      `base ${num(measures.newestBaseLoss)}`
  );
}

const finite = (values: number[]) => values.filter((value) => Number.isFinite(value));

/**
 * Prints one reported, never-gated section. A failure inside it is printed
 * and swallowed, so it can never change the exit code.
 */
async function ungatedSection(title: string, print: () => void | Promise<void>): Promise<void> {
  console.log(`\n=== ${title} ===`);
  try {
    await print();
  } catch (error) {
    console.log(`  unavailable: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function printUngatedFailures(measure: string, failures: UngatedFailure[]): void {
  for (const failure of failures) {
    console.log(`  ${measure} unavailable for ${failure.sessionDate}: ${failure.message}`);
  }
}

/** Reported, never gated: nothing here touches the exit code. */
async function printUngatedSections(input: {
  forecastBySession: {
    sessionDate: string;
    maeLn: number[];
    biasLn: number[];
    spearman: number[];
  }[];
  forecastFailures: UngatedFailure[];
  newestFold: Fold | null;
  landNames: Set<string>;
  priceByDraft: Map<string, TimingTable>;
  client: Awaited<ReturnType<typeof getClient>>;
}): Promise<void> {
  await ungatedSection(
    "Pick Score forecast (complete-record drafts, scored folds; reference 0.397 / -0.089 / 0.679)",
    () => {
      console.log("  session: drafts, MAE ln(pick), bias ln(pick), Spearman (mean over drafts)");
      for (const session of input.forecastBySession) {
        if (session.maeLn.length === 0) {
          console.log(`  ${session.sessionDate}: no complete-record drafts`);
          continue;
        }
        console.log(
          `  ${session.sessionDate}: ${session.maeLn.length}, ${num(mean(finite(session.maeLn)))}, ` +
            `${signed(mean(finite(session.biasLn)), 4)}, ${num(mean(finite(session.spearman)))}`
        );
      }
      const pooled = (pick: (session: (typeof input.forecastBySession)[number]) => number[]) =>
        mean(finite(input.forecastBySession.flatMap(pick)));
      console.log(
        `  pooled: MAE ${num(pooled((s) => s.maeLn))}, bias ${signed(
          pooled((s) => s.biasLn),
          4
        )}, ` + `Spearman ${num(pooled((s) => s.spearman))}`
      );
      printUngatedFailures("forecast", input.forecastFailures);
    }
  );

  await ungatedSection(
    "Movers in the newest scored session (outside the usual range in every pod)",
    () => {
      if (!input.newestFold) {
        console.log("  no scored session");
        return;
      }
      const newestTable = buildTimingTable(input.newestFold.train, input.landNames);
      const completePods = input.newestFold.targets.filter(
        (draft) => draft.optedOutSeats.size === 0
      );
      const agreement = crossPodAgreement(completePods);
      console.log(
        `  session ${input.newestFold.sessionDate}, ${completePods.length} complete-record pods, ` +
          `cross-pod agreement (mean pairwise Spearman) ${agreement === null ? "n/a" : num(agreement)}`
      );
      const movers = biggestMovers(completePods, newestTable, RANGE_METHOD);
      for (const direction of ["earlier", "later"] as const) {
        const ofDirection = movers.filter((mover) => mover.direction === direction);
        console.log(`  ${direction} than usual: ${ofDirection.length} cards (top ${MOVERS_SHOWN})`);
        for (const mover of ofDirection.slice(0, MOVERS_SHOWN)) {
          console.log(
            `    ${mover.cardName}: picks ${mover.positions.map((p) => p ?? "unpicked").join(", ")} ` +
              `(usual ${mover.range.low}-${mover.range.high})`
          );
        }
      }
    }
  );

  await ungatedSection(
    "Tracked leads (pre-registered definitions; within-draft, weighted by games)",
    async () => {
      const decks = await loadDeckOutcomes(input.client);
      const leads = trackedLeads(decks, input.priceByDraft, BOOTSTRAP_ITERATIONS, PRNG_SEED);
      console.log(`  ${leads.decks} maindecks with games and priced cards, 95% draft bootstrap`);
      console.log(
        `  off-color cards: ${formatEstimate(leads.offColor)} win-rate points per card ` +
          `(reference -1.65 [-2.57, -0.90])`
      );
      console.log(
        `  card price: ${formatEstimate(leads.priceToWins)} win-rate points per unit of mean ln(geomean/10) ` +
          `(reference -17.5 [-26.5, -8.3])`
      );
    }
  );
}

async function main() {
  const startedAt = Date.now();
  loadEnv();
  const client = await getClient();
  const { drafts, landNames } = await loadDraftHistories(client);
  const folds = buildFolds(drafts);
  const scoredFolds = folds.filter((fold) => fold.scored);
  const newestScoredDate = scoredFolds.at(-1)?.sessionDate ?? null;
  // Gated rows come only from complete-record pods, so the newest-session
  // gates score the newest session that has one.
  const newestGated = newestCompleteRecordSession(scoredFolds);

  console.log(`Pick-timing session report (seed ${PRNG_SEED}, ${BOOTSTRAP_ITERATIONS} resamples)`);
  console.log(
    `${drafts.length} drafts, ${folds.length} folds, ${scoredFolds.length} scored ` +
      `(newest scored session ${newestScoredDate ?? "none"})`
  );
  console.log(
    `Newest-session gates use ${newestGated.sessionDate ?? "no session"}` +
      (newestGated.skipped.length > 0
        ? ` (skipped ${newestGated.skipped.join(", ")}: no complete-record pod)`
        : "")
  );

  const earlierCompleteRows: WheelRow[] = [];
  const scoredComplete: ScoredRow[] = [];
  const scoredRedacted: ScoredRow[] = [];
  const coverage = new Map<string, { pooled: Coverage; newest: Coverage }>();
  const redactedCoverage = new Map<RangeMethod, Coverage>();
  const unranged = new Map<RangeMethod, number>();
  const forecastBySession: {
    sessionDate: string;
    maeLn: number[];
    biasLn: number[];
    spearman: number[];
  }[] = [];
  const priceByDraft = new Map<string, TimingTable>();
  // Ungated per-fold measures record failures here and are printed in their
  // own sections; gated measures stay unguarded so a throw still fails the run.
  const forecastFailures: UngatedFailure[] = [];
  const redactedCoverageFailures: UngatedFailure[] = [];
  const common = { ranged: 0, lognormalInside: 0, empiricalInside: 0 };
  for (const method of RANGE_METHODS) {
    coverage.set(method, {
      pooled: { inside: 0, picked: 0 },
      newest: { inside: 0, picked: 0 },
    });
    redactedCoverage.set(method, { inside: 0, picked: 0 });
    unranged.set(method, 0);
  }

  for (const fold of folds) {
    const table = buildTimingTable(fold.train, landNames);
    const rows = wheelRows(fold, table);
    for (const draft of fold.targets) priceByDraft.set(draft.draftId, table);

    if (fold.scored) {
      const baseRate = baseRatePredictor(earlierCompleteRows);
      for (const row of rows) {
        (row.completeRecord ? scoredComplete : scoredRedacted).push({
          row,
          baseRate: baseRate(row),
        });
      }

      const completeTargets = fold.targets.filter((draft) => draft.optedOutSeats.size === 0);
      const redactedTargets = fold.targets.filter((draft) => draft.optedOutSeats.size > 0);
      const forecasts = tryUngated(forecastFailures, fold.sessionDate, () =>
        forecastScores({ ...fold, targets: completeTargets }, table)
      );
      if (forecasts !== null) {
        forecastBySession.push({
          sessionDate: fold.sessionDate,
          maeLn: forecasts.map((forecast) => forecast.maeLn),
          biasLn: forecasts.map((forecast) => forecast.biasLn),
          spearman: forecasts.map((forecast) => forecast.spearman),
        });
      }
      const detail = rangeCoverageDetail({ ...fold, targets: completeTargets }, table);
      common.ranged += detail.common.ranged;
      common.lognormalInside += detail.common.lognormalInside;
      common.empiricalInside += detail.common.empiricalInside;
      for (const method of RANGE_METHODS) {
        const entry = coverage.get(method)!;
        const complete = { inside: detail[method].inside, picked: detail[method].ranged };
        unranged.set(method, unranged.get(method)! + detail.picked - detail[method].ranged);
        addCoverage(entry.pooled, complete);
        if (fold.sessionDate === newestGated.sessionDate) addCoverage(entry.newest, complete);
        const redacted = tryUngated(redactedCoverageFailures, fold.sessionDate, () =>
          rangeCoverage({ ...fold, targets: redactedTargets }, table, method)
        );
        if (redacted !== null) addCoverage(redactedCoverage.get(method)!, redacted);
      }
    }

    for (const row of rows) if (row.completeRecord) earlierCompleteRows.push(row);
    console.error(`fold ${fold.sessionDate}: ${rows.length} rows`);
  }

  const gated = describeRows(scoredComplete, newestGated.sessionDate);
  const failures: string[] = [];

  console.log("\n=== Gone by next pick (complete-record drafts, scored folds) ===");
  printMeasures(gated);

  const beatsBase = gated.modelLoss < gated.baseLoss && gated.interval.high < 0;
  console.log(
    `\n[${verdict(beatsBase)}] Beats the base rate: pooled loss ${num(gated.modelLoss)} vs ` +
      `${num(gated.baseLoss)}, difference CI [${num(gated.interval.low)}, ${num(gated.interval.high)}] must be entirely below 0`
  );
  if (!beatsBase) failures.push("beats the base rate");

  const offBands = gated.bands.filter(
    (band) =>
      band.rows >= CALIBRATION_BAND_MIN_ROWS &&
      Math.abs(band.observed - band.predicted) > CALIBRATION_TOLERANCE
  );
  const overdueGap = Math.abs(gated.overdue.observed - gated.overdue.predicted);
  const calibrated = offBands.length === 0 && overdueGap <= OVERDUE_TOLERANCE;
  console.log(
    `[${verdict(calibrated)}] Calibration: bands with >= ${CALIBRATION_BAND_MIN_ROWS} rows within ` +
      `${CALIBRATION_TOLERANCE} (off: ${offBands.map((band) => (band.band / 10).toFixed(1)).join(", ") || "none"}); ` +
      `overdue gap ${num(overdueGap)} must be <= ${OVERDUE_TOLERANCE}`
  );
  if (!calibrated) failures.push("calibration");

  // With no complete-record session at all, the gate fails closed.
  const newestHolds =
    newestGated.sessionDate !== null && gated.newestModelLoss <= gated.newestBaseLoss;
  console.log(
    `[${verdict(newestHolds)}] Newest session (${newestGated.sessionDate ?? "none"}): ` +
      `loss ${num(gated.newestModelLoss)} vs base ${num(gated.newestBaseLoss)}`
  );
  if (!newestHolds) failures.push("newest session");

  console.log("\n=== Usual range (picked first copies inside the stated range) ===");
  for (const method of RANGE_METHODS) {
    const entry = coverage.get(method)!;
    console.log(
      `  ${method}: pooled ${pct(share(entry.pooled))} (${entry.pooled.inside}/${entry.pooled.picked}), ` +
        `newest ${pct(share(entry.newest))} (${entry.newest.inside}/${entry.newest.picked})`
    );
  }
  for (const method of RANGE_METHODS) {
    console.log(`  ${method}: ${unranged.get(method)} picked first copies got no range`);
  }
  console.log(
    `  common set (both methods give a range, ${common.ranged} cards): ` +
      `lognormal ${pct(common.lognormalInside / common.ranged)} (${common.lognormalInside}/${common.ranged}), ` +
      `empirical ${pct(common.empiricalInside / common.ranged)} (${common.empiricalInside}/${common.ranged})`
  );
  const gatedCoverage = coverage.get(RANGE_METHOD)!;
  const rangeHolds =
    newestGated.sessionDate !== null &&
    within(share(gatedCoverage.pooled), RANGE_COVERAGE_POOLED) &&
    within(share(gatedCoverage.newest), RANGE_COVERAGE_NEWEST);
  console.log(
    `[${verdict(rangeHolds)}] Gated method ${RANGE_METHOD}: pooled must be in ` +
      `${pct(RANGE_COVERAGE_POOLED.min)}-${pct(RANGE_COVERAGE_POOLED.max)}, newest ` +
      `(${newestGated.sessionDate ?? "none"}) in ` +
      `${pct(RANGE_COVERAGE_NEWEST.min)}-${pct(RANGE_COVERAGE_NEWEST.max)}`
  );
  if (!rangeHolds) failures.push("usual range");

  await ungatedSection("Drafts with a redacted seat (ungated)", () => {
    if (scoredRedacted.length > 0) {
      printMeasures(describeRows(scoredRedacted, newestScoredDate));
    } else {
      console.log("  no scored drafts with a redacted seat");
    }
    for (const method of RANGE_METHODS) {
      const entry = redactedCoverage.get(method)!;
      console.log(`  range ${method}: ${pct(share(entry))} (${entry.inside}/${entry.picked})`);
    }
    printUngatedFailures("range coverage", redactedCoverageFailures);
  });

  await printUngatedSections({
    forecastBySession,
    forecastFailures,
    newestFold: scoredFolds.at(-1) ?? null,
    landNames,
    priceByDraft,
    client,
  });

  console.log(
    `\n${failures.length === 0 ? "ALL GATES PASS" : `GATES FAILED: ${failures.join(", ")}`}` +
      ` (${((Date.now() - startedAt) / 1000).toFixed(1)}s)`
  );
  process.exit(failures.length === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
