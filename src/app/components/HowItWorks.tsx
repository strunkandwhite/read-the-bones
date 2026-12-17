"use client";

import { CardStatusIcon } from "./CardStatusIcon";
import { PodViewIcon, DeckBuilderIcon } from "./icons";

/**
 * Collapsible "How it works" help section shown in the Settings panel.
 * Static content for people following a draft: the card list, deck builder,
 * pod view, season view and Add to Deck Builder. Reuses the same icons people
 * see in the toolbar and card table as visual cues.
 */
export function HowItWorks() {
  return (
    <details className="group mb-6">
      <summary className="flex cursor-pointer list-none items-center justify-between text-sm font-medium text-zinc-700 select-none dark:text-zinc-300">
        How it works
        <svg
          className="h-4 w-4 text-zinc-400 transition-transform group-open:rotate-180"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth={2}
          aria-hidden="true"
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
        </svg>
      </summary>

      <div className="mt-3 space-y-3 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
        <p>
          Read the Bones follows the cube&apos;s rotisserie drafts. Browse every card in the cube
          with stats from past drafts, and watch a draft as it happens.
        </p>

        <p>
          <span className="font-semibold text-zinc-700 dark:text-zinc-300">Following a draft.</span>{" "}
          Open Settings and choose a draft under Draft view. To follow one player, choose their seat
          next to it.
        </p>

        <div>
          <span className="font-semibold text-zinc-700 dark:text-zinc-300">Three views:</span>
          <ul className="mt-1.5 space-y-2 pl-1">
            <li>
              <span className="font-medium text-zinc-700 dark:text-zinc-300">Card list.</span> The
              main screen: every card in the cube, with stats from previous drafts. Click a card for
              details. Search supports Scryfall-style queries (e.g.{" "}
              <code className="rounded bg-zinc-200 px-1 dark:bg-zinc-700">t:creature</code>,{" "}
              <code className="rounded bg-zinc-200 px-1 dark:bg-zinc-700">c:ur</code>,{" "}
              <code className="rounded bg-zinc-200 px-1 dark:bg-zinc-700">o:flying</code>). Tap the{" "}
              <span className="font-semibold">?</span> by the search box for the full syntax.
            </li>
            <li>
              <span className="font-medium text-zinc-700 dark:text-zinc-300">Pick Score (P#).</span>{" "}
              How early a card tends to get taken, pooled across past drafts; lower is better. A
              recent draft counts for more than an old one, and drafts sharing a date count as one
              session, not one per pod. Between drafts the score holds steady; it only moves when
              new pick data lands, whether that&apos;s a new session or a late-syncing pod of the
              current one.
            </li>
            <li className="flex gap-2">
              <DeckBuilderIcon className="mt-0.5 h-4 w-4 shrink-0 text-zinc-500" />
              <span>
                <span className="font-medium text-zinc-700 dark:text-zinc-300">Deck builder.</span>{" "}
                The chosen seat&apos;s picks, laid out as a deck. Arrange them, add basic lands, and
                share the decklist. On a phone, the Deck Builder button shows just those cards in
                the card list instead.
              </span>
            </li>
            <li className="flex gap-2">
              <PodViewIcon className="mt-0.5 h-4 w-4 shrink-0 text-zinc-500" />
              <span>
                <span className="font-medium text-zinc-700 dark:text-zinc-300">Pod view.</span>{" "}
                Every seat&apos;s picks in one grid, then standings and match results once play
                starts. Its Season button shows every pod drafted on the same day. Season standings,
                here in Settings, does the same.
              </span>
            </li>
          </ul>
        </div>

        <p className="flex items-start gap-2">
          <span className="mt-0.5 shrink-0">
            <CardStatusIcon status="picked" />
          </span>
          <span>
            <span className="font-semibold text-zinc-700 dark:text-zinc-300">Picks.</span> Drafting
            happens in the draft&apos;s Google Sheet. New picks show up here within about a minute.
            In the card list, the chosen seat&apos;s picks have this mark. To see them, turn off
            Hide taken cards in Settings.
          </span>
        </p>

        <p>
          <span className="font-semibold text-zinc-700 dark:text-zinc-300">
            Add to Deck Builder.
          </span>{" "}
          With a seat chosen, click a card in the card list and press Add to Deck Builder. The card
          joins that seat&apos;s deck builder as one you hope to get. It is saved only in this
          browser. If the seat picks it, it stays as a pick. If other seats take every copy, it
          leaves the deck builder.
        </p>
      </div>
    </details>
  );
}
