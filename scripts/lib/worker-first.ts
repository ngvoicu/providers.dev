// The build gate that replaces a fail-closed `"/*"` in wrangler.jsonc (docs/design/dynamic-markdown-twins.md,
// section 5): every uploaded file in `dist` outside FILES_FIRST must be matched by WORKER_FIRST at every address the
// file answers at under `html_handling: "auto-trailing-slash"`, with and without `.html` and `index.html`.
import { FILES_FIRST, workerFirst } from "../../src/core/served-pages.ts";
import { uploadedFiles } from "./count-files.ts";

const FILES_FIRST_PREFIXES = FILES_FIRST.map((pattern) => pattern.slice(0, -1));

function inFilesFirst(relativePath: string): boolean {
  const address = `/${relativePath}`;
  return FILES_FIRST_PREFIXES.some((prefix) => address.startsWith(prefix));
}

function addVariants(set: Set<string>, address: string): void {
  set.add(address);
  if (address === "/index.html") {
    set.add("/");
  } else if (address.endsWith("/index.html")) {
    const dir = address.slice(0, -"index.html".length);
    set.add(dir);
    set.add(dir.slice(0, -1));
  } else if (address.endsWith(".html")) {
    set.add(address.slice(0, -".html".length));
  }
}

/** Every address at which `relativePath` (under `dist/`, POSIX `/`) answers under `auto-trailing-slash`. */
export function fileAddresses(relativePath: string): string[] {
  const addresses = new Set<string>();
  const raw = `/${relativePath}`;
  const encoded = `/${relativePath.split("/").map(encodeURIComponent).join("/")}`;
  addVariants(addresses, raw);
  addVariants(addresses, encoded);
  return [...addresses];
}

/** The files of `dist` outside FILES_FIRST that no WORKER_FIRST pattern covers: the build fails unless empty. */
export function uncoveredFiles(dist: string): string[] {
  const uncovered: string[] = [];
  for (const file of uploadedFiles(dist)) {
    if (inFilesFirst(file)) continue;
    if (fileAddresses(file).some((address) => !workerFirst(address))) uncovered.push(file);
  }
  return uncovered.sort();
}

/** Human-readable failure message when uncovered files exist outside FILES_FIRST. */
export function uncoveredMessage(files: readonly string[]): string {
  const sample = files.slice(0, 10).join(", ");
  const extra = files.length > 10 ? ` (and ${files.length - 10} more)` : "";
  return `Worker-first routing does not cover ${files.length} file${files.length === 1 ? "" : "s"} outside FILES_FIRST: ${sample}${extra}. Add a pattern to WORKER_FIRST in src/core/served-pages.ts and run_worker_first in wrangler.jsonc.`;
}
