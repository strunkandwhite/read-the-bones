# Read the Bones

Analytics tool for Magic: the Gathering rotisserie drafts. Aggregates pick data across multiple drafts to produce crowd-sourced card rankings.

## What It Does

- Syncs draft data from Google Sheets via the Sheets API
- Calculates card rankings using weighted geometric mean of pick position
- Displays results in a filterable, sortable web table
- Enriches cards with images and metadata from Scryfall
- Exposes draft data through a REST API

## Features

- **Scryfall-style search:** `t:creature`, `o:flying`, `c:r`, `mv<=2`, quoted phrases
- **Color filtering:** Filter by W/U/B/R/G/C (inclusive or exclusive matching)
- **Multiple copy handling:** First copy weighted more than subsequent copies
- **Unpicked card tracking:** Cards available but not drafted are penalized appropriately
- **Recency weighting:** Pick score also decays by drafting session, `0.5^(sessionsAgo/4)`, so recent sessions count more than old ones
- **Draft selection:** Compare stats across different draft subsets
- **Active draft sync:** Picks and match results sync from the draft's Google Sheet every minute while it is in progress
- **Banned cards:** Per-draft card bans, hidden from that draft's card table and excluded from availability queries
- **Deck builder:** Drag-and-drop deck building for the selected seat, with maindeck/sideboard zones and shareable deck snapshots. Arrangements are saved in the viewer's browser. "Add to Deck Builder" adds a card the seat has not picked to its deck. The maindeck splits into a creature row and a non-creature row over the same mana-value columns, with a single full-height lands column beside them.
- **Seat selection:** View individual drafter picks, available cards, and decklists by seat
- **Win rate analysis:** Multiple win metrics including game-percent win rate and decklist-based win rates
- **Card stats modal:** Detailed per-card statistics across drafts with pick history and win rate data
- **Pod view:** The draft board: every seat's picks in one grid, then standings with OMW%/OGW% tiebreakers and a head-to-head grid of match results
- **Season view:** Every pod drafted on the same date, with standings and match results; clicking a player opens that seat's deck read-only

## Setup

```bash
pnpm install
pnpm dev
```

Requires a Turso database. Set `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` in `.env.local`, then run `pnpm db:migrate` to create tables.

For draft sync, set `GOOGLE_SHEETS_API_KEY` in `.env.local`. For the Vercel cron sync (runs every minute in production), also set `CRON_SECRET` — the cron endpoint (`GET /api/sync`) rejects requests without it.

## Development

```bash
pnpm test        # Run tests
pnpm build       # Build for production (statically prerendered)
pnpm precommit   # Run all checks: typecheck, lint, knip, tests, e2e
```

## Adding Draft Data

Every draft is run in a Google Sheet built from the Lucky Paper rotisserie template and synced into Turso:

1. Create a draft record: `pnpm draft:create --name "Draft Name" --date 2026-01-15 --sheet-id <google-sheet-id>`
2. Sync data: `pnpm sync <draft-id>` fetches pool, picks, and matches from Google Sheets into Turso. The id is the one `draft:create` prints: the name lowercased, with each run of characters other than a-z and 0-9 turned into one `-`. This first sync is required: a new draft starts in `setup`, and the every-minute cron sync only picks it up once this has moved it to `drafting`.
3. Redeploy with `vercel --prod`. The main page is prerendered at build time, so a new draft is not visible on the deployed site until then.
4. Optionally add decklists: `data/decklists.txt` is an inbox, not an archive; it holds sealeddeck.tech URLs that have not been ingested yet, grouped by draft name. Add URLs under a draft-name heading, run `pnpm decklists --dry-run`, read the report, then run `pnpm decklists` to apply it. Once a submission is stored, remove its URL from the file. Follow up with `pnpm decklists:integrity` to check every stored decklist against its seat's picks.

