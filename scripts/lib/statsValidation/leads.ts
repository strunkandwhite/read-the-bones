import type { TimingTable } from "../../../src/core/timingTable";
import type { DeckOutcome } from "./deckOutcomes";
import { mulberry32 } from "./scoring";

/** Win-rate points per unit of the feature, with a 95% draft bootstrap interval. */
export interface Estimate {
  points: number;
  low: number;
  high: number;
}

interface LeadRow {
  draftId: string;
  y: number;
  weight: number;
  x: number[];
}

const PRICE_SCALE = 10;
const RIDGE = 1e-10;
const OFF_COLOR_INDEX = 1;

/**
 * Weighted least squares after demeaning y and every x within each draft
 * (weighted by the row weights), so only differences between decks of one
 * pod inform the slopes. No intercept: demeaning removes it. A vanishing
 * ridge keeps a constant column from making the system singular.
 */
export function withinDraftCoefficients(rows: LeadRow[]): number[] {
  const width = rows[0]?.x.length ?? 0;
  const byDraft = new Map<string, LeadRow[]>();
  for (const row of rows) {
    if (!byDraft.has(row.draftId)) byDraft.set(row.draftId, []);
    byDraft.get(row.draftId)!.push(row);
  }

  const gram = Array.from({ length: width }, () => new Array<number>(width).fill(0));
  const moment = new Array<number>(width).fill(0);
  for (const group of byDraft.values()) {
    const totalWeight = group.reduce((sum, row) => sum + row.weight, 0);
    if (totalWeight <= 0) continue;
    const meanY = group.reduce((sum, row) => sum + row.weight * row.y, 0) / totalWeight;
    const meanX = Array.from(
      { length: width },
      (_, column) => group.reduce((sum, row) => sum + row.weight * row.x[column], 0) / totalWeight
    );
    for (const row of group) {
      const dy = row.y - meanY;
      for (let a = 0; a < width; a++) {
        const dxa = row.x[a] - meanX[a];
        moment[a] += row.weight * dxa * dy;
        for (let b = 0; b < width; b++) {
          gram[a][b] += row.weight * dxa * (row.x[b] - meanX[b]);
        }
      }
    }
  }
  for (let a = 0; a < width; a++) gram[a][a] += RIDGE;
  return solveLinearSystem(gram, moment);
}

/** Gaussian elimination with partial pivoting. */
function solveLinearSystem(matrix: number[][], vector: number[]): number[] {
  const size = vector.length;
  const augmented = matrix.map((row, index) => [...row, vector[index]]);
  for (let column = 0; column < size; column++) {
    let pivot = column;
    for (let row = column + 1; row < size; row++) {
      if (Math.abs(augmented[row][column]) > Math.abs(augmented[pivot][column])) pivot = row;
    }
    [augmented[column], augmented[pivot]] = [augmented[pivot], augmented[column]];
    for (let row = column + 1; row < size; row++) {
      const factor = augmented[row][column] / augmented[column][column];
      for (let k = column; k <= size; k++) augmented[row][k] -= factor * augmented[column][k];
    }
  }
  const solution = new Array<number>(size).fill(0);
  for (let row = size - 1; row >= 0; row--) {
    let remainder = augmented[row][size];
    for (let k = row + 1; k < size; k++) remainder -= augmented[row][k] * solution[k];
    solution[row] = remainder / augmented[row][row];
  }
  return solution;
}

/**
 * Qty-weighted non-land card counts that depend on the deck's color label.
 * Off-color: any color identity letter outside the label, so a multicolor
 * card with one foreign color counts. Colorless is never off-color.
 */
export function deckColorCounts(deck: DeckOutcome): {
  nOffColor: number;
  nMulticolor: number;
  nColorlessNonLand: number;
} {
  const labelLetters = new Set(deck.label);
  let nOffColor = 0;
  let nMulticolor = 0;
  let nColorlessNonLand = 0;
  for (const card of deck.cards) {
    if (card.isLand) continue;
    if (card.colorIdentity.length === 0) nColorlessNonLand += card.qty;
    if (card.colorIdentity.length >= 2) nMulticolor += card.qty;
    if (card.colorIdentity.some((color) => !labelLetters.has(color))) nOffColor += card.qty;
  }
  return { nOffColor, nMulticolor, nColorlessNonLand };
}

