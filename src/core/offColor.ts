import { inferDeckColor } from "./inferDeckColor";

interface DeckCardColors {
  colorIdentity: string[];
  isLand: boolean;
}

/**
 * Number of non-land cards whose color identity is not contained in the
 * deck's inferred colors. Colorless cards are never off-color. A multicolor
 * card counts toward each of its colors when inferring the label, matching
 * how seat colors are inferred elsewhere.
 */
export function countOffColorCards(cards: DeckCardColors[]): number {
  const spells = cards.filter((card) => !card.isLand);

  const colorCounts = new Map<string, number>();
  for (const spell of spells) {
    for (const color of spell.colorIdentity) {
      colorCounts.set(color, (colorCounts.get(color) ?? 0) + 1);
    }
  }
  const deckColors = inferDeckColor(colorCounts);

  return spells.filter((spell) => spell.colorIdentity.some((color) => !deckColors.includes(color)))
    .length;
}
