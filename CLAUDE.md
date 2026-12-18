# Read the Bones

MTG rotisserie draft analytics tool.

## Project Structure

```
src/
  core/           # Framework-agnostic logic (parsing, stats, Scryfall)
    db/           # Turso database client, migrations
      queries/    # Domain-based query modules (cards, decks, decklists, drafts, helpers, matches, partners, picks, playStats, pool, search, seasons, seatNames, stats/ (incl. draftHistories, timing), winStats, winningDecks)
      ingest/     # Ingestion helpers (Scryfall resolution, db-helpers, redaction, utils)
      sync/       # Unified sync pipeline (incremental.ts, lock.ts, syncActiveDraft.ts, domain hashing, batch ops, card cache)
    draftPhases.ts      # Shared draft-phase predicates (isCompletedForStats, STATS_COMPLETE_PHASES)
    draftSessions.ts    # Session ordinals (sessionsAgoByDraft) for recency weighting
    manaColors.ts       # WUBRG color-identity normalization (normalizeColorIdentity)
    manaCost.ts         # Mana cost parsing, including prepared/DFC cards
    manaSources.ts      # Colored mana source accounting for the deck builder
    optOuts.ts          # Loads opt-out player names from .opt-outs.json
    pickScore.ts        # Canonical pick score (P#): weighted geometric mean of pick positions
    pickTiming.ts       # Pick-timing math: lognormal wheel odds with per-card spread, empirical usual range
    timingTable.ts      # Observation rules and the per-card timing table; pure, no I/O
    partners.ts         # "Played with" co-occurrence beyond color
    offColor.ts         # Off-color count for the deck builder
  build/          # Build-time utilities (Scryfall cache)
  app/            # Next.js web app
    api/
      _lib/
        withApiErrors.ts  # Shared route error handler (AppError → status, everything else → 500)
    components/   # React components
      deck-builder/ # Deck builder panel and card management
      draft-board/  # Draft board modal and related components
      season/     # Season view: every pod sharing a draft date
    hooks/        # Custom hooks (useModalManagement, useScrollLock, useSeason, useSeasonView (incl. useSeatPeek), useSharedDeckLoader, useSlowRenderTracking)
    stores/       # Zustand stores (draftStore, cardStore, deckStore) plus selectors and hydration
      draftStore.ts   # Draft and seat selection, /live polling, standings
      cardStore.ts    # Card data, search, derived taken/seat cards
      deckStore.ts    # The deck on screen and its added cards; own, peek or shared view
      deckStorage.ts  # The viewer's decks and added cards in localStorage
    api/          # API routes (internal + REST)
scripts/          # CLI tools: sync, draft-create, draft-admin, draft-delete,
                  # draft-reset, decklists, decklists-integrity, import-recovered-decks, redact-opted-out,
                  # backfill-scryfall, backfill-hashes, export-card-csv, merge-dfc-cards, screenshot, stats-validate
  lib/            # Shared script helpers (cliFlags, deckMatching, deleteDraft, slugify)
    statsValidation/  # Walk-forward session report pieces for stats-validate: one module per measure or input (folds, rows, base rate, scoring, range coverage, forecast, movers, leads, deck outcomes)
```

## Key Commands

```bash
pnpm dev         # Start dev server
pnpm build       # Build for production (statically prerendered, no prebuild step)
pnpm test        # Run tests
pnpm test:e2e    # Run Playwright e2e tests (requires chromium: npx playwright install chromium)
pnpm screenshot  # Take screenshot (requires dev server running)

# Quality checks
pnpm typecheck   # TypeScript type checking (tsc --noEmit)
pnpm lint        # ESLint (zero warnings allowed)
pnpm knip        # Detect unused files, exports, and dependencies
pnpm precommit   # Run all checks: typecheck → lint → knip → tests → e2e
                 # (a husky pre-push hook enforces this on every push —
                 #  run it yourself before pushing to catch failures early)

# Database commands
pnpm db:migrate  # Run database migrations (creates tables in Turso)

# Draft lifecycle
pnpm draft:create --name "Draft Name" --date 2026-01-15 --sheet-id <id> [--banned-cards "Card A,Card B"]  # Create draft record linked to a Google Sheet
pnpm sync <draft-id>           # Sync picks, pool, and matches from Google Sheets → Turso
pnpm sync                      # Sync every draft with a sheet that is not yet complete
pnpm draft:reset <draft-id>    # Reset a draft (clear all data, re-sync from scratch)
pnpm draft:delete <draft-id>   # Permanently delete a draft and all associated data
pnpm draft:admin <subcommand> <name>  # set-phase --phase <phase>, add-ban --card <name>, remove-ban --card <name>
# sync, draft:reset and draft:delete take the draft id exactly as stored: the slug of the
# name (lowercased, each run of characters other than a-z and 0-9 turned into one "-",
# none left at either end), which draft:create prints.
# draft:admin takes the name and slugifies it itself.

# Decklists
pnpm decklists                           # Fetch decklists from sealeddeck.tech and write to Turso
pnpm decklists tarkir                    # Fetch decklists for a specific draft
pnpm decklists --dry-run                 # Report what would be written, change nothing
pnpm decklists --force                   # Also overwrite hand-recovered decks (see decklists:import)
pnpm decklists:integrity                 # Audit every stored decklist against its seat's picks; list seats with no decklist
pnpm decklists:integrity --write-report  # Refresh data/decklist-status.md, the remediation queue
pnpm decklists:import                    # Import hand-recovered decklists from data/decklist-recovery/parsed/*.json
pnpm decklists:import --dry-run          # Report what would be imported, change nothing
pnpm decklists:import --force            # Overwrite a seat's existing (non-recovered) deck too

# Scryfall data
pnpm scryfall:backfill         # Fetch missing Scryfall data for cards in Turso, update local cache

# Pick-timing validation
pnpm stats:validate            # Walk-forward session report for the timing stats; run it after a session's picks and decklists are in
                               # Reads the database once. Gates are fixed in the design spec; exits non-zero when a displayed prediction fails one.
                               # Also reports (ungated) Pick Score forecast error, the newest session's biggest movers, and two tracked leads.
                               # Not part of pnpm precommit.
```

