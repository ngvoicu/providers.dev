// node scripts/no-drafts.ts: the first step of `npm run deploy`. A build that holds drafts (`npm run build:drafts`,
// `npm run dev`) is for a writer's own screen and is never deployed: this stops, naming them. Publish builds with
// `npm run build`, which puts no draft in (scripts/lib/article-drafts.ts).
import { join } from "node:path";
import { draftsIn } from "./lib/article-drafts.ts";
import { ROOT } from "./lib/files.ts";

const drafts = draftsIn(join(ROOT, "dist"));
if (drafts.length > 0) {
  console.error(`dist/ holds ${drafts.length === 1 ? "a draft" : "drafts"} (${drafts.join(", ")}): it was built with drafts and is not deployed. Run \`npm run build\` first.`);
  process.exit(1);
}
