import { FACE_SEPARATOR } from "./cardTypes";

/** Extract the front face name from a double-faced card name, or null if not a DFC. */
export function getFrontFace(cardName: string): string | null {
  const idx = cardName.indexOf(FACE_SEPARATOR);
  return idx !== -1 ? cardName.slice(0, idx) : null;
}

/**
 * Cards whose own name ends in a number, lowercase. Nothing in a sheet cell tells such a
 * name apart from a copy number, so each one has to be listed here.
 */
const NAMES_ENDING_IN_A_NUMBER = new Set(["michelangelo, weirdness to 11"]);

/**
 * Strips the copy number a sheet appends to duplicate cards (e.g., "Scalding Tarn 2" ->
 * "Scalding Tarn"), leaving alone a number that is part of the card's name.
 */
export function normalizeCardName(cardName: string): string {
  const trimmed = cardName.trim();
  if (NAMES_ENDING_IN_A_NUMBER.has(trimmed.toLowerCase())) return trimmed;
  return trimmed.replace(/\s+\d+$/, "");
}

/**
 * Returns a lowercase key for case-insensitive card name matching.
 * DFC names are normalized to front face (e.g., "Brazen Borrower // Petty Theft" → "brazen borrower").
 */
export function cardNameKey(cardName: string): string {
  const normalized = normalizeCardName(cardName);
  const frontFace = getFrontFace(normalized);
  return (frontFace ?? normalized).toLowerCase();
}