**Decklists:** `data/decklists.txt` is an **inbox, not an archive** — it holds sealeddeck.tech URLs that have not been ingested yet, grouped by draft name (a bare draft name on its own line, then its URLs; there is no comment syntax, so every non-URL line is read as a draft heading). Run `pnpm decklists --dry-run`, read the report, then `pnpm decklists`. **Once a submission is stored, remove its URL from the file.** It is currently empty; `data/decklist-status.md` records where all 230 of its former entries went.

Provenance lives in `deck_hashes.sealeddeck_id`, so "which submission produced this seat's deck?" is a query, not a grep:

```sql
SELECT draft_id, seat, sealeddeck_id FROM deck_hashes WHERE sealeddeck_id IS NOT NULL;
```

Matching uses **`deck + sideboard` only** — never sealeddeck's `hidden` zone, which some submitters fill with the entire remaining cube. A seat is assigned only if it clears both gates: recall ≥ 0.5 (it holds at least half that seat's picks — the rest may be unplaced) and precision ≥ 0.9 (nearly every card in the list is one that seat drafted). Rotisserie gives each card exactly one owner, so precision is the load-bearing check; both thresholds live in `scripts/lib/deckMatching.ts` and are shared with `pnpm decklists:integrity`.

A seat whose `sealeddeck_id` starts with `recovered:` was hand-transcribed from a screenshot and will not be overwritten without `--force`. Run `pnpm decklists:integrity` after any change — `data/decklist-status.md` is the remediation queue.

**Sync:** `pnpm sync` fetches data from Google Sheets and writes it to Turso. Per-domain hashing (pool, picks, matches) means only changed data is replaced. Use `pnpm draft:reset <draft-id>` followed by `pnpm sync <draft-id>` to force a full reimport (never for the four drafts listed under Dormant data). The cron path only reconciles picks and matches; pool/cube changes always need the CLI sync.

**Scryfall backfill:** When a new draft uses cards not in the local Scryfall cache (`cache/scryfall.json`), those cards get inserted into Turso with `scryfall_json = NULL`. Run `pnpm scryfall:backfill` to fetch missing card data from the Scryfall API, update the local cache, and backfill the database. This is typically needed after syncing a draft whose cube has new or updated cards.

**Data flow:** The main page (`/`) is statically prerendered at build time — Turso is queried during `vercel build`, not on each request. Client-side state is managed with Zustand stores. `useHydration` fills cardStore with the SSR card data and draft stats, and draftStore with the SSR completed-draft ids plus the selection remembered in localStorage; deckStore takes no SSR data and loads the selected seat's deck from localStorage whenever the draft or seat changes. While a draft is selected, draftStore polls `/api/drafts/[id]/live` every 10 seconds, and `/api/sync-status` on every third poll; a response is applied only if its request started after the last one applied. Polling stops while the tab is hidden and resumes with an immediate poll when it is shown again. On localhost, the dev server fetches live from Turso on each request.

**After importing a new draft**, the deployed site won't show it until you redeploy:
1. Run `pnpm sync <draft-id>` to write data to Turso
2. Run `vercel --prod` to rebuild and publish — this re-queries Turso and bakes the new draft into the static page

## REST API

The app exposes REST API routes under `/api/` for querying draft data. All routes are GET with query string parameters.

