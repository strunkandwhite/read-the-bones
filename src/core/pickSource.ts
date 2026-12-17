/**
 * How a pick entered the system.
 *
 * - `manual`   — a player chose the card themselves (`{card_name}`)
 * - `ondemand` — a player's client asked the server to auto-pick for them (`{auto:true}`)
 * - `cascade`  — auto-picked as the chain continued after an earlier pick in the same run
 * - `sheet`    — ingested from a Google Sheet by the sync pipeline, which does not use
 *                the in-app pick engine
 *
 * Picks made before this column existed are NULL.
 */
export type PickSource = "manual" | "ondemand" | "cascade" | "sheet";
