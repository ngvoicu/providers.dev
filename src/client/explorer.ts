// Enhance the server-rendered table. Interactive queries fetch the internal same-origin `/_catalog/entries`
// endpoint (which shares the exact v3 query index and row order of `/api/v3/entries` while hydrating rich Summary rows);
// the visible JSON link and copy button always point to public `/api/v3/entries`.
import { lifetimeChoice, lifetimeLabel } from "../core/catalog-filters.ts";
import type { CatalogRow } from "../core/catalog-row.ts";
import type { Envelope } from "../core/catalog-view.ts";
import { exact, type Today } from "../core/format.ts";
import { parseQuery, serializeQuery, SITE_DEFAULT, type Query, type SortKey } from "../core/query.ts";
import { rowHtml, tableHead } from "../core/render/row.ts";
import { INTERNAL_CATALOG_ENTRIES } from "../core/v3/routes.ts";

const form = document.getElementById("filters") as HTMLFormElement;
const table = document.getElementById("entries") as HTMLTableElement;
const head = document.getElementById("head") as HTMLElement;
const rows = document.getElementById("rows") as HTMLElement;
const count = document.getElementById("count") as HTMLElement;
const page = document.getElementById("page") as HTMLElement;
const prev = document.getElementById("prev") as HTMLAnchorElement;
const next = document.getElementById("next") as HTMLAnchorElement;
const empty = document.getElementById("empty") as HTMLElement;
const failed = document.getElementById("failed") as HTMLElement;
const apiLink = document.getElementById("api-link") as HTMLAnchorElement;
const apiCopy = document.getElementById("api-copy") as HTMLButtonElement;
// Today, the published stale threshold and provider documentation sets as the server wrote them for this page.
// A new publication reloads the page, so these always match the rows' publication.
const today: Today = {
  date: new Date(table.dataset.now ?? Date.now()),
  ...(table.dataset.publication ? { generated_at: table.dataset.publication } : {}),
  stale_after_days: Number(table.dataset.staleAfterDays),
  docs: table.dataset.docs ? (JSON.parse(table.dataset.docs) as Today["docs"]) : [],
};

const FIELDS = ["q", "provider", "access", "type", "cache", "cache_mode", "lifetime_basis", "origin", "min_input_window", "min_output", "max_age_months", "evaluated", "cache_management", "disagree"] as const;
const cacheManagementToggle = document.getElementById("show-cache-management") as HTMLInputElement;
/** The visitor's own choice to see the Cache management column, kept in their browser. */
const CACHE_MANAGEMENT_KEY = "providers-dev:show-cache-management";
/** The options this script added to a list, for a value of a shared link that the list does not offer. */
const fromLink = new WeakSet<HTMLOptionElement>();

const providerNames = Object.fromEntries([...document.querySelectorAll<HTMLOptionElement>("#provider-ids option")].map((option) => [option.value, option.textContent ?? option.value]));
let active: AbortController | undefined;
let query: Query = readUrl();

const siteDefault = (): Query => {
  const parsed = parseQuery(new URLSearchParams(SITE_DEFAULT), false);
  if (!parsed.ok) throw new Error("SITE_DEFAULT is not a valid query");
  return parsed.query;
};

function readUrl(): Query {
  const params = new URLSearchParams(location.search);
  // Without a sort in the address, the site's own order applies (our evidence first).
  if (!params.has("sort")) for (const [name, value] of new URLSearchParams(SITE_DEFAULT)) if (!params.has(name)) params.set(name, value);
  let parsed = parseQuery(params, false);
  if (!parsed.ok) {
    // A shared link with a bad value still opens: the bad parameters are dropped.
    for (const error of parsed.errors) params.delete(error.param);
    parsed = parseQuery(params, false);
  }
  return parsed.ok ? parsed.query : siteDefault();
}

/** The address of a view: the site's default order is left out, any other order is spelled out. */
function siteSearch(): string {
  const api = serializeQuery(query);
  const params = new URLSearchParams(api);
  if (query.sort === "verified" && query.order === "desc") {
    params.delete("sort");
    params.delete("order");
  } else if (query.sort === "provider") {
    params.set("sort", "provider");
  }
  return params.toString();
}