| Route | Description | Key Parameters |
|-------|-------------|----------------|
| `/api/drafts` | List all drafts | `date_from`, `date_to`, `draft_name` |
| `/api/drafts/[id]` | Get draft details (includes banned cards) | — |
| `/api/drafts/[id]/picks` | Get pick events | `seat`, `pick_n_min`, `pick_n_max`, `card_name` |
| `/api/drafts/[id]/available` | Cards available at a pick. Response: `{ cards: [{ card_name, remaining_qty }] }` | `before_pick_n` (required), `color`, `type_contains` |
| `/api/drafts/[id]/available/ranked` | Ranked available cards | `before_pick_n` (required), `color`, `type_contains`, `deck_colors`, `limit`, `sort_by` (`geomean_pick`, `win_rate`, `play_rate`). Dev-only: `seat` (1-indexed) and `sort_by=gone_by_next_pick` add `usual_range`, `gone_by_next_pick` and `overdue` to each card, plus top-level `timing_pick` and `horizon`; both are rejected with 400 in production. With `seat`, `timing_pick` is the seat's pick the odds are measured from — its next pick at or after `before_pick_n`, or the last of a run of back-to-back picks (null when the seat has no turn after it); for a draft not yet configured (0 seats or no picks per player) the seat is ignored and `timing_pick` is `before_pick_n` — and `horizon` is the picks from there up to and including the seat's next pick (`horizon − 1` other-seat picks come in between). `before_pick_n` still decides which cards are available. Ties in the `gone_by_next_pick` sort go to the lower `geomean_pick` (unscored cards last). |
| `/api/drafts/[id]/standings` | Match standings | — |
| `/api/drafts/[id]/pool` | Full draft pool | `include_draft_results`, `include_card_details`, `group_by`, `color`, `type_contains`, `name_contains` |
| `/api/drafts/[id]/deck` | Decklist for a seat | `seat` (required) |
| `/api/drafts/[id]/live` | Board state the app polls: `phase`, `numSeats`, `picksPerPlayer`, `doublePickAfterRound`, `latestPickN`, `nextSeat`, `seatNames`, `matchCount`, `picks`, `bannedCards`, `redactedSeats` and `liveSig`. Not cached. When `since` equals the draft's latest pick number and `sig` its current signature (`phase\|matchCount`), the response is `{ unchanged: true }` and the board queries are skipped; the client echoes the `latestPickN` and `liveSig` of the last full response it applied | `since`, `sig` |
| `/api/seasons/[date]` | Every pod drafted on a date, with standings and matches. `date` is `YYYY-MM-DD` or `latest`; 404 when no draft ran that day. CDN-cached for 60 seconds | — |
| `/api/cards/search` | Scryfall-style card search | `q` (required), `draft_id`, `available_only`, `before_pick_n` |
| `/api/cards/stats` | Card statistics | `card_name` (required), `draft_id`, `exclude_draft_id`, `draft_name`, `date_from`, `date_to`, `deck_colors` |
| `/api/stats` | Overall draft statistics | `draft_ids` (comma-separated) |
| `/api/decks/winning` | Top 4 winning decks for a color archetype | `color_pair` (required), `draft_ids` (comma-separated) |

**Internal routes** (used by the web app, not part of the public API):
- `/api/cards` — Card data for client-side rendering
- `/api/draft-stats` — Draft stats for client-side rendering
- `/api/deck` — Shared deck snapshots (create/retrieve)
- `/api/sync` — Vercel cron sync endpoint (GET only, authenticated via `CRON_SECRET`). Runs **every minute** via Vercel cron (`vercel.json`; minute-level granularity requires a Pro plan). No manual POST endpoint exists, but the same GET can be triggered on demand: `curl -H "Authorization: Bearer $CRON_SECRET" https://read-the-bones.vercel.app/api/sync`. A sync lock makes concurrent calls safe — an overlapping request returns `{"status":"in_progress"}` instead of running twice. A run first completes drafts past the playing-phase age limit, then returns `{"status":"no_active_drafts"}` if no draft with a sheet is in `setup`, `drafting` or `playing`; otherwise, once it holds the lock, it answers 500 if `GOOGLE_SHEETS_API_KEY` is unset, and else reports `completed` (with `lastSyncedAt` and the picks inserted, picks updated and matches replaced) or `no_change`. One minute is the floor: Vercel cron expressions have no seconds field, and the app itself never calls this route.
- `/api/sync-status` — Last sync time, whether a sync holds the lock, drafts in `setup` or `drafting` with their seat counts, and the server's ingestion hash

**Dev-only routes** (404 in production via `NODE_ENV !== "production"` — never reachable on the deployed site):
- `/api/cards/timing` — Pick-timing table plus model (`pooledSigma`, `overdueHazard`, `maxTotalPicks` — the longest stats-phase draft, which every `usual_range` is clipped to). Memoized in `stats/timing.ts` on the stats-phase drafts' domain hashes, the draft settings those hashes miss (date, bans, seats, length, double-pick round, cube snapshot) and the opt-outs.
- `/api/cards/partners?card_name=` — The cards a card is most often played with, beyond color. Memoized in `queries/partners.ts` on a deck-hash fingerprint.
- `/api/cards/win-stats` — Bulk decklist win rates (the GPWR column). Memoized in `winStats.ts` on a fingerprint of `deck_hashes` plus a `match_events` aggregate — deliberately *not* the ingestion hash, which includes `picks_hash` and would invalidate on every pick.

The timing model and win stats are fetched once per ingestion hash by `cardStore` (`fetchTimingModel`, `fetchWinStats`) and are gated client-side by `isLocalClient()`. Win stats used to ride inline on `/api/cards`; they were split out because that payload refetches on every pick while win rates change only when decklists or match results do.

**A local dev server reads production Turso.** That is the single largest source of read volume — one dev page load costs far more than a production one, and dev has no CDN in front of it. Don't leave `pnpm dev` running against production longer than you need it.

## Deploying

**There are two ways production gets deployed, and both are live:**

1. **Pushing `master` deploys to production automatically.** The Vercel project is connected to the GitHub repo, and `master` is the production branch — declared explicitly in `vercel.json` under `git.deploymentEnabled`. A push to any other branch produces a preview deployment, not production.
2. **`vercel --prod` from the CLI** deploys the *local working tree*, regardless of branch or git state. Requires the CLI installed globally (`npm i -g vercel`) and authenticated (`vercel login`).

Consequence worth remembering: production can end up running code that is not on `master`. If you `vercel --prod` from a feature branch, the next push to `master` overwrites it with master's code. **Merge before deploying** unless you specifically want a throwaway production build.

**Run `vercel --prod` any time you add or import a new draft.** The main page is statically prerendered at build time, so new Turso data is invisible on the deployed site until a redeploy — and a data-only change involves no commit, so nothing triggers the git deploy.

