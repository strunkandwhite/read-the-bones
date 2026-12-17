// scripts/draft-admin.ts
//
// Admin subcommands for draft management.
// Usage: pnpm draft:admin <subcommand> <name> [options]
//
// Subcommands:
//   set-phase <name> --phase <phase>           Update draft phase
//   add-ban <name> --card <name>               Add a card to banned list
//   remove-ban <name> --card <name>            Remove a card from banned list

import { createClient, type Client } from "@libsql/client";
import { loadEnv } from "../src/core/db/ingest/utils";
import { slugify } from "./lib/slugify";

function getArg(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return undefined;
  return args[idx + 1];
}

function requireArg(args: string[], flag: string): string {
  const value = getArg(args, flag);
  if (!value) throw new Error(`${flag} is required`);
  return value;
}

const VALID_PHASES = ["setup", "drafting", "playing", "complete"] as const;

function createDbClient() {
  return createClient({
    url: process.env.TURSO_DATABASE_URL!,
    authToken: process.env.TURSO_AUTH_TOKEN!,
  });
}

// ---------------------------------------------------------------------------
// Subcommands
// ---------------------------------------------------------------------------

async function setPhase(client: Client, draftId: string, args: string[]) {
  const phase = requireArg(args, "--phase");
  if (!VALID_PHASES.includes(phase as (typeof VALID_PHASES)[number])) {
    throw new Error(`Invalid phase "${phase}". Valid phases: ${VALID_PHASES.join(", ")}`);
  }

  const result = await client.execute({
    sql: "UPDATE drafts SET phase = ? WHERE draft_id = ?",
    args: [phase, draftId],
  });
  if (result.rowsAffected === 0) throw new Error(`Draft "${draftId}" not found`);

  console.log(`Draft "${draftId}" phase set to "${phase}"`);
}

async function loadBannedCards(client: Client, draftId: string): Promise<string[]> {
  const draft = await client.execute({
    sql: "SELECT banned_cards FROM drafts WHERE draft_id = ?",
    args: [draftId],
  });
  if (draft.rows.length === 0) throw new Error(`Draft "${draftId}" not found`);

  return draft.rows[0].banned_cards ? JSON.parse(draft.rows[0].banned_cards as string) : [];
}

async function saveBannedCards(client: Client, draftId: string, bannedCards: string[]) {
  await client.execute({
    sql: "UPDATE drafts SET banned_cards = ? WHERE draft_id = ?",
    args: [bannedCards.length > 0 ? JSON.stringify(bannedCards) : null, draftId],
  });
}

async function addBan(client: Client, draftId: string, args: string[]) {
  const cardName = requireArg(args, "--card");
  const existing = await loadBannedCards(client, draftId);

  if (existing.includes(cardName)) {
    console.log(`"${cardName}" is already banned in draft "${draftId}"`);
    return;
  }

  existing.push(cardName);
  await saveBannedCards(client, draftId, existing);

  console.log(`Added "${cardName}" to banned cards in draft "${draftId}"`);
  console.log(`  Banned cards: ${existing.join(", ")}`);
}

async function removeBan(client: Client, draftId: string, args: string[]) {
  const cardName = requireArg(args, "--card");
  const existing = await loadBannedCards(client, draftId);

  const idx = existing.indexOf(cardName);
  if (idx === -1) {
    console.log(`"${cardName}" is not banned in draft "${draftId}"`);
    return;
  }

  existing.splice(idx, 1);
  await saveBannedCards(client, draftId, existing);

  console.log(`Removed "${cardName}" from banned cards in draft "${draftId}"`);
  if (existing.length > 0) {
    console.log(`  Remaining banned cards: ${existing.join(", ")}`);
  } else {
    console.log(`  No banned cards remaining`);
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const USAGE = `Usage: pnpm draft:admin <subcommand> <name> [options]

Subcommands:
  set-phase <name> --phase <phase>           Update draft phase
  add-ban <name> --card <name>               Add a card to banned list
  remove-ban <name> --card <name>            Remove a card from banned list`;

async function main() {
  loadEnv();

  const subcommand = process.argv[2];
  const draftName = process.argv[3];

  if (!subcommand || !draftName) {
    console.log(USAGE);
    process.exit(1);
  }

  const draftId = slugify(draftName);
  const client = createDbClient();
  const remainingArgs = process.argv.slice(4);

  switch (subcommand) {
    case "set-phase":
      await setPhase(client, draftId, remainingArgs);
      break;
    case "add-ban":
      await addBan(client, draftId, remainingArgs);
      break;
    case "remove-ban":
      await removeBan(client, draftId, remainingArgs);
      break;
    default:
      console.error(`Unknown subcommand: ${subcommand}\n`);
      console.log(USAGE);
      process.exit(1);
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
