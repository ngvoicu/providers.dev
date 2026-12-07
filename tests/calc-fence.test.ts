// Import fence for the pure calculator modules (after tests/pi-fence-imports.test.ts; docs/design/cache-calculator.md section 5 & 7.10).
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT } from "./helpers.ts";

const SELECT = "src/core/v2/select.ts";
const DECIMAL = "src/core/calc-decimal.ts";
const CALC = "src/core/calc.ts";
const CALC_URL = "src/core/calc-url.ts";
const CALC_VIEW = "src/core/calc-view.ts";
const FORMAT = "src/core/format.ts";
const CLIENT = "src/client/calculator.ts";
const PAGE = "src/core/calculator-page.ts";

// The script's closure. src/core/format.ts is not in it: the catalog's script imports that file too, and a module
// two scripts share is lifted by the bundler into a file of its own, so the view carries its four formatters itself
// (tests/calc-view.test.ts holds them equal to format.ts's). The page's module is build-only and may import it.
const ALLOWED_CLOSURE = new Set([SELECT, DECIMAL, CALC, CALC_URL, CALC_VIEW, CLIENT]);

const PER_MODULE_VALUE_IMPORTS: Record<string, readonly string[]> = {
  [SELECT]: [],
  [DECIMAL]: [],
  [CALC]: [SELECT, DECIMAL],
  [CALC_URL]: [CALC],
  [CALC_VIEW]: [DECIMAL],
  [CLIENT]: [CALC, CALC_URL, CALC_VIEW],
  [PAGE]: [CALC, CALC_URL, FORMAT, "src/core/pi-cache-keeper-site.ts", "src/core/provimux-site.ts"],
  [FORMAT]: [],
};

interface Ref {
  file: string;
  target: string;
  typeOnly: boolean;
  text: string;
}

function references(file: string): Ref[] {
  const text = readFileSync(join(ROOT, file), "utf8");
  const out: Ref[] = [];
  const toTarget = (specifier: string): string =>
    specifier.startsWith(".") ? relative(ROOT, resolve(dirname(join(ROOT, file)), specifier)) : specifier;
  for (const m of text.matchAll(/\b(import|export)\s+(type\s+)?([^;]*?)\s+from\s+["']([^"']+)["']/g)) {
    out.push({ file, target: toTarget(m[4]!), typeOnly: m[2] !== undefined, text: m[0] });
  }
  for (const m of text.matchAll(/\bimport\s+["']([^"']+)["']/g)) {
    out.push({ file, target: toTarget(m[1]!), typeOnly: false, text: m[0] });
  }
  for (const m of text.matchAll(/\bimport\s*\(\s*["'`]([^"'`]+)["'`]\s*\)/g)) {
    out.push({ file, target: toTarget(m[1]!), typeOnly: false, text: m[0] });
  }
  return out;
}

function reachableValues(roots: readonly string[]): { visited: Set<string>; bad: string[] } {
  const visited = new Set<string>();
  const bad: string[] = [];
  const queue = [...roots];
  while (queue.length > 0) {
    const file = queue.shift()!;
    if (visited.has(file)) continue;
    visited.add(file);
    for (const ref of references(file)) {
      if (ref.typeOnly) continue;
      if (ref.target === "zod" || ref.target.startsWith("zod/") || ref.target.startsWith("node:")) {
        bad.push(`${file}: forbidden value import ${ref.target}`);
        continue;
      }
      if (!ALLOWED_CLOSURE.has(ref.target)) {
        bad.push(`${file}: unexpected value import ${ref.target}`);
        continue;
      }
      if (existsSync(join(ROOT, ref.target))) queue.push(ref.target);
    }
  }
  return { visited, bad };
}

describe("10. calculator static import & purity fence", () => {
  const pureModules = [SELECT, DECIMAL, CALC, CALC_URL, CALC_VIEW];

  it("keeps the reachable value-import graph inside the design table with zero zod and zero node:*", () => {
    const roots = existsSync(join(ROOT, CLIENT)) ? [CLIENT, ...pureModules] : pureModules;
    const { visited, bad } = reachableValues(roots);
    expect(bad).toEqual([]);
    for (const file of visited) {
      expect(ALLOWED_CLOSURE.has(file), file).toBe(true);
    }
  });

  it("enforces exact per-module value imports from section 5", () => {
    for (const [file, allowed] of Object.entries(PER_MODULE_VALUE_IMPORTS)) {
      const valueTargets = [...new Set(references(file).filter((r) => !r.typeOnly).map((r) => r.target))].sort();
      expect(valueTargets, file).toEqual([...allowed].sort());
    }
  });

  it("contains zero zod references, zero node:* imports, and zero DOM/network/clock/random/eval calls in pure modules", () => {
    const forbidden: [string, RegExp][] = [
      ["zod", /["']zod(?:\/[^"']*)?["']/],
      ["node:", /["']node:[^"']+["']/],
      ["window", /\bwindow\b/],
      ["document", /\bdocument\b/],
      ["localStorage", /\blocalStorage\b/],
      ["sessionStorage", /\bsessionStorage\b/],
      ["fetch(", /\bfetch\s*\(/],
      ["Date.now", /\bDate\.now\b/],
      ["Math.random", /\bMath\.random\b/],
      ["eval(", /\beval\s*\(/],
      ["new Function", /\bnew\s+Function\b/],
    ];
    for (const file of pureModules) {
      const raw = readFileSync(join(ROOT, file), "utf8");
      // Strip comments so JSDoc descriptions ("zero DOM, zero node:*, zero zod") don't false-positive.
      const code = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      for (const [label, pattern] of forbidden) {
        expect(pattern.test(code), `${file} must not use ${label}`).toBe(false);
      }
    }
  });
});
