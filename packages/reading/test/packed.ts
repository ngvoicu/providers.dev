// node test/packed.ts [archive.tgz]: the tests against the package as npm ships it. Packs this folder (or takes the
// archive named), unpacks it into a temporary folder, checks what it holds, and runs test/*.test.ts with
// READING_PACKAGE set to it, so they import dist/index.js and read the archive's examples.json. Run `npm run build`
// first: the archive holds dist/ as it is.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const scratch = mkdtempSync(join(tmpdir(), "providers-dev-reading-"));

/** Every file the archive must hold, and nothing else. */
const EXPECTED = [
  "CHANGELOG.md",
  "LICENSE",
  "README.md",
  "dist/index.d.ts",
  "dist/index.js",
  "dist/read.d.ts",
  "dist/read.js",
  "examples.json",
  "package.json",
];

try {
  let archive = process.argv[2] ? resolve(process.argv[2]) : null;
  if (!archive) {
    const packed = JSON.parse(execFileSync("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", scratch], { cwd: root, encoding: "utf8" })) as Array<{ filename: string }>;
    archive = join(scratch, packed[0]!.filename);
  }
  const listed = execFileSync("tar", ["-tzf", archive], { encoding: "utf8" }).split("\n").filter(Boolean).map((name) => name.replace(/^package\//, "")).sort();
  if (JSON.stringify(listed) !== JSON.stringify(EXPECTED)) {
    throw new Error(`the archive holds\n  ${listed.join("\n  ")}\nnot\n  ${EXPECTED.join("\n  ")}`);
  }
  execFileSync("tar", ["-xzf", archive, "-C", scratch]);
  const tests = readdirSync(here).filter((name) => name.endsWith(".test.ts")).map((name) => join(here, name));
  execFileSync(process.execPath, ["--experimental-strip-types", "--test", ...tests], { stdio: "inherit", env: { ...process.env, READING_PACKAGE: join(scratch, "package") } });
  console.log(`The packed package passes: ${archive}`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