Web Analytics is enabled via `@vercel/analytics` in the root layout.

## Querying Turso

Use the Turso CLI to inspect the database directly:

```bash
turso db shell read-the-bones
```

Log in first with `turso auth login` if needed. Prefer this over ad-hoc scripts — it's faster, avoids import/require issues, and works for both quick checks and multi-statement exploration. The database name is `read-the-bones`.

**In a sandbox this fails** with "You are not logged in" — the CLI binary is there but the `turso auth login` session lives on the host and is not shared.

When that happens, **stop and ask the user to authenticate**. The working path is headless, because plain `turso auth login` wants to open a browser the sandbox does not have:

```
! turso auth login --headless
```

That prints a URL for the user to visit; the page returns a token, which they paste back with `turso config set token "<token>"`. Both steps are theirs to run — ask, then wait.

Do not work around an auth failure: not with a throwaway `@libsql/client` script, and not by reading `TURSO_AUTH_TOKEN` out of `.env.local`. Credentials in that file are for the app to load at runtime, not for tooling to scrape.

## Important: Process Management

Kill running dev processes as soon as they're no longer needed. Don't leave `pnpm dev` running in the background - it blocks the port and causes issues when trying to restart.

## Data Format

Draft data lives in Google Sheets built from the Lucky Paper rotisserie template. `sync` reads three tabs (`TAB_NAMES` in `src/core/sheets.ts`):

- **Draft** tab: Row 3 = drafter names, rows 4+ = picks. Pick number in column A, card names in drafter columns. Card colors in rightmost columns.
- **Cube** tab: List of all cards available in the cube for that draft.
- **Matches** tab: Round robin match results.

The template carries two more tabs that sync ignores but that hold the draft's configuration — read them by hand when setting a draft up:

- **Overview** tab: **cell B5 is the draft date** (formatted long, e.g. "August 21, 2026"). Rows 12+ in column B list the players.
- **Setup** tab: cube URL (D7), picks per player (D10), double picks after (F10), player roster (B7+).

Draft metadata (name, date, sheetId, bannedCards) is stored in the `drafts` table in Turso, created via `pnpm draft:create`.

### Initiating a draft from a sheet link

Given only a spreadsheet URL, everything `pnpm draft:create` needs is derivable — don't guess the date, and don't default it to today. Pods are often created days before they are imported, and several pods usually share one date.

1. **Sheet ID** — the path segment between `/d/` and `/edit` in the URL.
2. **Date** — Overview tab, cell B5, converted to `YYYY-MM-DD`.
3. **Name** — the pod's card name (drafts are named after MTG cards, one per pod); the sheet title usually wraps it in emoji and a "Pod - Samp Cube Roto" suffix.
4. `pnpm draft:create --name "<name>" --date <YYYY-MM-DD> --sheet-id <id>`
5. `pnpm sync <draft-id>` — **required.** The draft is created in `setup`, and the cron refuses to touch a `setup` draft (see Active draft sync below). This first CLI sync sets `num_seats` and moves it to `drafting`.
6. `vercel --prod` to make it visible on the deployed site.

When scripting a read against these sheets, note that with API-key (read-only) auth `loadCells()` accepts **only A1-notation ranges** — the `{ startRowIndex, ... }` object form throws.

## Card Name Normalization

Strip the copy number a sheet appends to duplicate cards: "Scalding Tarn 2" → "Scalding Tarn". A card whose own name ends in a number ("Michelangelo, Weirdness to 11") must be listed in `NAMES_ENDING_IN_A_NUMBER` in `src/core/cardNames.ts`, or its number is stripped too and its Scryfall lookup fails.

## Search Syntax

Local Scryfall-style search (searches only cards in the cube):

- `t:creature` - type search
- `o:flying` - oracle text search
- `o:"draw a card"` - quoted phrases
- `c:r` - color (w/u/b/r/g, c=colorless)
- `c:ub` - multicolor (blue AND black)
- `mv=3` - exact mana value
- `mv<=2` - comparison (<, >, <=, >=)
- `bolt` - name search (plain text)
- `t:instant c:u` - combine terms (AND logic)

Search is debounced (500ms) and runs locally against cached card data. Server-side search is also available via `/api/cards/search` (supports `draft_id` and `available_only` filters).

## Key Features

