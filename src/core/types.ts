/**
 * Core types for the card rankings system.
 * These types are framework-agnostic and shared across the codebase.
 */

/** Default pool size (typical cube size) used when actual pool size is unknown. */
export const DEFAULT_POOL_SIZE = 540;

/**
 * Represents a single card pick from a draft.
 * Created during CSV parsing, one record per card per drafter.
 */
/**
 * Metadata for a draft, loaded from metadata.json.
 */
export type DraftMetadata = {
  /** Folder name / draft identifier */
  draftId: string;
  /** Display name for the draft */
  name: string;
  /** ISO date string (e.g., "2025-12-01") */
  date: string;
  /** Number of drafters in this draft (optional for backwards compatibility) */
  numDrafters?: number;
};

/**
 * A card's score in a single draft, for building score history.
 */
export type DraftScore = {
  /** Draft identifier */
  draftId: string;
  /** ISO date string */
  date: string;
  /** Display name of the draft */
  draftName: string;
  /** Pick position in this draft (1-N or poolSize if unpicked) */
  pickPosition: number;
  /** Whether the card was picked (vs unpicked) */
  wasPicked: boolean;
  /** Number of drafters in this draft (for calculating round number) */
  numDrafters: number;
  /** Round number: ceil(pickPosition / numDrafters) */
  round: number;
  /** For aggregated dates: how many drafts picked this card */
  pickedCount?: number;
  /** For aggregated dates: total drafts on this date */
  totalCount?: number;
};

export type CardPick = {
  /** Card name, normalized (numeric suffix stripped) */
  cardName: string;
  /** Pick position: 1-N for picked cards, or poolSize for unpicked */
  pickPosition: number;
  /** Which copy in this draft: 1st, 2nd, etc. */
  copyNumber: number;
  /** False if card went unpicked and was assigned pool-size position */
  wasPicked: boolean;
  /** Identifier for the draft this pick came from */
  draftId: string;
  /** Seat number (0-indexed in parsed data). The database stores 1-indexed seats; see ingest.ts for conversion. */
  seat: number;
  /** Color identity of the card (e.g., "W", "UB", "C" for colorless) */
  color: string;
  /**
   * Set on an unpicked entry from a draft with an opted-out seat: that seat's
   * picks are not stored, so it may have taken the card. The entry still
   * counts as availability but must not feed the pick score.
   */
  positionUnknown?: true;
};

/**
 * Aggregated statistics for a card across all drafts.
 * Computed from CardPick[] by calculateStats.
 */
export type CardStats = {
  /** Card name (normalized) */
  cardName: string;
  /** Weighted geometric mean of pick positions (lower = better) */
  weightedGeomean: number;
  /** Number of drafts where this card was in the pool */
  timesAvailable: number;
  /** Number of drafts where at least one copy was picked */
  draftsPickedIn: number;
  /** Highest copy number seen in any single draft (for annotation) */
  maxCopiesInDraft: number;
  /** Color identities associated with this card */
  colors: string[];
  /** Shrunk spread of ln(pick position), same observations as weightedGeomean; localhost only */
  pickSpread?: number;
  /** Weighted 10th-90th percentile of pick position, same observations as weightedGeomean; unclipped; localhost only */
  pickRange?: { low: number; high: number };
  /** Game Play Win Rate (0-1), localhost only */
  gpwr?: number;
  /** Wilson confidence interval for GPWR */
  gpwrCi?: { lower: number; upper: number };
  /** Number of seats that maindecked the card */
  gpwrSampleSize?: number;
};

/**
 * Card data fetched from Scryfall API.
 * Cached locally to avoid repeated API calls.
 */
export type ScryCard = {
  /** Official card name from Scryfall */
  name: string;
  /** URI for card image (normal size) */
  imageUri: string;
  /** Mana cost string (e.g., "{2}{U}{U}") */
  manaCost: string;
  /** Converted mana cost / mana value (integer) */
  manaValue: number;
  /** Type line (e.g., "Creature - Human Wizard") */
  typeLine: string;
  /** Card's colors (e.g., ["U"] or ["W", "B"]) */
  colors: string[];
  /** Color identity for deck building purposes */
  colorIdentity: string[];
  /** Oracle text describing the card's abilities */
  oracleText: string;
};

/**
 * CardStats enriched with Scryfall metadata for display.
 * Used by the web UI to render the full card table.
 */
export type EnrichedCardStats = CardStats & {
  /** Scryfall data, undefined if card not found in API */
  scryfall?: ScryCard;
};

/**
 * Match result for a single match between two players.
 */
export type MatchResult = {
  seat1: number;
  seat2: number;
  seat1GamesWon: number;
  seat2GamesWon: number;
};

/**
 * Column assignment for deck builder zones.
 * Keys are column IDs (e.g., "mv-0-1", "mv-2", "lands").
 * Values are ordered lists of card names in that column.
 */
export type ColumnMap = Record<string, string[]>;

/**
 * Basic land counts for the deck builder.
 */
export type BasicLandCounts = {
  Plains: number;
  Island: number;
  Swamp: number;
  Mountain: number;
  Forest: number;
};

/**
 * One seat's deck builder arrangement. The viewer's own is saved in the browser under its
 * draftId and seat; a shared deck snapshot is stored on the server.
 */
export type DeckState = {
  draftId: string;
  seat: number;
  /** Shape marker (see DECK_STATE_VERSION). Absent on states written before
   *  the maindeck was split into creature and non-creature rows. */
  version?: number;
  zones: {
    deck: ColumnMap;
    sideboard: ColumnMap;
  };
  basicLands: BasicLandCounts;
};
