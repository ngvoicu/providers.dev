// data/authored/pi-providers.yaml, the repository's Pi snapshot, and a catalog of every provider models.dev or
// providers.dev has: what the build gives piProviders, for the tests of both buckets.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { storedPi } from "../scripts/lib/pi-sync.ts";
import { piProviderFacts } from "../src/core/pi.ts";
import type { PiProvidersInput } from "../src/core/pi-providers.ts";
import { AuthoredProvider, PiProvidersFile } from "../src/core/schema.ts";
import { ROOT } from "./helpers.ts";

const DATA = join(ROOT, "data");
const yaml = (path: string): unknown => parseYaml(readFileSync(path, "utf8"));

export function repositoryPiProviders(): PiProvidersInput {
  const stored = storedPi(DATA);
  if (stored.state !== "usable") throw new Error("the repository's Pi snapshot does not read");
  const upstream = readdirSync(join(DATA, "upstream", "providers")).filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -".json".length));
  const added = readdirSync(join(DATA, "authored", "providers")).filter((name) => name.endsWith(".yaml")).map((name) => AuthoredProvider.parse(yaml(join(DATA, "authored", "providers", name))).id);
  return { facts: piProviderFacts(stored.catalog), file: PiProvidersFile.parse(yaml(join(DATA, "authored", "pi-providers.yaml"))), catalog: new Set([...upstream, ...added]) };
}
