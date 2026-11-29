// "Works with" on pi-cache-keeper.providers.dev: the logins and providers for whose matching models pi-cache-keeper
// looks up cache lifetimes, input limits and prices on providers.dev. It is about model data, not about where cached
// compaction works (the page's providers table says that).
//
// WRITTEN BY HAND, TO BE REPLACED. This is the list as it stood on 2026-11-29. The complete list is to be generated
// from the match between Pi's provider ids and providers.dev's, once providers.dev publishes that match. The page
// (src/pages/pi-cache-keeper/index.astro, #works-with) reads WORKS_WITH and nothing else: a generated list in this
// shape takes this file's place, with `generated: true`, and the page then drops its "listed by hand" line by itself.

/** One way in: subscription logins, API keys, or logins a gateway serves. */
export interface WorksWithGroup {
  id: "logins" | "api-keys" | "gateway";
  title: string;
  /** How the footer names this way in (`sub`, `api`), or null where it has no one name. */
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

export const WORKS_WITH: WorksWith = {
  generated: false,
  asOf: "2026-11-29",
  groups: [
    {
      id: "logins",
      title: "Subscription logins",
      footer: "sub",
      items: ["Claude Pro and Max", "ChatGPT and Codex", "Meta", "GitHub Copilot"],
      more: null,
      note: "The lookup follows the login where its model has a matching entry. For ChatGPT through Pi's OpenAI API route, the extension checks both possible entries.",
      link: null,
    },
    {
      id: "api-keys",
      title: "API keys",
      footer: "api",
      items: ["Anthropic", "OpenAI", "Google", "OpenRouter"],
      more: "and every other provider that providers.dev lists under the id Pi uses for it",
      note: "A key is looked up as the provider's API, for each model with a matching entry.",
      link: { href: "https://providers.dev/providers/", label: "Providers on providers.dev" },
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
