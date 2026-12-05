/**
 * Dry run of the Room card migrations (`traces-to-cards`, `duck-posts-to-cards`) on a COPY of native.db:
 *
 *   cp "$HOME/Library/Application Support/squeak/native.db" /tmp/native-copy.db   (read-only on the live file)
 *   npx tsx scripts/dry-run-room-cards.ts /tmp/native-copy.db
 *
 * Prints how many Duck posts were absorbed into existing Tasks, how many new settled cards were made, how many replies
 * stayed messages, how many traces became cards, and the titles of the new cards. A backup is written beside the copy.
 * It refuses the live database and anything under the Squeak support folders (src/native/room-cards-dry-run.ts).
 */
import { dryRunRoomCards, formatDryRun } from "../src/native/room-cards-dry-run.js";

const target = process.argv[2];
if (!target) {
  console.error("Usage: npx tsx scripts/dry-run-room-cards.ts <path-to-a-copy-of-native.db>");
  process.exit(2);
}
try {
  console.log(formatDryRun(dryRunRoomCards(target)));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