function meanLnPrice(deck: DeckOutcome, table: TimingTable): number | null {
  let weightedSum = 0;
  let quantity = 0;
  for (const card of deck.cards) {
    if (card.isLand) continue;
    const timing = table.cards.get(card.name);
    if (!timing) continue;
    weightedSum += card.qty * Math.log(timing.geomean / PRICE_SCALE);
    quantity += card.qty;
  }
  return quantity > 0 ? weightedSum / quantity : null;
}

function percentileInterval(values: number[]): { low: number; high: number } {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (quantile: number) =>
    sorted[Math.min(sorted.length - 1, Math.floor(quantile * sorted.length))];
  return { low: at(0.025), high: at(0.975) };
}

/**
 * Two pre-registered leads, both within-draft and weighted by games played:
 * does having off-color cards in the maindeck go with a lower game win rate
 * (controlling for label length, multicolor and colorless counts and card
 * price), and does a pricier maindeck win more. Prices come from the table
 * of the fold in which the deck's draft is a target.
 */
export function trackedLeads(
  decks: DeckOutcome[],
  priceByDraft: Map<string, TimingTable>,
  iterations: number,
  seed: number
): { offColor: Estimate; priceToWins: Estimate; decks: number } {
  const offColorRows: LeadRow[] = [];
  const priceRows: LeadRow[] = [];
  for (const deck of decks) {
    const games = deck.wins + deck.losses;
    const table = priceByDraft.get(deck.draftId);
    if (games === 0 || !table) continue;
    const price = meanLnPrice(deck, table);
    if (price === null) continue;

    const y = deck.wins / games;
    const counts = deckColorCounts(deck);
    offColorRows.push({
      draftId: deck.draftId,
      y,
      weight: games,
      x: [deck.label.length, counts.nOffColor, counts.nMulticolor, counts.nColorlessNonLand, price],
    });
    priceRows.push({ draftId: deck.draftId, y, weight: games, x: [price] });
  }

  const draftIds = [...new Set(offColorRows.map((row) => row.draftId))];
  const rowsOfDraft = (rows: LeadRow[]) => {
    const grouped = new Map<string, LeadRow[]>();
    for (const row of rows) {
      if (!grouped.has(row.draftId)) grouped.set(row.draftId, []);
      grouped.get(row.draftId)!.push(row);
    }
    return grouped;
  };
  const offColorByDraft = rowsOfDraft(offColorRows);
  const priceByDraftRows = rowsOfDraft(priceRows);

  const random = mulberry32(seed);
  const offColorDraws: number[] = [];
  const priceDraws: number[] = [];
  for (let iteration = 0; iteration < iterations; iteration++) {
    const offColorSample: LeadRow[] = [];
    const priceSample: LeadRow[] = [];
    for (let draw = 0; draw < draftIds.length; draw++) {
      const draftId = draftIds[Math.floor(random() * draftIds.length)];
      offColorSample.push(...offColorByDraft.get(draftId)!);
      priceSample.push(...priceByDraftRows.get(draftId)!);
    }
    offColorDraws.push(withinDraftCoefficients(offColorSample)[OFF_COLOR_INDEX] * 100);
    priceDraws.push(withinDraftCoefficients(priceSample)[0] * 100);
  }

  const estimate = (point: number, draws: number[]): Estimate => ({
    points: point * 100,
    ...percentileInterval(draws),
  });
  return {
    offColor: estimate(withinDraftCoefficients(offColorRows)[OFF_COLOR_INDEX], offColorDraws),
    priceToWins: estimate(withinDraftCoefficients(priceRows)[0], priceDraws),
    decks: offColorRows.length,
  };
}