function control(name: string): HTMLInputElement | HTMLSelectElement | null {
  return form.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement | null;
}

/** What a control shows for the query's value. Both lifetime bases, in either order, are the one "Has data" choice. */
function fieldText(name: (typeof FIELDS)[number]): string {
  if (name === "lifetime_basis") return lifetimeChoice(query.lifetime_basis);
  const value = query[name];
  return value === undefined ? "" : Array.isArray(value) ? value.join(",") : String(value);
}

function fillForm(): void {
  for (const name of FIELDS) {
    const element = control(name);
    if (!element) continue;
    const text = fieldText(name);
    if (element instanceof HTMLSelectElement) {
      // An option a shared link brought leaves with its value: after "Clear filters" the list is the page's own again.
      for (const option of [...element.options]) if (fromLink.has(option) && option.value !== text) option.remove();
      // A shared link may carry a value the list does not offer (a number of months, one lifetime basis): it gets its own option.
      if (text && ![...element.options].some((option) => option.value === text)) {
        const option = new Option(name === "max_age_months" ? `Last ${text} months` : name === "lifetime_basis" ? lifetimeLabel(text) : text, text);
        fromLink.add(option);
        element.add(option);
      }
    }
    element.value = text;
  }
}

function readForm(): void {
  const params = new URLSearchParams(serializeQuery(query));
  for (const name of FIELDS) params.delete(name);
  for (const name of FIELDS) {
    let value = control(name)?.value.trim() ?? "";
    // "200,000" and "200 000" are accepted in the two number fields.
    if (name.startsWith("min_")) value = value.replace(/[\s,_.](?=\d{3}\b)/g, "");
    if (value) params.set(name, value);
  }
  params.set("sort", query.sort);
  params.set("order", query.order);
  params.set("limit", String(query.limit));
  const parsed = parseQuery(params, false);
  for (const name of FIELDS) control(name)?.removeAttribute("aria-invalid");
  if (!parsed.ok) {
    for (const error of parsed.errors) {
      control(error.param)?.setAttribute("aria-invalid", "true");
      params.delete(error.param);
    }
    const retry = parseQuery(params, false);
    if (retry.ok) query = retry.query;
    return;
  }
  query = parsed.query;
}

async function render(): Promise<void> {
  active?.abort();
  const request = new AbortController();
  active = request;
  const search = serializeQuery(query);
  const address = siteSearch();
  history.replaceState(null, "", address ? `?${address}` : location.pathname);
  const api = `/api/v3/entries${search ? `?${search}` : ""}`;
  const endpoint = `${INTERNAL_CATALOG_ENTRIES}${search ? `?${search}` : ""}`;
  apiLink.href = api;
  apiLink.textContent = api;
  apiCopy.dataset.copy = api;
  showCacheManagement();
  head.innerHTML = tableHead({ cacheManagement: true, sortable: true, sort: query.sort, order: query.order });
  const sort = control("sort");
  const order = control("order");
  if (sort) sort.value = query.sort;
  if (order) order.value = query.order;
  table.setAttribute("aria-busy", "true");
  table.hidden = true;
  empty.hidden = true;
  failed.hidden = true;
  count.textContent = "Loading entries…";
  for (const link of [prev, next]) { link.removeAttribute("href"); link.setAttribute("aria-disabled", "true"); }
  try {
    const response = await fetch(endpoint, { cache: "no-cache", signal: request.signal });
    if (!response.ok) throw new Error(String(response.status));
    const result = await response.json() as Envelope<CatalogRow>;
    if (active !== request) return;
    // Reload the surrounding API-derived counts, filters and footer if publication changed.
    if (result.meta.dataset_version !== table.dataset.version || result.meta.generated_at !== table.dataset.publication) {
      location.reload();
      return;
    }
    rows.innerHTML = result.data.map((entry) => rowHtml(entry, { today, cacheManagement: true, providerNames })).join("");
    count.textContent = `${exact(result.total)} ${result.total === 1 ? "entry" : "entries"}`;
    page.textContent = `Page ${Math.floor(result.offset / result.limit) + 1} of ${exact(Math.max(1, Math.ceil(result.total / result.limit)))}`;
    const linkTo = (link: HTMLAnchorElement, offset: number | null): void => {
      if (offset === null) return;
      link.removeAttribute("aria-disabled");
      const target = serializeQuery({ ...query, offset });
      link.href = target ? `?${target}` : location.pathname;
    };
    linkTo(prev, result.offset > 0 ? Math.max(0, result.offset - result.limit) : null);
    linkTo(next, result.next_offset);
    empty.hidden = result.total > 0;
    table.hidden = result.total === 0;
  } catch {
    if (request.signal.aborted || active !== request) return;
    count.textContent = "Entries unavailable";
    failed.hidden = false;
  } finally {
    if (active === request) table.removeAttribute("aria-busy");
  }
}

