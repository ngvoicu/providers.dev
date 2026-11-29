// node scripts/build-pages.ts: a step of `npm run build`, after the templates (scripts/lib/build-pages.ts). It places
// the publication's data in dist/ and writes every page and its markdown twin, 404.html, the sitemaps, llms.txt and
// _headers; it states how many, how long it took and the most memory it held, in the log and on GitHub in the run's
// summary. A page whose address another page has is left out with a warning, as /api/v1/meta lists it.
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { DATA, ROOT } from "./lib/files.ts";
import { buildPages } from "./lib/build-pages.ts";
import { takenIssues } from "../src/core/site-files.ts";

const n = (value: number): string => value.toLocaleString("en-US");
const report = await buildPages({ published: join(DATA, "published"), dist: join(ROOT, "dist") });
// The same words as /api/v1/meta's issue.
for (const issue of takenIssues(report.taken)) console.log(`::warning title=A page is not built::${issue.message} /api/v1/meta lists it (page-address-taken).`);
const line = `Pages: ${n(report.pages)} pages and ${n(report.twins)} markdown twins, 404.html, ${report.sitemaps} sitemaps, llms.txt and _headers, in ${report.seconds.toFixed(1)} s; the most memory held: ${n(Math.round(report.peak_mb))} MB.`;
console.log(line);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Pages\n\n${line}\n\n`);
