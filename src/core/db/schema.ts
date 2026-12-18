/**
 * TypeScript types for Turso database tables, covering only the columns the app uses.
 * These types represent row data as returned from SQL queries.
 */

/**
 * Card identity registry.
 * Stores unique cards by oracle_id (Scryfall's canonical identifier).
 */
export interface Card {
  card_id: number;
  oracle_id: string;
  name: string;
  scryfall_json: string | null;
}

/**
 * Cube snapshot.
 * A cube_hash uniquely identifies a specific set of cards in a cube.
 */
export interface CubeSnapshot {
  cube_snapshot_id: number;
  cube_hash: string;
}

/**
 * Cards in a cube snapshot.
 * Links cards to cube snapshots with quantity.
 */
export interface CubeSnapshotCard {
  cube_snapshot_id: number;
  card_id: number;
  qty: number;
}

/**
 * Draft metadata.
 * draft_id is the folder name / draft identifier.
 * import_hash detects when source data has changed.
 * num_seats is the number of drafters.
 */
export interface Draft {
  draft_id: string;
  draft_name: string;
  draft_date: string;
  cube_snapshot_id: number;
  num_seats: number;
  sheet_id: string | null;
  banned_cards: string | null;
  pool_hash: string | null;
  picks_hash: string | null;
  matches_hash: string | null;
  phase: "setup" | "drafting" | "playing" | "complete";
  picks_per_player: number | null;
}

/**
 * Canonical pick event.
 * pick_n is the absolute pick number (1-N).
 * seat is the drafter's position (1-indexed).
 */
export interface PickEvent {
  draft_id: string;
  pick_n: number;
  seat: number;
  card_id: number;
}

/**
 * Match result between two seats.
 * Records game wins for each seat.
 */
export interface MatchEvent {
  draft_id: string;
  seat1: number;
  seat2: number;
  seat1_wins: number;
  seat2_wins: number;
}

/**
 * Privacy opt-out entry.
 * Seats whose picks and deck cards are never stored.
 */
export interface PrivacyOptOut {
  draft_id: string;
  seat: number;
}

/**
 * Decklist entry from sealeddeck.tech.
 * zone is 'deck' (maindecked) or 'sideboard' (in pool but not played).
 */
export interface DeckCard {
  draft_id: string;
  seat: number;
  card_id: number;
  zone: "deck" | "sideboard";
  qty: number;
}

/**
 * Parsed Scryfall card data from scryfall_json.
 * Used for filtering by color, type, etc.
 */
export interface ScryfallCardData {
  name: string;
  color_identity?: string[];
  colors?: string[];
  type_line?: string;
  oracle_text?: string;
  mana_cost?: string;
  cmc?: number;
}