/** Storage can be refused: the column then keeps to this page. */
function storedCacheManagement(): boolean {
  try {
    return localStorage.getItem(CACHE_MANAGEMENT_KEY) === "true";
  } catch {
    return false;
  }
}

let cacheManagementChosen = storedCacheManagement();
/** The column shows where the visitor asked for it, and in any view filtered by it. */
function showCacheManagement(): void {
  const filtered = query.cache_management !== undefined;
  cacheManagementToggle.disabled = filtered;
  cacheManagementToggle.checked = filtered || cacheManagementChosen;
  table.classList.toggle("show-cache-management", cacheManagementToggle.checked);
}
cacheManagementToggle.addEventListener("change", () => {
  cacheManagementChosen = cacheManagementToggle.checked;
  try {
    localStorage.setItem(CACHE_MANAGEMENT_KEY, String(cacheManagementChosen));
  } catch { /* the choice holds until the page is left */ }
  showCacheManagement();
});

function update(): void {
  readForm();
  query.offset = 0;
  void render();
}

let timer: number | undefined;
form.addEventListener("input", () => {
  clearTimeout(timer);
  timer = window.setTimeout(update, 120);
});
form.addEventListener("submit", (event) => {
  event.preventDefault();
  update();
});
form.addEventListener("reset", () => {
  window.setTimeout(() => {
    query = siteDefault();
    fillForm();
    void render();
  });
});
document.getElementById("empty-reset")?.addEventListener("click", () => form.reset());

head.addEventListener("click", (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-sort]");
  if (!button) return;
  const key = button.dataset.sort as SortKey;
  // Numbers and dates are most useful largest or newest first.
  const firstOrder = key === "input_window" || key === "context" || key === "max_output" || key === "verified" || key === "changed" || key === "release_date" || key === "cache_short" || key === "cache_long" ? "desc" : "asc"; // a price starts at the cheapest
  query.order = query.sort === key ? (query.order === "asc" ? "desc" : "asc") : firstOrder;
  query.sort = key;
  query.offset = 0;
  void render();
  head.querySelector<HTMLButtonElement>(`button[data-sort="${key}"]`)?.focus();
});

prev.addEventListener("click", (event) => {
  event.preventDefault();
  if (!prev.hasAttribute("href")) return;
  query.offset = Math.max(0, query.offset - query.limit);
  void render();
  table.scrollIntoView({ block: "start" });
});
next.addEventListener("click", (event) => {
  event.preventDefault();
  if (!next.hasAttribute("href")) return;
  query.offset += query.limit;
  void render();
  table.scrollIntoView({ block: "start" });
});

document.addEventListener("keydown", (event) => {
  const target = event.target as HTMLElement;
  if (event.key !== "/" || event.metaKey || event.ctrlKey || /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName)) return;
  event.preventDefault();
  control("q")?.focus();
});

document.getElementById("retry")?.addEventListener("click", () => { void render(); });
window.addEventListener("popstate", () => { query = readUrl(); fillForm(); void render(); });
fillForm();
showCacheManagement();
// The page is page one of the catalog in the site's order, whatever its address. An address that asks for another view
// (a shared link, a filter, a sort, a later page) is shown from the API, as a change of a filter is; the plain address
// needs no second fetch.
if (serializeQuery(query) !== serializeQuery(siteDefault())) void render();