- **Active draft sync:** Drafts are synced from their Google Sheet (`drafts.sheet_id`) by a Vercel cron job calling `GET /api/sync` every minute (authenticated via `CRON_SECRET`). Each run refetches the sheet for every active draft, but per-domain hashing means an unchanged sheet writes nothing. The draft-selection query considers phases `setup`, `drafting`, and `playing`, but the cron only ever ingests `drafting` and `playing`: a draft still in `setup` has not had its first CLI sync, which is the only path that records opt-outs (it reads the gitignored `.opt-outs.json`, never deployed to the cron's environment), so `syncActiveDraft` skips it and reports `awaiting_cli_sync` rather than risk writing an opted-out seat's picks unredacted. Run `pnpm sync <draft-id>` once after `pnpm draft:create` before the cron will touch a draft. Once ingesting, the cron inserts missing picks, updates picks whose sheet cell was edited after the fact, and hash-syncs match results. Every run also rewrites the draft's shape (`num_seats`, `picks_per_player`, `double_pick_after_round`) from the Draft tab, so a player added to the sheet after the first CLI sync is picked up without one. When every pick cell is filled the draft moves `drafting → playing`; when the full round robin (n·(n−1)/2 matches) is recorded — or 60 days after the draft date — it moves `playing → complete` and leaves the sync window. `pnpm draft:admin set-phase` overrides at any time; there is no manual "Sync Now" button — use `pnpm sync <draft-id>` from the CLI for on-demand full syncs.
- **Banned cards:** Drafts can specify banned cards in metadata (`--banned-cards` on `draft:create`, or `draft:admin add-ban`/`remove-ban`). While a draft is selected its banned cards are left out of the card table and counted in the pod view header, and the stats modal's "Played with" list marks them. Server-side, available-card queries and available-only search leave them out, and pick history and the timing table skip a card in each draft that banned it; those checks match by `cardNameKey` via `parseBannedCardKeys`, so a double-faced card can be banned by its front-face name.
- **Deck builder:** Per-seat deck building panel with drag-and-drop, maindeck/sideboard zones, a "Saved" flash after each edit that was stored, and shareable deck snapshots via `/api/deck`. `deckStore` holds the deck on screen in one of three views: `own` (the selected seat's arrangement from this browser, else its picks), `peek` (a seat opened from the season view, read-only) and `shared` (a snapshot from a share link; edits are not saved). In the own view the arrangement and the cards added with "Add to Deck Builder" are kept in localStorage under `localDeckState:<draft>:<seat>` and `localFloats:<draft>:<seat>`, written only by the viewer's own edit, add or remove; newly synced picks are filled in on screen without a write. An added card that the seat picks, or whose every copy is taken, is hidden rather than deleted. The maindeck splits into a creature row and a non-creature row over the same mana-value columns, with a single full-height lands column beside them; the row is stored in the column key (`nc-` prefix), so a card the user moves stays where they put it. The sideboard is not split. The maindeck header shows a local-only "Off-color cards" count.
- **Shared decks:** Immutable deck snapshots stored in the `decks` table (kind = 'snapshot'), accessible via short URLs.
- **Seat selection:** View picks and deck data for individual seats within a draft.
- **Pick timing (local-only):** The card table's "Usual range" column is the card's measured 10th–90th percentile pick positions (none under five recorded positions); "Gone by next pick (N)" is the modeled chance another seat takes the card between the selected seat's pick N and its following turn, where N is the seat's next pick or the last of a run of back-to-back picks (`timingPickForSeat` in `snakeDraft.ts`; the ranked endpoint uses the same window). The card is flagged overdue once pick N reaches its geomean. With no seat selected the window is two snake turns from the current pick; with no configured draft, ranges clip to the longest measured draft. The stats modal adds a "Played with" list. `pnpm stats:validate` tests these predictions against later sessions.
- **Decklist win rate:** Dev-only data (disabled in production via `NODE_ENV !== "production"`) showing actual win rates in the card stats modal.
- **Pod view:** The draft board modal: the pick matrix with the next pick marked, then during drafting whose turn it is, and once play starts the standings table and match matrix. Both are display-only; results come from the sheet. Standings are fetched from `/api/drafts/[id]/standings` when the section mounts and again when the polled match count changes.
- **Head-to-head match matrix:** Grid in the pod view showing all pairwise results, beside a standings table with OMW%/OGW% tiebreaker columns. Standings sort by match wins → OMW% → OGW% → head-to-head (two-way ties only; larger tied groups can be cyclic and keep sorted order).
- **Season view:** Every pod sharing a draft date in one modal, opened from the pod view, Settings, or a link (`/?season=latest`, `/?season=2026-12-05`). The `season` URL parameter is its only state, so Back closes it. Desktop shows read-only match grids; phones (under 640px) show the standings table instead (match and game records, OMW%, OGW%). Clicking a player on desktop opens the deck builder read-only on that seat's picks through `peekSeat`, which never saves an arrangement or writes the viewer's remembered draft or seat. When the peek changes draft or seat, the selection subscription first loads the viewer's own arrangement of that seat, and `peekSeat` replaces it with the seat's picks in the same call; closing the builder calls `showOwnDeck` (via `useSeatPeek`) to restore them. Because a click can switch drafts, the deck, board, cards and seat identity arrive in any order: `syncDeck` only fills a deck once the board is loaded, the deck's own `draftId`/`seat` match the selection, and no running card fetch could still bring a pick's details (a card without them is filed under 0-1 mana), and `deckLoadOrdering.test.ts` covers the orderings. Opted-out seats show a record but are not clickable.

## Terminology: Picks vs Rounds

- **Pick position**: Absolute number (1-450). The order a card was selected in a draft.
- **Round**: Which pass through the drafters. Round = `ceil(pickPosition / numDrafters)`.
  - With 10 drafters: Round 1 = picks 1-10, Round 2 = picks 11-20, etc.
- **Unpicked penalty**: A draft in which *no* copy was taken contributes one
  half-weight observation at pickPosition = poolSize (540). A draft that took at
  least one copy contributes only the copies it took — a leftover copy of a
  qty-2 card means demand was not two deep, not that the card went unwanted.
  A draft with any opted-out seat contributes no unpicked observation at all
  (that seat's picks are not stored, so an untaken card there may have been
  taken), and a draft in which the card is banned contributes nothing.

**Pick provenance:** `pick_events.created_at` and `pick_events.source` record when a pick was stored and which path stored it. Both sync paths write `sheet` (the CLI sync in `sync/batch.ts`, the cron in `sync/incremental.ts`); the other values in the column are historical (see Dormant data below). NULL means only that the pick predates these columns — existing rows stay NULL because backfilling would invent provenance. To see how a draft's picks arrived, group by source: `SELECT source, COUNT(*) FROM pick_events WHERE draft_id = ? GROUP BY source;`

The UI displays "Pick Score" (P#): the weighted geometric mean of pick positions
across drafts, computed by `src/core/pickScore.ts`. Three factors set an
observation's weight — copy number (`0.5^(copy-1)`), whether anyone took it
(`0.5` if not), and how many drafting sessions ago the draft ran
(`0.5^(sessionsAgo/4)`).

Drafts sharing a `draft_date` are one **session** — parallel pods are a single
drafting occasion. Recency decays over sessions rather than days because what
moves card evaluations is drafting and playing, not the calendar. Because the
geometric mean normalizes by total weight, P# is unchanged by time passing; it
moves only when a new session lands.

**Privacy:** Players are identified by seat number (1-N) within each draft only. No cross-draft player identity is tracked. Players can opt out (see README); redaction happens at **ingest** — an opted-out seat's picks and deck cards are never written to the database, and every sync deletes any that predate the opt-out. Match results are deliberately kept, because other seats' OMW%/OGW% are computed from them.

**Opt-out operational hazard:** `privacy_opt_outs` is the only thing the ingest filter consults, and `pnpm draft:reset` clears it (`db-helpers.ts`, `resetDraft`). Since `.opt-outs.json` is gitignored and never deployed, a `draft:reset` followed by `pnpm sync` **from a machine without that file** re-ingests the opted-out player's picks unredacted — and no read-time mask exists to catch it any more. Always confirm `.opt-outs.json` is present before re-syncing a draft that had opt-outs, and check `select * from privacy_opt_outs` afterwards.

`pnpm redact:opted-out` (add `--dry-run` to preview first) is the one-time migration that cleaned up rows written before ingest-time redaction existed: it deletes stored picks, deck cards and deck hashes for every seat already recorded in `privacy_opt_outs`. It is idempotent and reports zero on a clean database, so it is also the tool to reach for after the hazard above; re-run it once `.opt-outs.json` is back in place.

**Recovered-decklist reset hazard:** `pnpm draft:reset` and `pnpm draft:delete` wipe both `deck_cards` and `deck_hashes` for the draft (`db-helpers.ts`, `resetDraft`; `scripts/lib/deleteDraft.ts`) with no guard, no dry run and no prompt — and hand-recovered decklists go with them. Re-running `pnpm decklists` will not bring them back: the sealeddeck URLs for recovered seats are pruned from `data/decklists.txt` once their decks are stored, so nothing remains to re-fetch. Recovery is `pnpm decklists:import`, reading `data/decklist-recovery/parsed/`.

**That directory is gitignored and has no backup.** Decklists feed private stats, so they are deliberately kept out of this public repo — which means the transcriptions exist on one disk only, and a `draft:reset` plus a lost `data/` directory destroys those decklists permanently. There is no second copy anywhere. Back `data/decklist-recovery/parsed/` up somewhere outside the repo, and never `git clean -fdx` without checking it.

## Dormant data

Four drafts, all `complete` and the last from 2026-08-06, were run inside the app rather than in a sheet. That feature was removed without a migration (see `docs/superpowers/specs/2026-12-17-remove-in-app-drafting-design.md`); git tag `in-app-drafting-final` has its code. What it left in the database:

- **Neither read nor written by the app:** the `floated_cards` table; the columns `seat_tokens.token`, `seat_tokens.auto_pick`, `seat_tokens.queue_json`, `drafts.in_app` and `match_events.reported_by_seat`; and `decks` rows with `kind = 'wip'`. Those rows are the decks those drafts' players saved on the server; they are not read, so those seats show a deck built from their picks, which a viewer can then arrange in their own browser.
- **Still read:** `seat_tokens.display_name`, the player names for those four drafts (`getSeatDisplayNames` for `/live`, and the season query). Sync does not write the table, so other drafts' seats show as "Seat N".
- **Historical values:** `pick_events.source` values other than `sheet` (`manual`, `ondemand`, `resume`, `cascade`) come from those drafts.
- `pnpm draft:delete` still clears `floated_cards`, `decks` and `seat_tokens` for a draft, so deleting one of the four leaves nothing behind.
- **Never `pnpm draft:reset` one of the four.** They were created without a `sheet_id`, and their picks and match results exist only in the database. `resetDraft` deletes their `pick_events`, `match_events`, decklists and opt-outs and sets them to `drafting` with 0 seats; `pnpm sync <draft-id>` then stops with "not found or has no sheet_id", and nothing else can recreate that data. The loss is permanent; the phase is not. The draft stays in `drafting` until `pnpm draft:admin set-phase` moves it: out of the stats (which count only `playing` and `complete`), never touched by the cron or the playing-phase age limit, and listed by `/api/sync-status` as an active draft, so Settings shows it among the active ones. To remove one of them, use `pnpm draft:delete`.

A viewer's decks and added cards live only in their browser; the Deck builder entry under Key Features gives the storage rules.

## Design Documents

- `docs/plans/2026-01-08-card-rankings-design.md` - Architecture and algorithm details
- `docs/plans/2026-01-09-draft-selection-design.md` - Draft selection UI
- `docs/plans/2026-01-09-new-statistics-design.md` - Statistics calculations

### Superpowers Specs

- `docs/superpowers/specs/2026-03-19-active-draft-filtering-design.md` - Active draft filtering with serverless sync
- `docs/superpowers/specs/2026-03-19-banned-cards-design.md` - Banned cards support
- `docs/superpowers/specs/2026-03-19-decklist-win-rate-column-design.md` - Decklist win rate column
- `docs/superpowers/specs/2026-03-19-incremental-ingestion-design.md` - Incremental ingestion (picks, matches, decklists)
- `docs/superpowers/specs/2026-03-19-server-side-card-stats-design.md` - Server-side card stats API
- `docs/superpowers/specs/2026-03-20-seat-selection-design.md` - Seat selection UI
- `docs/superpowers/specs/2026-03-20-deck-builder-design.md` - Deck builder panel
- `docs/superpowers/specs/2026-03-21-deck-builder-modal-and-sharing-design.md` - Deck builder modal and sharing
- `docs/superpowers/specs/2026-03-21-analytics-custom-events-design.md` - Analytics custom events
- `docs/superpowers/specs/2026-03-22-unified-sync-pipeline-design.md` - Unified sync pipeline (Sheets → Turso)
- `docs/superpowers/specs/2026-03-23-live-draft-design.md` - Live draft system (pool, drafting, matches, standings)
- `docs/superpowers/specs/2026-03-21-deep-clean-design.md` - Deep clean design
- `docs/superpowers/specs/2026-03-21-winning-decks-by-color-design.md` - Winning decks by color design
- `docs/superpowers/specs/2026-03-23-server-side-oracle-search-design.md` - Server-side oracle search design
- `docs/superpowers/specs/2026-03-27-inline-name-editing-design.md` - Inline name editing in live draft pod view
- `docs/superpowers/specs/2026-03-27-card-table-and-live-draft-ux-design.md` - Card table rework, stats modal, hold-to-pick, float state, queue management
- `docs/superpowers/specs/2026-03-27-server-side-deck-persistence-design.md` - Server-side deck persistence design
- `docs/superpowers/specs/2026-03-29-data-flow-consolidation-design.md` - Data flow consolidation (Zustand stores, polling, SSR hydration)
- `docs/superpowers/specs/2026-03-29-multi-copy-card-picks-design.md` - Multi-copy card picks design
- `docs/superpowers/specs/2026-03-31-multi-copy-queue-design.md` - Multi-copy queue support design
- `docs/superpowers/specs/2026-03-31-queue-groups-and-per-entry-modes-design.md` - Queue groups with per-entry pause/flow-through modes
- `docs/superpowers/specs/2026-04-03-e2e-test-suite-design.md` - End-to-end test suite design
- `docs/superpowers/specs/2026-04-13-head-to-head-match-matrix-design.md` - Head-to-head match matrix with inline editing and OMW%/OGW% tiebreakers
- `docs/superpowers/specs/2026-05-28-queue-panel-ux-design.md` - Queue panel UX: how-to section + buttons-only grouping
- `docs/superpowers/specs/2026-07-19-sheet-draft-deck-builder-design.md` - Sheet-draft deck builder (local mode) design
- `docs/superpowers/specs/2026-08-01-card-worth-model-design.md` - Card worth model (Worth, PVI, Danger) design
- `docs/superpowers/specs/2026-08-02-desire-metric-design.md` - Desire metric and zero-prior worth design
- `docs/superpowers/specs/2026-08-07-maindeck-creature-split-design.md` - Maindeck creature / non-creature split design
- `docs/superpowers/specs/2026-08-08-ingest-time-redaction-design.md` - Ingest-time privacy redaction (opted-out picks never stored)
- `docs/superpowers/specs/2026-08-08-mobile-viewport-and-queue-handle-design.md` - Mobile viewport units and queue drag handle design
- `docs/superpowers/specs/2026-08-08-sparkline-per-node-tooltips-design.md` - Sparkline per-node tooltips design
- `docs/superpowers/specs/2026-08-09-decklist-recovery-design.md` - Decklist recovery: precision-gated matching, provenance, recovered-deck import
- `docs/superpowers/specs/2026-11-30-pick-timing-board-design.md` - Pick timing board (usual range, gone-by-next-pick, session report; retires the worth model)
- `docs/superpowers/specs/2026-12-16-season-view-design.md` - Season view (every pod in a season, standings on phones, click a player for their deck)
- `docs/superpowers/specs/2026-12-17-remove-in-app-drafting-design.md` - Remove in-app drafting (one kind of draft; deckStore and its three views; one polling path)

### Superpowers Plans

- `docs/superpowers/plans/2026-03-19-active-draft-filtering.md` - Active draft filtering implementation
- `docs/superpowers/plans/2026-03-19-banned-cards.md` - Banned cards implementation
- `docs/superpowers/plans/2026-03-19-decklist-win-rate.md` - Decklist win rate implementation
- `docs/superpowers/plans/2026-03-19-incremental-ingestion.md` - Incremental ingestion implementation
- `docs/superpowers/plans/2026-03-19-server-side-card-stats.md` - Server-side card stats implementation
- `docs/superpowers/plans/2026-03-20-seat-selection.md` - Seat selection implementation
- `docs/superpowers/plans/2026-03-20-deck-builder.md` - Deck builder implementation
- `docs/superpowers/plans/2026-03-21-deck-builder-modal-and-sharing.md` - Deck builder modal and sharing implementation
- `docs/superpowers/plans/2026-03-21-analytics-custom-events.md` - Analytics custom events implementation
- `docs/superpowers/plans/2026-03-20-codebase-cleanup.md` - Codebase cleanup (dead code, file splits, test quality)
- `docs/superpowers/plans/2026-03-22-unified-sync-pipeline.md` - Unified sync pipeline implementation
- `docs/superpowers/plans/2026-03-23-live-draft.md` - Live draft implementation
- `docs/superpowers/plans/2026-03-21-deep-clean-fixes.md` - Deep clean fixes (prior audit)
- `docs/superpowers/plans/2026-03-23-server-side-oracle-search.md` - Server-side oracle search implementation
- `docs/superpowers/plans/2026-03-26-live-draft-e2e-feedback.md` - Live draft e2e feedback fixes
- `docs/superpowers/plans/2026-03-26-live-draft-gap-closure.md` - Live draft gap closure
- `docs/superpowers/plans/2026-03-27-deep-clean-fixes.md` - Deep clean fixes (2026-03-27 audit)
- `docs/superpowers/plans/2026-03-27-inline-name-editing.md` - Inline name editing implementation
- `docs/superpowers/plans/2026-03-27-card-table-and-live-draft-ux.md` - Card table and live draft UX implementation
- `docs/superpowers/plans/2026-03-26-live-draft-ux-fixes.md` - Live draft UX fixes
- `docs/superpowers/plans/2026-03-27-getcards-decomposition.md` - getCards decomposition
- `docs/superpowers/plans/2026-03-27-live-draft-query-layer.md` - Live draft query layer
- `docs/superpowers/plans/2026-03-27-pageclient-decomposition.md` - PageClient decomposition
- `docs/superpowers/plans/2026-03-27-scryfall-module-reorganization.md` - Scryfall module reorganization
- `docs/superpowers/plans/2026-03-27-server-side-deck-persistence.md` - Server-side deck persistence
- `docs/superpowers/plans/2026-03-27-stats-module-split.md` - Stats module split
- `docs/superpowers/plans/2026-03-29-data-flow-consolidation.md` - Data flow consolidation implementation
- `docs/superpowers/plans/2026-03-29-live-draft-ux-fixes.md` - Live draft UX fixes
- `docs/superpowers/plans/2026-03-29-spectator-auth-gating.md` - Spectator auth gating
- `docs/superpowers/plans/2026-03-30-deep-clean-fixes.md` - Deep clean fixes (2026-03-30 audit)
- `docs/superpowers/plans/2026-03-31-multi-copy-queue.md` - Multi-copy queue support implementation
- `docs/superpowers/plans/2026-03-31-queue-groups-and-per-entry-modes.md` - Queue groups and per-entry pause/flow-through modes implementation
- `docs/superpowers/plans/2026-04-03-e2e-test-suite.md` - End-to-end test suite implementation
- `docs/superpowers/plans/2026-04-13-head-to-head-match-matrix.md` - Head-to-head match matrix implementation
- `docs/superpowers/plans/2026-06-11-deep-clean-fixes.md` - Deep clean fixes (2026-06-11 audit, this plan)
- `docs/superpowers/plans/2026-07-19-sheet-draft-deck-builder.md` - Sheet-draft deck builder implementation
- `docs/superpowers/plans/2026-07-20-sheet-draft-pick-reconciliation.md` - Sheet-draft pick reconciliation (float upgrade/removal on synced picks)
- `docs/superpowers/plans/2026-07-29-sheet-sync-lifecycle.md` - Sheet sync reconciliation and lifecycle implementation (completion detection, post-hoc edits, playing phase)
- `docs/superpowers/plans/2026-08-01-card-worth-model.md` - Card worth model implementation
- `docs/superpowers/plans/2026-08-02-desire-metric.md` - Desire metric and zero-prior worth implementation
- `docs/superpowers/plans/2026-08-07-maindeck-creature-split.md` - Maindeck creature / non-creature split implementation
- `docs/superpowers/plans/2026-08-07-prepared-cost-and-deck-hover-worth.md` - Prepared-spell mana cost and deck-builder hover worth/PVI implementation
- `docs/superpowers/plans/2026-08-07-recency-weighted-pick-score.md` - Recency-weighted pick score implementation (unifies pick-score formulas, adds session decay)
- `docs/superpowers/plans/2026-08-08-ingest-time-redaction.md` - Ingest-time privacy redaction implementation
- `docs/superpowers/plans/2026-08-08-mobile-viewport-and-queue-handle.md` - Mobile viewport units and queue drag handle implementation
- `docs/superpowers/plans/2026-08-08-sparkline-per-node-tooltips.md` - Sparkline per-node tooltips implementation
- `docs/superpowers/plans/2026-08-09-decklist-recovery.md` - Decklist recovery implementation
- `docs/superpowers/plans/2026-08-09-sideboard-marker-finding.md` - Why two malformed submissions are unrecoverable at source (NO-GO finding)
- `docs/superpowers/plans/2026-08-10-autopick-cascade-parity.md` - Auto-pick cascade parity implementation
- `docs/superpowers/plans/2026-08-10-deep-clean-fixes.md` - Deep clean fixes (2026-08-10 audit, this plan)
- `docs/superpowers/plans/2026-08-10-turso-read-reduction.md` - Turso read reduction implementation
- `docs/superpowers/plans/2026-11-30-pick-timing-board.md` - Pick timing board implementation
- `docs/superpowers/plans/2026-12-16-season-view.md` - Season view implementation
- `docs/superpowers/plans/2026-12-17-remove-in-app-drafting.md` - Remove in-app drafting implementation
