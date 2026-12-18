# Remove In-App Drafting

## Why

Every draft now runs in a Google Sheet and reaches the app through sync. The
in-app path (seat tokens, picking, queue, auto-pick, match entry, server-saved
decks) is unused: all four in-app drafts are `complete`, the last from
2026-08-06. It still costs upkeep, and it is why the deck builder has two
answers to "whose deck is this?" and two ways to save. The most recent deck bug,
one seat's edits overwriting another's, came from that split.

## Goal

One kind of draft, and an app shaped as if there had only ever been one. A
smaller app with the same seams would not meet the goal: modules that existed to
separate two modes should collapse, and names that describe the old mode should go.

## Non-goals

- Changing the database. No migration, no deleted rows. Columns and tables only
  in-app drafts used stay in place, unread.
- New features, or changes to sync, stats, search or the season view.
- Renaming `/api/drafts/[id]/live`. Open tabs poll it across a deploy, and "live
  board state" still describes it.

## What stays working

- The four old drafts stay viewable: board, standings, stats, season view, and
  player names, which are read from `seat_tokens.display_name`.
- Everything a sheet-draft viewer has today: pod view, standings, match grid,
  deck builder, "Add to Deck Builder", sharing, season view and its read-only decks.
- Arrangements and added cards already in viewers' browsers. The localStorage
  keys `localDeckState:<draft>:<seat>`, `localFloats:<draft>:<seat>`,
  `activeDraft`, `selectedSeats`, `hideTaken` and `deckBuilderOpen` keep their
  names and formats.

## What is deliberately lost

- Arrangements saved on the server for the four old drafts. Those seats show a
  deck built from picks, which the viewer can then arrange in their browser.
- `draft:admin` subcommands `undo-pick`, `edit-pick`, `enter-match`,
  `regen-token` and `reorder-seats`. For a sheet draft the sheet is the source of
  truth. `set-phase`, `add-ban` and `remove-ban` stay.
- Highlighting of "my" seat on the board and standings. Only a signed-in player
  ever saw it.

## Design

### Removed outright

Seat tokens and everything behind them: the `pick`, `queue`, `float`, `me`,
`seat-settings`, `match` and `deck-state` routes; `processPick`, `tokenAuth`;
the queue, float and WIP-deck queries; the create-live and start scripts; the
cron's auto-pick nudge; the queue panel, pick autocomplete, hold-to-pick button
and inline name editing.

### The deck builder

`liveStore` and `stores/live/*` become one `deckStore` plus a small localStorage
module. It holds the deck on screen, the added cards and one `deckView`:

| `deckView` | Deck comes from | Added cards | Edits saved |
|---|---|---|---|
| `own` | localStorage for the selected draft and seat, else the picks | yes | yes |
| `peek` | the seat's picks (season view) | no | no; read-only |
| `shared` | the snapshot | no | no |

Three rules replace the old ordering machinery:

1. **Loading is synchronous.** Changing draft or seat replaces the deck and the
   added cards together, from localStorage. There is no loading flag, request to
   supersede, or window where one seat's cards sit under another's name.
2. **Only the user's own edits are saved, immediately.** Adding newly synced
   picks, splitting rows, or an added card being picked or fully taken changes what
   is on screen and is never written. So no
   dirty flag, debounce, in-flight save, or "ignore the first rebuild".
3. **The deck's own `draftId`/`seat` decides where it is saved**, never the
   current selection.

A deck is filled from picks only when its identity matches the selection, the
board has loaded, and no running card fetch could still bring a pick's details.
Those waits serve sheet drafts and stay.

### Polling

`/live` loses the per-seat payload, `isSheetDraft` and `recentPicks` (nothing
reads it). Its change signature becomes `phase|matchCount`: seat names can no
longer change. On the client one function does every poll, and each response
applies only if it started later than the last applied one. That replaces the
separate refresh path, the fetch generation, `pickVersion` and `pollCount`.

### Match results

The standings tables and match grid become display-only. The optimistic overlay
goes.

## Visible changes

- On phones the Deck Builder button filters the table to the selected seat's
  cards. Today it does nothing unless signed in, because the filter tested for a
  token.
- Adding or removing a card is not offered while a shared deck, or a deck opened
  from the season view, is on screen. Today the button appears with a shared deck
  and overwrites the viewer's stored cards for that seat.
- Changing seat while viewing a shared deck shows that seat's deck. Today the
  snapshot stays up under the new seat's name. Closing the shared deck also returns
  to the own deck; today the snapshot stays until the draft changes.
- An added card that is picked or fully taken is hidden, not deleted, so it comes
  back if the sheet is corrected.
- "Floated" reads "added" on screen, matching the "Add to Deck Builder" button.
- "Add to Deck Builder" is not offered on a card the seat already picked, even if
  copies remain. Today the added card is removed again at once.
- "Saving" no longer appears; "Saved" still flashes after an edit, and only if
  the write succeeded.
- Settings' "How it works" describes viewing a draft, not playing one.
