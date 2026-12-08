// Writes src/core/pi-cache-keeper-works-with.ts, the "Works with" list of pi-cache-keeper.providers.dev, from
// providers.dev's published match of Pi's providers (/api/v2/meta directory.pi_routes) and its providers' names (/api/v2/providers):
//   node scripts/pi-cache-keeper-works-with.ts                                   (the live v2 API)
//   PROVIDERS_DEV=http://localhost:PORT/api/v2 node scripts/pi-cache-keeper-works-with.ts
//   node scripts/pi-cache-keeper-works-with.ts --dir data/published/v2 --dry-run (local built v2 snapshot)
// The same list as pi-cache-keeper's README ("Works with"). Run it again when the match changes, and commit the file.
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values: args } = parseArgs({
  options: {
    dir: { type: "string" },
    "dry-run": { type: "boolean", default: false },
  },
});

const API = (process.env.PROVIDERS_DEV ?? "https://providers.dev/api/v2").replace(/\/+$/, "");
const OUT = join(import.meta.dirname, "..", "src", "core", "pi-cache-keeper-works-with.ts");

interface PiRoute {
  pi_provider: string;
  api_key: string[] | null;
  login: string[] | null;
}
interface SnapshotMeta {
  contract_version: number;
  dataset_version: string;
  generated_at: string;
}
interface MetaResponse extends SnapshotMeta {
  directory: {
    providers: string[];
    pi_routes: PiRoute[];
  };
}
interface Page<T> {
  data: T[];
  meta: SnapshotMeta;
  next_offset: number | null;
}

const FETCH_HEADERS = {
  accept: "application/json",
  "cache-control": "no-cache",
};

async function fetchMeta(): Promise<MetaResponse> {
  // /api/v2/meta rejects query parameters with HTTP 400; request the bare path with Cache-Control: no-cache.
  const response = await fetch(`${API}/meta`, { headers: FETCH_HEADERS });
  if (!response.ok) throw new Error(`/meta answered ${response.status}`);
  return (await response.json()) as MetaResponse;
}

async function allProviders(expectedVersion: string): Promise<Array<{ id: string; name: string }>> {
  const items: Array<{ id: string; name: string }> = [];
  for (let offset: number | null = 0; offset !== null; ) {
    const response = await fetch(`${API}/providers?limit=200&offset=${offset}`, { headers: FETCH_HEADERS });
    if (!response.ok) throw new Error(`/providers answered ${response.status}`);
    const body = (await response.json()) as Page<{ id: string; name: string }>;
    if (body.meta.dataset_version !== expectedVersion) {
      throw new Error(`/providers answered dataset ${body.meta.dataset_version}, expected ${expectedVersion}: run again`);
    }
    items.push(...body.data);
    offset = body.next_offset;
  }
  return items;
}

let meta: MetaResponse;
let providers: Array<{ id: string; name: string }>;
let sourceLabel: string;

if (args.dir) {
  const dir = resolve(args.dir);
  meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8")) as MetaResponse;
  const index = JSON.parse(readFileSync(join(dir, "index.json"), "utf8")) as { providers: Array<{ id: string; name: string }> };
  providers = index.providers;
  sourceLabel = "https://providers.dev/api/v2/meta";
} else {
  meta = await fetchMeta();
  providers = await allProviders(meta.dataset_version);
  sourceLabel = `${API}/meta`;
}

const piRoutes = meta.directory.pi_routes;
const nameOf = new Map(providers.map((provider) => [provider.id, provider.name]));
const name = (id: string) => nameOf.get(id) ?? id;
const unique = (names: string[]) => [...new Set(names)].sort((a, b) => a.localeCompare(b, "en"));

const logins = piRoutes.filter((item) => item.login !== null);
const keys = piRoutes.filter((item) => item.api_key !== null);
const coveredLogins = logins.filter((item) => (item.login?.length ?? 0) > 0);
const coveredKeys = keys.filter((item) => (item.api_key?.length ?? 0) > 0);
const absent = (items: PiRoute[], way: "login" | "api_key") =>
  items.filter((item) => item[way]?.length === 0).map((item) => item.pi_provider);
