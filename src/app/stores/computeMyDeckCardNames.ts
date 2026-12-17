/**
 * Canonical "my deck cards" union: picks + floats, deduplicated.
 *
 * This is a PURE function of explicit inputs — no store imports — so it can be
 * called from both selectors.ts (which imports liveStore) and liveStore.ts
 * (which must NOT import selectors) without creating a circular dependency.
 *
 * Rules (shared across PageClient mobile filter, syncDeckWithPicks, DeckBuilderPanel):
 * - Picks are authoritative and keep their duplicates (multi-copy cards).
 * - Floats are included only when `showFloats` is set; each appears once, and
 *   never when the card is already picked.
 * Returns an ordered array suitable for deckReducer's REBUILD canonicalCards.
 */
export function computeMyDeckCardNames({
  picks,
  showFloats,
  floatedCards,
}: {
  picks: string[];
  showFloats: boolean;
  floatedCards: string[];
}): string[] {
  if (!showFloats) return [...picks];

  const seen = new Set(picks);
  const floats: string[] = [];
  for (const name of floatedCards) {
    if (!seen.has(name)) {
      seen.add(name);
      floats.push(name);
    }
  }
  return [...picks, ...floats];
}
