# Season View

## Why

Players want to see how the other pods in their season are going. Today that
means finding the pod's Discord channel, going through its pins, opening the
sheet and finding the right tab, which is worst on a phone. The app already syncs every
pod's results, but shows them one pod at a time.

## Goal

One view showing every pod in a season, reachable by link, useful on a phone.

## Non-goals

- Champ pod, qualification, or any ranking across pods.
- Player names for Sheets drafts. Seats stay "Seat N"; in-app drafts keep the
  display names they already show.
- Submitted decklists. Decks are built from a seat's picks.
- Reporting or editing results. That stays in the pod view.

## Approaches considered

- **A. Separate `/season` page linking into the main page.** Lightest on a phone,
  but every deck click is a page load.
- **B. Separate page with the deck builder embedded.** No navigation, but the
  builder depends on the main page's stores, so it is the most work and risk.
- **C. A view inside the main page, like the pod view. Chosen.** It keeps the app
  to a single page, and the deck builder is already there. The cost is that a
  phone loads the main page first; the view softens this by fetching its own
  small payload and not waiting for card data.

## Design

Decided with Jack: season = draft date, approach C, the entry points, records only
on phones, full grids on desktop, decks from picks. The rest are proposals.

### Season

A season is every draft sharing a `draft_date`. Nothing new is stored.

### Opening it

- A "Season" button in the pod view header opens that pod's season.
- A "Season standings" button in Settings opens the active draft's season, or the
  latest one when no draft is active.
- `/?season=2026-12-05` opens that season on load, and `/?season=latest` the
  newest. Opening or switching seasons updates the URL so it can be copied;
  closing removes the parameter.
- A picker in the header switches seasons, newest first.

### What it shows

Pods are listed by name, each with its phase and "37 of 45 played". A pod that is
still drafting or not yet started says so instead of showing an empty grid.

**Desktop (640px and up):** the full match grid per pod, read-only, rows in seat
order, with a W-L column after the player.

    Fatal Push · playing · 37 of 45 played
              W-L   Seat 1  Seat 2  Seat 3 ...
    Seat 1    5-2     X      2-1     0-2
    Seat 2    3-4    1-2      X      2-0

**Phone (under 640px):** the standings table (match and game records, OMW%, OGW%),
in standings order and without player links. First built as records only; Jack
asked for the full table after trying it.

    Fatal Push          37 of 45 played
     Seat 4    7-1
     Seat 9    6-2

### Clicking a player (desktop)

- Selects that pod and seat and opens the existing deck builder over the season
  view, filled from the seat's picks.
- Closing the builder returns to the season view and restores the pod and seat
  that were selected before. The temporary selection is never written to
  localStorage, so a reload also returns to the viewer's own.
- For Sheets drafts the builder keeps its current behaviour: an arrangement is
  saved in the viewer's browser, per pod and seat.
- Opted-out seats show their record but are not clickable: no picks are stored.

### Protecting the viewer's own deck

In an in-app draft, the deck builder loads and saves using the viewer's seat token
even when another seat is selected. Viewing another seat could therefore overwrite
the viewer's saved deck with that seat's cards. This is reachable today through
the seat picker in Settings, and this feature would make it common.

Fix: use the token for deck state only when the selected seat is the token's own.
Any other seat starts from its picks and is not saved. The builder header names
the seat being viewed, not the viewer's.

### Data

- A new public `GET /api/seasons/[date]` (a date or `latest`) returns the list of
  season dates and, per pod: id, name, phase, seat count, seat names, opted-out
  seats, standings and matches. All of this is already public per draft.
- It reads all pods in a fixed number of queries, not one set per pod. The sort
  and tiebreaker logic in `getStandings` moves into a pure function that both use.
- Responses are CDN-cached for 60 seconds, and an open view refetches every 60
  seconds. New pods and results appear without a redeploy. A result reported in
  the pod view can take a minute or two to show here.
- An unknown date returns 404, and the view says the season was not found. A
  failed refresh keeps the last data on screen.

### Testing

- Unit: the extracted standings function, the season query and route, and the
  deck-state guard (another seat never loads or saves with the viewer's token).
- Component: grid with W-L column, opted-out seat not clickable, unstarted pod.
- E2E: open by link; desktop click opens the builder and closing restores the
  previous pod and seat; a phone viewport shows standings and no grid.

## Left to the builder

Desktop layout (one or two grids per row), exact styling, component and file names.