const said = (ids: string[]) => ids.map((id) => `Pi's ${id}`).join(", ");

// A login is named by the provider of its own login, the first the match names (Pi's openai login: the ChatGPT plan).
const loginItems = unique(coveredLogins.map((item) => name(item.login?.[0] ?? "")));
const keyItems = unique(coveredKeys.flatMap((item) => (item.api_key ?? []).map(name)));
const loginsAbsent = absent(logins, "login");
const keysAbsent = absent(keys, "api_key");

const data = {
  generated: true,
  asOf: meta.generated_at.slice(0, 10),
  groups: [
    {
      id: "logins",
      title: "Subscription logins",
      footer: "sub",
      items: loginItems,
      more: null,
      note: `${coveredLogins.length} of Pi's ${logins.length} subscription logins, by providers.dev's match. The lookup follows the login where its model has a matching entry. For ChatGPT through Pi's OpenAI API route, the extension checks both possible entries.${loginsAbsent.length > 0 ? ` Not on providers.dev: ${said(loginsAbsent)} login.` : ""}`,
      link: null,
    },
    {
      id: "api-keys",
      title: "API keys",
      footer: "api",
      items: keyItems,
      more: null,
      note: `${coveredKeys.length} of Pi's ${keys.length} providers that take an API key, by providers.dev's match. Where two are named for one key, the values they share, or the smaller, are used.${keysAbsent.length > 0 ? ` Not on providers.dev: ${said(keysAbsent)}.` : ""}`,
      link: { href: "https://github.com/ngvoicu/pi-cache-keeper#provider-support", label: "Each Pi provider and its match" },
    },
    {
      id: "gateway",
      title: "Through Provimux",
      footer: null,
      items: ["Devin", "Antigravity"],
      more: null,
      note: "Pi has no provider of its own for these logins; a gateway serves them. Through a gateway, the last answer's displayed figures can differ from the countdown.",
      link: { href: "https://provimux.providers.dev/", label: "Provimux" },
    },
  ],
};

const file = `// "Works with" on pi-cache-keeper.providers.dev: the logins and providers for whose matching models pi-cache-keeper
// looks up cache lifetimes, input limits and prices on providers.dev. It is about model data, not about where cached
// compaction works (the page's providers table says that).
//
// GENERATED by scripts/pi-cache-keeper-works-with.ts from ${sourceLabel}, dataset ${meta.dataset_version} of
// ${meta.generated_at.slice(0, 10)}; do not edit by hand. The logins and API keys are providers.dev's match of Pi's providers, by
// providers.dev's names; "Through Provimux" is not part of that match and is written in the script. The page
// (src/pages/pi-cache-keeper/index.astro, #works-with) reads WORKS_WITH and nothing else.

/** One way in: subscription logins, API keys, or logins a gateway serves. */
export interface WorksWithGroup {
  id: "logins" | "api-keys" | "gateway";
  title: string;
  /** How the footer names this way in (\`sub\`, \`api\`), or null where it has no one name. */
  footer: string | null;
  /** The logins or providers, by the names their vendors use. */
  items: string[];
  /** What the list leaves unnamed, in words, or null when the list is whole. */
  more: string | null;
  /** One sentence on how these are looked up. */
  note: string;
  /** Where the whole of it is, or what serves it; null for none. */
  link: { href: string; label: string } | null;
}

export interface WorksWith {
  /** False while the list is written by hand; true once it is made from providers.dev's published match. */
  generated: boolean;
  /** The day the list was written or generated, YYYY-MM-DD. */
  asOf: string;
  groups: WorksWithGroup[];
}

export const WORKS_WITH: WorksWith = ${JSON.stringify(data, null, 2).replace(/^(\s*)"(\w+)":/gm, "$1$2:")};
`;

if (args["dry-run"]) {
  console.log(`dry-run: ${loginItems.length} logins, ${keyItems.length} API providers (dataset ${meta.dataset_version}, contract v${meta.contract_version})`);
} else {
  writeFileSync(OUT, file);
  console.log(`wrote ${OUT}: ${loginItems.length} logins, ${keyItems.length} API providers (dataset ${meta.dataset_version}, contract v${meta.contract_version})`);
}