While the draft is in progress the cron sync keeps picks and match results current. Run `pnpm sync <draft-id>` for an on-demand full sync, which also picks up pool changes. Use `pnpm draft:reset <draft-id>` followed by `pnpm sync <draft-id>` to force a full reimport. This works only for a draft with a sheet: reset a draft without one and its picks and match results are lost for good.

## REST API

The app exposes GET endpoints under `/api/` for querying draft data programmatically:

| Route | Description |
|-------|-------------|
| `/api/drafts` | List all drafts (filterable by date and name) |
| `/api/drafts/[id]` | Get draft details including banned cards |
| `/api/drafts/[id]/picks` | Pick events (filterable by seat, pick range, card name) |
| `/api/drafts/[id]/available` | Cards available at a given pick number |
| `/api/drafts/[id]/available/ranked` | Available cards ranked by historical pick data |
| `/api/drafts/[id]/standings` | Match standings |
| `/api/drafts/[id]/pool` | Full draft pool (groupable by color or type; also accepts `name_contains` filter) |
| `/api/drafts/[id]/deck` | Decklist for a specific seat |
| `/api/drafts/[id]/live` | Board state the app polls: phase, picks, seat names, bans, match count. Supports a `?since=<pickN>&sig=<sig>` short-circuit that answers `{ unchanged: true }` |
| `/api/seasons/[date]` | Every pod drafted on a date (`YYYY-MM-DD` or `latest`), with standings and matches |
| `/api/cards/search` | Scryfall-style card search (`q` required) |
| `/api/cards/stats` | Card statistics across drafts (also accepts `exclude_draft_id`, `draft_name` filters) |
| `/api/stats` | Overall draft statistics |
| `/api/decks/winning` | Top winning decks by color archetype (`color_pair` required) |

## Player Privacy

Players are identified only by seat number within each draft. There is no cross-draft player identity.

### Opting Out

A player can opt out of having their card choices recorded. Create a `.opt-outs.json` file in the project root:

```json
["Player Name", "Another Player"]
```

Names are matched case-insensitively against the drafter names on the sheet. When you run `pnpm sync`, matching seats are recorded in `privacy_opt_outs`, and from then on **their picks and deck lists are never written to the database at all** — not hidden at read time, but absent. Every sync of a draft still in the sync window also deletes any such rows that predate the opt-out. Completed drafts have left that window, so add a name before the drafts it applies to complete; naming a seat afterwards requires re-syncing those drafts individually with `pnpm sync <draft-id>`.

Precisely what this does and does not cover:

- **Not stored.** Every card they picked, and their decklist: `pick_events`, `deck_cards`, and `deck_hashes` never get a row for that seat. Their choices are absent from the card table, from pick-score and win-rate statistics, and from every API response — there is nothing left to withhold.
- **Still stored.** Their match results, wins and losses. A W/L record names no cards, and every other player's OMW%/OGW% tiebreakers are computed from it, so dropping it would silently change other people's standings. Their seat therefore still appears in `/api/drafts/<id>/standings` with its record.
- **Still visible.** That the seat exists, and which picks it has taken. The pod sheet renders their column with `[REDACTED]` in each taken cell, reconstructed from the draft's shape rather than from stored picks.

One consequence worth knowing: because the picks are not recorded, the cards they took are indistinguishable from cards nobody took. Availability queries (`/api/drafts/<id>/available` and its ranked variant) will list those cards as still in the pool.

**Operational hazard:** `.opt-outs.json` is gitignored and never deployed, and `privacy_opt_outs` is the only thing the ingest filter consults. `pnpm draft:reset` clears that table, so running `pnpm draft:reset` followed by `pnpm sync` from a machine that does not have `.opt-outs.json` re-ingests the opted-out player's picks unredacted, with no read-time mask left to catch it. Confirm `.opt-outs.json` is present before re-syncing a draft that had opt-outs.

## Tech Stack

- Next.js + React + TypeScript
- Zustand (client-side state management)
- Turso (SQLite) database
- TanStack Table
- Scryfall API
- Vercel Analytics
