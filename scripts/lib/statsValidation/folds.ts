import type { DraftHistory } from "../../../src/core/db/queries/stats/draftHistories";

export const MIN_TRAIN_SESSIONS = 3;
export const MIN_TRAIN_DRAFTS = 8;

export interface Fold {
  sessionDate: string;
  train: DraftHistory[];
  targets: DraftHistory[];
  /** True when the training set meets both minimums. */
  scored: boolean;
}

/**
 * One fold per session date that has at least one earlier draft: train on
 * every draft dated before it, score that session's drafts. Parallel pods
 * share a date, so a session is never split between train and target.
 */
export function buildFolds(drafts: DraftHistory[]): Fold[] {
  const sessionDates = [...new Set(drafts.map((draft) => draft.draftDate))].sort();

  const folds: Fold[] = [];
  for (const sessionDate of sessionDates) {
    const train = drafts.filter((draft) => draft.draftDate < sessionDate);
    if (train.length === 0) continue;
    const targets = drafts.filter((draft) => draft.draftDate === sessionDate);
    const trainSessions = new Set(train.map((draft) => draft.draftDate)).size;
    folds.push({
      sessionDate,
      train,
      targets,
      scored: trainSessions >= MIN_TRAIN_SESSIONS && train.length >= MIN_TRAIN_DRAFTS,
    });
  }
  return folds;
}
