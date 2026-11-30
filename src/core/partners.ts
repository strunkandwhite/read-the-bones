/**
 * "Played with": the cards most often maindecked alongside a given card,
 * beyond what shared colors alone would explain. A description of what
 * people build together; it says nothing about whether the pairing wins.
 */

export const PARTNER_MIN_DECKS_TOGETHER = 5;
export const PARTNERS_SHOWN = 3;

export interface PartnerEntry {
  cardName: string;
  /** Decks that maindecked both cards. */
  decksTogether: number;
  /** Decks that maindecked the card the partners are listed for. */
  decksWithCard: number;
  /** Decks together expected if both cards were drawn independently within each color label. */
  expected: number;
}

export interface PartnerDeck {
  /** Inferred deck colors; decks are only compared within the same label. */
  label: string;
  /** Distinct non-land maindeck card names. */
  cards: string[];
}

interface PartnerOptions {
  minTogether?: number;
  shown?: number;
}

/**
 * For every card, its top partners ranked by decks together minus the count
 * expected from color alone: e_AB = sum over labels of N_label * p_A(label) * p_B(label).
 */
export function computePartners(
  decks: PartnerDeck[],
  options: PartnerOptions = {}
): Map<string, PartnerEntry[]> {
  const minTogether = options.minTogether ?? PARTNER_MIN_DECKS_TOGETHER;
  const shown = options.shown ?? PARTNERS_SHOWN;

  const decksPerLabel = new Map<string, number>();
  const labelCountsByCard = new Map<string, Map<string, number>>();
  const togetherByCard = new Map<string, Map<string, number>>();

  for (const deck of decks) {
    decksPerLabel.set(deck.label, (decksPerLabel.get(deck.label) ?? 0) + 1);
    for (const card of deck.cards) {
      const labelCounts = labelCountsByCard.get(card) ?? new Map<string, number>();
      labelCounts.set(deck.label, (labelCounts.get(deck.label) ?? 0) + 1);
      labelCountsByCard.set(card, labelCounts);

      const together = togetherByCard.get(card) ?? new Map<string, number>();
      for (const other of deck.cards) {
        if (other !== card) together.set(other, (together.get(other) ?? 0) + 1);
      }
      togetherByCard.set(card, together);
    }
  }

  const expectedTogether = (cardA: string, cardB: string): number => {
    const countsA = labelCountsByCard.get(cardA)!;
    const countsB = labelCountsByCard.get(cardB)!;
    let expected = 0;
    for (const [label, countA] of countsA) {
      const countB = countsB.get(label);
      if (countB) expected += (countA * countB) / decksPerLabel.get(label)!;
    }
    return expected;
  };

  const partnersByCard = new Map<string, PartnerEntry[]>();
  for (const [card, together] of togetherByCard) {
    const decksWithCard = [...labelCountsByCard.get(card)!.values()].reduce((a, b) => a + b, 0);
    const ranked = [...together]
      .filter(([, decksTogether]) => decksTogether >= minTogether)
      .map(([cardName, decksTogether]) => ({
        cardName,
        decksTogether,
        decksWithCard,
        expected: expectedTogether(card, cardName),
      }))
      .filter((entry) => entry.decksTogether - entry.expected > 0)
      .sort(
        (a, b) =>
          b.decksTogether - b.expected - (a.decksTogether - a.expected) ||
          a.cardName.localeCompare(b.cardName)
      )
      .slice(0, shown);
    if (ranked.length > 0) partnersByCard.set(card, ranked);
  }
  return partnersByCard;
}
