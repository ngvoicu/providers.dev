// Where a compiled article goes (src/core/articles.ts). A published one is a record in the template build, which
// scripts/build-pages.ts sets into the site's shell. A draft is never in the build that is deployed: its record is
// kept beside the repository's files, outside dist/, and whatever of it the template build copied into dist/ (its
// pictures) is taken out again. Only a build that asks for drafts (`npm run build:drafts`, `npm run dev`) puts them in,
// and `npm run deploy` refuses such a build.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ARTICLES, ARTICLES_COMPILED, ArticleSchema, type Article } from "../../src/core/articles.ts";

/** Set to 1, the build puts drafts in: a build for a writer's own screen, never deployed. */
export const DRAFTS_ENV = "ARTICLE_DRAFTS";
/** Where every build keeps the records of the drafts, under the repository's root: not in git, not in dist/. */
export const DRAFTS_KEPT = join(".drafts", "articles");

export interface PlacedArticles { published: string[]; drafts: string[] }

/**
 * The articles Astro compiled (`dist/reference-content/articles/{slug}/index.html`), checked and placed: each
 * published one as `{slug}.json` there; each draft as `{slug}.json` in `kept`, and in dist/ only where `drafts` is
 * true. Without it, a draft's own folder of the site (`dist/articles/{slug}/`, its pictures from public/) is removed.
 */
export function placeArticles(options: { dist: string; kept: string; drafts: boolean }): PlacedArticles {
  const { dist, kept, drafts } = options;
  const compiled = join(dist, ARTICLES_COMPILED);
  rmSync(kept, { recursive: true, force: true });
  const placed: PlacedArticles = { published: [], drafts: [] };
  if (!existsSync(compiled)) return placed;
  const titles = new Map<string, string>();
  for (const entry of readdirSync(compiled, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const directory = join(compiled, entry.name);
    const article: Article = ArticleSchema.parse(JSON.parse(readFileSync(join(directory, "index.html"), "utf8").replace(/^<!doctype html>/i, "")));
    if (article.slug !== entry.name) throw new Error(`The article ${entry.name} says its slug is ${article.slug}.`);
    // No two pages of the site share a title.
    const twin = titles.get(article.title);
    if (twin) throw new Error(`The articles ${twin} and ${article.slug} have the same title.`);
    titles.set(article.title, article.slug);
    rmSync(directory, { recursive: true });
    const record = JSON.stringify(article);
    if (article.draft) {
      mkdirSync(kept, { recursive: true });
      writeFileSync(join(kept, `${article.slug}.json`), record);
      placed.drafts.push(article.slug);
      if (!drafts) {
        rmSync(join(dist, ARTICLES, article.slug), { recursive: true, force: true });
        continue;
      }
    } else placed.published.push(article.slug);
    writeFileSync(`${directory}.json`, record);
  }
  return placed;
}

/** The records of a folder of compiled articles, by slug; none where there is no such folder. */
export function articleRecords(folder: string): Article[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder).filter((name) => name.endsWith(".json")).sort().map((name) => ArticleSchema.parse(JSON.parse(readFileSync(join(folder, name), "utf8"))));
}

/** The drafts a built folder holds: none in a build that may be deployed. */
export function draftsIn(dist: string): string[] {
  return articleRecords(join(dist, ARTICLES_COMPILED)).filter((article) => article.draft).map((article) => article.slug);
}
