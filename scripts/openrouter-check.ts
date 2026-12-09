// node scripts/openrouter-check.ts [--file <path>]
// Read-only drift check of providers.dev's built OpenRouter text-token prices against OpenRouter's public
// GET /api/v1/models JSON (scripts/lib/openrouter-check.ts). Warning-only: always exits 0 and writes nothing to data/.
import { DATA } from "./lib/files.ts";
import { parseOpenRouterArgs, runOpenRouterCheck, shouldSkipOpenRouterCheck } from "./lib/openrouter-check.ts";

const argv = process.argv.slice(2);
if (shouldSkipOpenRouterCheck(process.env, argv)) {
  console.log("OpenRouter models: skipped (offline / SKIP_OPENROUTER_CHECK)");
  process.exit(0);
}
const parsedArgs = parseOpenRouterArgs(argv);
if ("error" in parsedArgs) {
  const line = `OpenRouter models check arguments are invalid (${parsedArgs.error})`;
  console.log(`OpenRouter models: unreadable (${parsedArgs.error})`);
  console.log(process.env.GITHUB_ACTIONS === "true" ? `::warning title=OpenRouter models::${line}` : `warning: [openrouter-models] ${line}`);
  process.exit(0);
}
try {
  await runOpenRouterCheck({
    dataDir: DATA,
    fetch,
    ...(parsedArgs.filePath !== undefined ? { filePath: parsedArgs.filePath } : {}),
    env: process.env,
  });
} catch (error) {
  console.log(`warning: [openrouter-models] the check failed (${error instanceof Error ? error.message : String(error)})`);
}
process.exit(0);
