// node scripts/devin-check.ts (run by `npm run build`, after `npm run data`)
// Compare providers.dev's Devin prices with Devin's own models page, and warn of each difference (scripts/lib/devin-check.ts).
// It never fails the build: whatever it finds, or fails to find, it exits 0.
import { DATA } from "./lib/files.ts";
import { runDevinCheck } from "./lib/devin-check.ts";

try {
  await runDevinCheck({ dataDir: DATA, fetch, env: process.env });
} catch (error) {
  console.log(`warning: [devin-page] the check failed (${error instanceof Error ? error.message : String(error)})`);
}
process.exit(0);
