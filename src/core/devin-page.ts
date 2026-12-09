// The reader of Devin's own models page (docs.devin.ai/desktop/models), for the check of providers.dev's Devin prices
// against it (src/core/devin-check.ts, run by the build: scripts/devin-check.ts). The page is never a source: nothing
// read here is stored or published (the owner, 2026-11-30).
//
// The page draws its price table with a script from data in the page's own source: one row per model id and reasoning
// level (`model_uid`, `label`, the four rates), per plan (`tier`); the Self-serve and Enterprise (ACUs) tabs each show one
// tier. Dated changes are notes under the table, in words. Nothing of the page is run: the data is read as text, by a
// reader of JavaScript literals that accepts strings, numbers, booleans, null, arrays and objects and nothing else.
//
// Two steps, both pure:
// - `parseDevinPage(html)`: the page, read into `DevinPage`. It throws `DevinPageError` where the page is not as
//   expected (a field renamed, a price in an element the reader does not read): the check then says the page is
//   unreadable, and why.
// - `readDevinModels(page)`: what the Self-serve tab states of each model (its rows grouped by id without the level),
//   with each note that gives a price or a date read into its periods; a note it cannot read is a `problem`.
import { z } from "zod";

export const DEVIN_PAGE_URL = "https://docs.devin.ai/desktop/models";
export const DEVIN_PROVIDER = "devin";

export class DevinPageError extends Error {}

// ---- the reading

const Rate = z.number().nonnegative().nullable();
export const DevinRow = z.strictObject({
  /** `model_uid`: Devin's id of the model at one reasoning level (or the model itself where it has no levels). */
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/),
  label: z.string().min(1).max(160),
  /** `model_provider` without its MODEL_PROVIDER_ prefix. */
  provider: z.string().min(1).max(64),
  /** USD per 1M tokens, as the data gives them; 0 is shown as "—" (no price) unless the page shows it as Free. */
  input: Rate,
  cache_read: Rate,
  cache_write: Rate,
  output: Rate,
});
export type DevinRow = z.infer<typeof DevinRow>;

export const DevinTab = z.strictObject({
  id: z.string().min(1),
  title: z.string().min(1),
  /** The plan (`tier`) whose rows the tab's table shows. */
  tier: z.string().min(1),
  /** The rows the table shows: the page's own filter (`isUserFacing`) applied. */
  rows: z.array(DevinRow),
  /** The tab's notes and paragraphs, in their order, as plain text. */
  texts: z.array(z.strictObject({ kind: z.enum(["note", "paragraph"]), text: z.string().min(1) })),
  /** The lines the table prints under itself for this tier. */
  table_notes: z.array(z.string()),
});
export type DevinTab = z.infer<typeof DevinTab>;

export const LongContextRates = z.strictObject({
  threshold: z.string().min(1),
  input: z.string().min(1),
  cache_input: z.string().min(1),
  output: z.string().min(1),
  cache_write: z.string().min(1).nullable(),
});

export const DevinPage = z.strictObject({
  source: z.literal(DEVIN_PAGE_URL),
  /** "The tables show pricing for generally available models as of <date>." */
  as_of: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** Ids starting with one of these show a rate of 0 as "Free" (the page's `formatPrice`); any other 0 is shown as "—". */
  free_prefixes: z.array(z.string().min(1)),
  /** Exact ids per plan tier whose rate of 0 renders as "Free" (the page's `isFreeSweSelfServe`); any other 0 is shown as "—". */
  free_ids_by_tier: z.record(z.string().min(1), z.array(z.string().min(1))),
  long_context: z.strictObject({
    /** The line under the table that starts with "†". */
    footnote: z.string().min(1),
    families: z.record(z.string().min(1), LongContextRates),
    /** Row id -> long-context family. */
    models: z.record(z.string().min(1), z.string().min(1)),
  }),
  tabs: z.array(DevinTab).min(1),
  /** The paragraphs and notes between the tabs and the next heading, as plain text. */
  after_tabs: z.array(z.string()),
});
export type DevinPage = z.infer<typeof DevinPage>;

// ---- reading JavaScript as text

const fail = (message: string): never => {
  throw new DevinPageError(message);
};

/** The end of a JSON string that starts at `start` (its opening quote), and its value. */
function jsonStringAt(text: string, start: number): { value: string; end: number } {
  let i = start + 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\") i += 2;
    else if (ch === '"') return { value: JSON.parse(text.slice(start, i + 1)) as string, end: i + 1 };
    else i += 1;
  }
  return fail("a string of the page's data does not end");
}

/** The text of a template literal whose backtick is at `start`; one with `${` in it is not plain text. */
function templateAt(text: string, start: number): { value: string; end: number; plain: boolean } {
  let i = start + 1;
  let out = "";
  let plain = true;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === "\\") {
      const next = text[i + 1] ?? "";
      if (next === "n") out += "\n";
      else if (next === "t") out += "\t";
      else if (next === "u" && /^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6))) {
        out += String.fromCharCode(parseInt(text.slice(i + 2, i + 6), 16));
        i += 4;
      } else out += next;
      i += 2;
      continue;
    }
    if (ch === "`") return { value: out, end: i + 1, plain };
    if (ch === "$" && text[i + 1] === "{") {
      plain = false;
      // Skip the expression to its closing brace, minding nested braces and literals.
      i = skipCode(text, i + 2, "}");
      continue;
    }
    out += ch;
    i += 1;
  }
  return fail("a template literal of the page does not end");
}

/** The index just after the `close` character that ends code starting at `start`, minding nesting and literals. */
function skipCode(text: string, start: number, close: string): number {
  const stack: string[] = [close];
  let i = start;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === "`") {
      i = templateAt(text, i).end;
      continue;
    }
    if (ch === '"' || ch === "'") {
      i = quotedEnd(text, i);
      continue;
    }
    if (ch === "(") stack.push(")");
    else if (ch === "[") stack.push("]");
    else if (ch === "{") stack.push("}");
    else if (ch === ")" || ch === "]" || ch === "}") {
      if (stack.pop() !== ch) fail("the page's code is not balanced");
      if (stack.length === 0) return i + 1;
    }
    i += 1;
  }
  return fail("the page's code does not end");
}

function quotedEnd(text: string, start: number): number {
  const quote = text[start];
  let i = start + 1;
  while (i < text.length) {
    if (text[i] === "\\") i += 2;
    else if (text[i] === quote) return i + 1;
    else i += 1;
  }
  return fail("a string of the page's code does not end");
}

type Literal = string | number | boolean | null | Literal[] | { [key: string]: Literal };

/** A JavaScript literal at `start`: strings (any quote, no `${`), numbers, true, false, null, arrays and objects. */
export function literalAt(text: string, start: number): { value: Literal; end: number } {
  let i = start;
  const space = (): void => {
    while (i < text.length && /\s/.test(text[i]!)) i += 1;
  };
  const value = (): Literal => {
    space();
    const ch = text[i];
    if (ch === "[") {
      i += 1;
      const out: Literal[] = [];
      for (;;) {
        space();
        if (text[i] === "]") {
          i += 1;
          return out;
        }
        out.push(value());
        space();
        if (text[i] === ",") i += 1;
        else if (text[i] !== "]") fail(`unexpected ${JSON.stringify(text[i] ?? "end")} in an array of the page's data`);
      }
    }
    if (ch === "{") {
      i += 1;
      const out: { [key: string]: Literal } = {};
      for (;;) {
        space();
        if (text[i] === "}") {
          i += 1;
          return out;
        }
        let key: string;
        if (text[i] === '"') {
          const read = jsonStringAt(text, i);
          key = read.value;
          i = read.end;
        } else if (text[i] === "`") {
          const read = templateAt(text, i);
          if (!read.plain) fail("a key of the page's data is not plain text");
          key = read.value;
          i = read.end;
        } else {
          const match = /^[A-Za-z_$][\w$]*/.exec(text.slice(i, i + 200));
          if (!match) return fail(`unexpected ${JSON.stringify(text[i] ?? "end")} for a key in the page's data`);
          key = match[0];
          i += key.length;
        }
        space();
        if (text[i] !== ":") fail("a key of the page's data has no value");
        i += 1;
        if (key === "__proto__") fail("the page's data names __proto__");
        out[key] = value();
        space();
        if (text[i] === ",") i += 1;
        else if (text[i] !== "}") fail(`unexpected ${JSON.stringify(text[i] ?? "end")} in an object of the page's data`);
      }
    }
    if (ch === "`") {
      const read = templateAt(text, i);
      if (!read.plain) fail("a text of the page's data is not plain text");
      i = read.end;
      return read.value;
    }
    if (ch === '"') {
      const read = jsonStringAt(text, i);
      i = read.end;
      return read.value;
    }
    const number = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(text.slice(i, i + 40));
    if (number) {
      i += number[0].length;
      return Number(number[0]);
    }
    for (const [word, literal] of [["true", true], ["false", false], ["null", null]] as const) {
      if (text.startsWith(word, i) && !/[\w$]/.test(text[i + word.length] ?? "")) {
        i += word.length;
        return literal;
      }
    }
    return fail(`unexpected ${JSON.stringify(text.slice(i, i + 20))} in the page's data`);
  };
  const out = value();
  return { value: out, end: i };
}

/** The literal assigned by `const <name>=` in the page's code. */
function constant(code: string, name: string): Literal {
  const at = code.indexOf(`const ${name}=`);
  if (at < 0) fail(`the page's code has no ${name}`);
  return literalAt(code, at + `const ${name}=`.length).value;
}

// ---- the page

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MONTH = `(?:${MONTHS.join("|")})`;
/** A date in a sentence: "December 4", "December 4, 2026". */
const DATED = new RegExp(`\\b${MONTH} \\d{1,2}\\b`);
/**
 * An amount of money or a rate in any way of writing it: "$1", "USD 1", "1 cents", "€1", "per million", "/1M". Where
 * the reader finds one it does not read as a price in a known form and unit, the text is unreadable, never passed over.
 */
const MONEY = /\$\s?\d|\bUSD\b|US\$|€|£|¢|\bcents?\b|\bdollars?\b|\bper (?:thousand|million|billion|1[KMB])\b|\/\s?1[KkMB]\b/;
/** A text that gives a price, a date or a free period: a note the reading must read. */
const gives = (text: string): boolean => MONEY.test(text) || DATED.test(text) || /\b(?:is|are) free\b/.test(text);

/** "November 9, 2026" -> "2026-11-09". */
export function isoDay(text: string): string {
  const match = new RegExp(`^(${MONTH}) (\\d{1,2}), (\\d{4})$`).exec(text.trim());
  if (!match) return fail(`"${text}" is not a date the reading knows`);
  const month = MONTHS.indexOf(match[1]!) + 1;
  const day = Number(match[2]);
  const iso = `${match[3]}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  if (new Date(`${iso}T00:00:00Z`).toISOString().slice(0, 10) !== iso) fail(`"${text}" is not a day`);
  return iso;
}

/** The compiled page source (MDX) that holds the price table's data: a JSON string in the HTML. */
function compiledSource(html: string): string {
  const key = '"compiledSource":';
  for (let at = html.indexOf(key); at >= 0; at = html.indexOf(key, at + key.length)) {
    const start = at + key.length;
    if (html[start] !== '"') continue;
    const { value } = jsonStringAt(html, start);
    if (value.includes("const modelCostData=")) return value;
  }
  return fail("the page has no price table data (modelCostData)");
}

/** A call of a component in the compiled page: where its name starts, its name, and where the call ends. */
interface Call {
  at: number;
  name: string;
  open: number;
  end: number;
}

/** Every `_jsx(<name>,` and `_jsxs(<name>,` call in text[from, to), in order. */
function calls(code: string, from: number, to: number): Call[] {
  const out: Call[] = [];
  const pattern = /_jsxs?\(([A-Za-z_$][\w$.]*|`[^`]*`),/g;
  pattern.lastIndex = from;
  for (let match = pattern.exec(code); match && match.index < to; match = pattern.exec(code)) {
    const open = match.index + match[0].indexOf("(");
    out.push({ at: match.index, name: match[1]!, open, end: skipCode(code, open + 1, ")") });
  }
  return out;
}

const plainText = (text: string): string => text.replace(/\s+/g, " ").trim();

/**
 * The texts of the notes and paragraphs in code[from, to): each `Note`, `Tip` or paragraph (`_components.p`) is one
 * text, made of the template literals that are its children (a link's text included, its address not); a note inside
 * a paragraph is a text of its own. `stray`: every other text, with the element it is in (a `div`, a heading, the tab
 * itself), which the reader does not read as a note: one that gives a price refuses the reading.
 */
function textsIn(code: string, from: number, to: number): { texts: { kind: "note" | "paragraph"; text: string }[]; stray: { element: string; text: string }[] } {
  const all = calls(code, from, to);
  const containers = all.filter((call) => call.name === "Note" || call.name === "Tip" || call.name === "_components.p");
  const parts = new Map<Call, string[]>(containers.map((call) => [call, []]));
  const stray = new Map<Call | null, string[]>();
  let i = from;
  while (i < to) {
    const ch = code[i]!;
    if (ch === '"' || ch === "'") {
      i = quotedEnd(code, i);
      continue;
    }
    if (ch !== "`") {
      i += 1;
      continue;
    }
    const read = templateAt(code, i);
    // A child is a template literal after `children:` or inside an array; one after another key is a property.
    let back = i - 1;
    while (back >= 0 && /\s/.test(code[back]!)) back -= 1;
    const child = code[back] === ":" ? /(?:^|[^\w$])children$/.test(code.slice(Math.max(0, back - 12), back)) : code[back] === "[" || code[back] === ",";
    if (child && read.plain) {
      const owner = containers.filter((call) => call.open < i && i < call.end).sort((a, b) => b.open - a.open)[0];
      if (owner) parts.get(owner)!.push(read.value);
      else {
        const element = all.filter((call) => call.open < i && i < call.end).sort((a, b) => b.open - a.open)[0] ?? null;
        (stray.get(element) ?? stray.set(element, []).get(element)!).push(read.value);
      }
    }
    i = read.end;
  }
  return {
    texts: containers.map((call) => ({ kind: call.name === "_components.p" ? ("paragraph" as const) : ("note" as const), text: plainText(parts.get(call)!.join("")) })).filter((item) => item.text !== ""),
    stray: [...stray].map(([call, texts]) => ({ element: call ? call.name.replace(/`/g, "") : "the page", text: plainText(texts.join("")) })).filter((item) => item.text !== ""),
  };
}

/** The fields of a row of the price table's data: all of the first eight, and nothing but these ten. */
const ROW_FIELDS = ["tier", "model_uid", "label", "model_provider", "input_cost_per_million_usd", "output_cost_per_million_usd", "cache_write_cost_per_million_usd", "cache_read_cost_per_million_usd"] as const;
const ROW_FIELDS_MORE = ["credit_multiplier", "is_recommended"] as const;

const asNumber = (value: Literal | undefined, what: string): number | null => {
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return fail(`${what} is not a price`);
  return value;
};
const asText = (value: Literal | undefined, what: string): string => (typeof value === "string" && value.length > 0 ? value : fail(`${what} is not a text`));

/** The headings of the price table, in their order: the wording and the unit the reader knows. */
export const TABLE_HEADINGS = ["Model", "Input (per 1M tokens)", "Cache read (per 1M tokens)", "Cache write (per 1M tokens)", "Output (per 1M tokens)"] as const;
/** The cells of a row, in the order of the headings: the label, then the four rates. */
const TABLE_CELLS = ["input_cost_per_million_usd", "cache_read_cost_per_million_usd", "cache_write_cost_per_million_usd", "output_cost_per_million_usd"] as const;
/** How the table picks its rows from the data: by tier, by its filter, then by tab. Any other way is not read. */
const TABLE_PIPELINE = [
  "const tierFiltered=tier?data.filter(m=>m.tier===tier):data;",
  "const visibleModels=tierFiltered.filter(isUserFacing);",
  "const filteredModels=activeTab===`recommended`?visibleModels.filter(m=>m.is_recommended):visibleModels.filter(m=>(activeTabProviders||[]).includes(m.model_provider));",
  "const activeTabProviders=providerTabs.find(t=>t.id===activeTab)?.providers;",
  "children:filteredModels.map((model,index)=>",
  // The one exception of the price format: Adaptive on the Enterprise plans.
  "const isAdaptiveEnterprise=model=>model.model_uid===`adaptive`&&[`TEAMS_TIER_DEVIN_ENTERPRISE`,`TEAMS_TIER_ENTERPRISE_SAAS`].includes(tier);",
] as const;
/** The compiled helper `formatPrice` may call to render 0 as "Free" on the Self-serve tab, pinned verbatim to fail closed on any change. */
const FREE_SWE_SELF_SERVE =
  "const isFreeSweSelfServe=model=>tier===`TEAMS_TIER_PRO`&&/^swe-2(-flash)?-(medium|high|max)$|^swe-2-1(-(low|medium|high|xhigh|max))?$/.test(model.model_uid);";
const FREE_SWE_SELF_SERVE_CALL = "if(usdPerMillion===0&&isFreeSweSelfServe(model))return`Free`;";
const FREE_SWE_SELF_SERVE_TIER = "TEAMS_TIER_PRO";
/** The exact finite set of `model_uid` values matched by `FREE_SWE_SELF_SERVE`. */
const FREE_SWE_SELF_SERVE_IDS = [
  "swe-2-medium",
  "swe-2-high",
  "swe-2-max",
  "swe-2-flash-medium",
  "swe-2-flash-high",
  "swe-2-flash-max",
  "swe-2-1",
  "swe-2-1-low",
  "swe-2-1-medium",
  "swe-2-1-high",
  "swe-2-1-xhigh",
  "swe-2-1-max",
] as const;
/** The rules the filter (isUserFacing) may hold, each `if(<test>)return false;`: what of a row they test, and how. */
const HIDE_RULES: [RegExp, (value: string) => (provider: string, id: string, label: string) => boolean][] = [
  [/^model\.model_provider===`([^`]*)`$/, (value) => (provider) => provider === value],
  [/^model\.model_uid===`([^`]*)`$/, (value) => (_provider, id) => id === value],
  [/^model\.model_uid\.startsWith\(`([^`]*)`\)$/, (value) => (_provider, id) => id.startsWith(value)],
  [/^model\.model_uid\.includes\(`([^`]*)`\)$/, (value) => (_provider, id) => id.includes(value)],
  [/^model\.label===`([^`]*)`$/, (value) => (_provider, _id, label) => label === value],
  [/^model\.label\.includes\(`([^`]*)`\)$/, (value) => (_provider, _id, label) => label.includes(value)],
  [/^model\.label\.toLowerCase\(\)\.includes\(`([^`]*)`\)$/, (value) => (_provider, _id, label) => label.toLowerCase().includes(value)],
];

/**
 * The price table's component (ModelCosts), read and never run: its headings, its cells, the way it picks its rows (the
 * filter isUserFacing, as rules; the provider tabs, as data) and the way it shows a rate. Anything else there is not
 * read, and the page is unreadable.
 */
function readTable(code: string): { hidden: ((provider: string, id: string, label: string) => boolean)[]; tabProviders: Set<string>; freePrefixes: string[]; freeIdsByTier: Record<string, string[]> } {
  const start = code.indexOf("const ModelCosts=");
  if (start < 0) fail("the price table (ModelCosts) is not where it was");
  const open = code.indexOf("=>{", start);
  const component = code.slice(start, skipCode(code, open + 3, "}"));

  // Headings and cells.
  const thead = /_jsx\(`thead`,\{.*?children:_jsxs\(`tr`,\{.*?children:\[(.*?)\]\}\)\}\)/s.exec(component);
  const headings = thead ? [...thead[1]!.matchAll(/_jsx\(`th`,\{(?:[^{}]|\{[^{}]*\})*?children:`([^`]*)`\}\)/g)].map((match) => plainText(match[1]!)) : [];
  if (JSON.stringify(headings) !== JSON.stringify(TABLE_HEADINGS)) fail(`the price table's headings are not the ones the reader knows: ${headings.length > 0 ? headings.map((item) => `"${item}"`).join(", ") : "none found"}`);
  const cells = [...component.matchAll(/formatPrice\(model\.([a-z_]+),model\)/g)].map((match) => match[1]);
  if (JSON.stringify(cells) !== JSON.stringify(TABLE_CELLS)) fail(`the price table's cells are not the ones the reader knows: ${cells.join(", ") || "none found"}`);

  // The rows it shows.
  for (const piece of TABLE_PIPELINE) if (!component.includes(piece)) fail(`the price table no longer picks its rows as the reader knows (${piece.slice(0, 60)})`);
  const filterAt = component.indexOf("const isUserFacing=model=>{");
  if (filterAt < 0) fail("the table's filter (isUserFacing) is not where it was");
  const bodyStart = filterAt + "const isUserFacing=model=>{".length;
  const body = component.slice(bodyStart, skipCode(component, bodyStart, "}") - 1);
  const hidden: ((provider: string, id: string, label: string) => boolean)[] = [];
  const statement = /if\((.*?)\)return false;/y;
  let at = 0;
  for (;;) {
    statement.lastIndex = at;
    const match = statement.exec(body);
    if (!match) break;
    const known = HIDE_RULES.find(([pattern]) => pattern.test(match[1]!));
    if (!known) fail(`the table's filter (isUserFacing) holds a rule the reader does not know: "${match[0]}"`);
    hidden.push(known![1](known![0].exec(match[1]!)![1]!));
    at = statement.lastIndex;
  }
  if (body.slice(at) !== "return true") fail(`the table's filter (isUserFacing) holds what the reader does not know: "${body.slice(at, at + 80)}"`);
  const tabs = constant(component, "providerTabs");
  if (!Array.isArray(tabs) || tabs.length === 0) fail("the table's provider tabs are not where they were");
  const tabProviders = new Set<string>();
  for (const tab of tabs as Literal[]) {
    if (typeof tab !== "object" || tab === null || Array.isArray(tab) || typeof tab.id !== "string") return fail("a provider tab of the table is not as the reader knows");
    if (tab.id === "recommended") continue;
    if (!Array.isArray(tab.providers) || tab.providers.some((item) => typeof item !== "string")) fail(`the provider tab ${tab.id} has no list of providers`);
    for (const provider of tab.providers as string[]) tabProviders.add(provider);
  }

  // How it shows a rate: every statement of formatPrice is one the reader knows.
  const format = /const formatPrice=\(usdPerMillion,model\)=>\{(.*?)\};/s.exec(component);
  if (!format) return fail("the table's price format (formatPrice) is not where it was");
  const freePrefixes: string[] = [];
  const freeIdsByTier: Record<string, string[]> = {};
  let rest = format[1]!;
  rest = rest.replace(/^if\(isAdaptiveEnterprise\(model\)\)return`\*`;/, "");
  if (rest.startsWith(FREE_SWE_SELF_SERVE_CALL)) {
    const definitions = [...component.matchAll(/(?<![\w$])const isFreeSweSelfServe=[^;]*;/g)];
    if (definitions.length !== 1 || definitions[0]![0] !== FREE_SWE_SELF_SERVE) {
      fail(`the table's free-model helper (isFreeSweSelfServe) is not what the reader knows${definitions[0] ? `: "${definitions[0][0].slice(0, 140)}"` : ""}`);
    }
    freeIdsByTier[FREE_SWE_SELF_SERVE_TIER] = [...FREE_SWE_SELF_SERVE_IDS];
    rest = rest.slice(FREE_SWE_SELF_SERVE_CALL.length);
  }
  rest = rest.replace(/if\(usdPerMillion===0&&model\.model_uid\.startsWith\(`([^`]+)`\)\)return`Free`;/g, (_found, prefix: string) => {
    freePrefixes.push(prefix);
    return "";
  });
  if (rest !== "if(usdPerMillion==null||usdPerMillion===0)return`—`;return`$${usdPerMillion.toLocaleString(`en-US`,{minimumFractionDigits:2,maximumFractionDigits:6})}`") fail(`the table's price format (formatPrice) holds what the reader does not know: "${rest.slice(0, 120)}"`);
  return { hidden, tabProviders, freePrefixes, freeIdsByTier };
}

/** The page, read. Throws DevinPageError where the page is not as expected. */
export function parseDevinPage(html: string): DevinPage {
  const code = compiledSource(html);

  const asOf = new RegExp(`pricing for generally available models as of (${MONTH} \\d{1,2}, \\d{4})`).exec(code);
  if (!asOf) fail('the page no longer says "pricing ... as of <date>"');

  // The table itself (its component, ModelCosts): its headings and cells, which rows it shows, how it shows a rate.
  const table = readTable(code);
  const freePrefixes = table.freePrefixes;
  const freeIdsByTier = table.freeIdsByTier;

  const data = constant(code, "modelCostData");
  if (!Array.isArray(data) || data.length === 0) fail("the price table's data is empty");
  const rows = (data as Literal[]).map((item, index) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return fail(`row ${index} of the price table's data is not an object`);
    const what = `row ${index} of the price table's data`;
    // Every field the reader reads is there (a renamed or missing rate is not a rate of 0), and no field it does not know.
    for (const key of ROW_FIELDS) if (!Object.hasOwn(item, key)) fail(`${what} (${String(item.model_uid ?? "no id")}) has no ${key}`);
    for (const key of Object.keys(item)) if (!(ROW_FIELDS as readonly string[]).includes(key) && !(ROW_FIELDS_MORE as readonly string[]).includes(key)) fail(`${what} (${String(item.model_uid ?? "no id")}) has a field the reader does not know: ${key}`);
    if (item.is_recommended !== undefined && typeof item.is_recommended !== "boolean") fail(`${what}: is_recommended is not true or false`);
    return {
      tier: asText(item.tier, `${what}: tier`),
      provider: asText(item.model_provider, `${what}: model_provider`),
      recommended: item.is_recommended === true,
      row: {
        id: asText(item.model_uid, `${what}: model_uid`),
        label: asText(item.label, `${what}: label`),
        provider: asText(item.model_provider, `${what}: model_provider`).replace(/^MODEL_PROVIDER_/, ""),
        input: asNumber(item.input_cost_per_million_usd, `${what}: input`),
        cache_read: asNumber(item.cache_read_cost_per_million_usd, `${what}: cache read`),
        cache_write: asNumber(item.cache_write_cost_per_million_usd, `${what}: cache write`),
        output: asNumber(item.output_cost_per_million_usd, `${what}: output`),
      },
    };
  });
  // The rows the table shows: the page's own filter (isUserFacing), read as data, then the tabs above the table: a row is
  // shown under "Recommended" where it is recommended, else under the tab of its provider; a provider no tab names is
  // never shown.
  const userFacing = (item: (typeof rows)[number]): boolean => table.hidden.every((rule) => !rule(item.provider, item.row.id, item.row.label)) && (item.recommended || table.tabProviders.has(item.provider));

  const families = constant(code, "longContextFamilies");
  const familyOf = constant(code, "longContextModelFamilies");
  if (typeof families !== "object" || families === null || Array.isArray(families)) fail("the long-context rates are not where they were");
  if (typeof familyOf !== "object" || familyOf === null || Array.isArray(familyOf)) fail("the long-context models are not where they were");
  const longFamilies = Object.fromEntries(
    Object.entries(families as Record<string, Literal>).map(([name, rates]) => {
      const item = rates as Record<string, Literal>;
      return [name, { threshold: asText(item.threshold, `${name}: threshold`), input: asText(item.input, `${name}: input`), cache_input: asText(item.cacheInput, `${name}: cache input`), output: asText(item.output, `${name}: output`), cache_write: item.cacheWrite === undefined ? null : asText(item.cacheWrite, `${name}: cache write`) }];
    }),
  );
  const longModels = Object.fromEntries(Object.entries(familyOf as Record<string, Literal>).map(([id, name]) => [id, asText(name, `the long-context family of ${id}`)]));
  const footnote = /`(† [^`]+)`/.exec(code)?.[1];
  // Its wording is compared with the one providers.dev quotes (src/core/devin-check.ts), not judged here.
  if (!footnote) fail("the long-context footnote (†) is not where it was");

  // The lines the table prints under itself for one tier: `tier===`X`&&_jsx(`div`,{...,children:`...`})`.
  const tableNotes = new Map<string, string[]>();
  for (const match of code.matchAll(/tier===`([A-Z_]+)`&&_jsx\(`div`,\{style:\{[^}]*\},className:`[^`]*`,children:`([^`]*)`\}\)/g)) {
    (tableNotes.get(match[1]!) ?? tableNotes.set(match[1]!, []).get(match[1]!)!).push(plainText(match[2]!));
  }

  // The tabs: each `Tab` call inside `Tabs`, with the tier its table shows and its notes and paragraphs.
  const mdx = code.indexOf("function _createMdxContent");
  if (mdx < 0) fail("the page's content is not where it was");
  const tabsCall = calls(code, mdx, code.length).find((call) => call.name === "Tabs");
  if (!tabsCall) return fail("the page has no tabs");
  const tabs: DevinTab[] = [];
  for (const call of calls(code, tabsCall.open, tabsCall.end).filter((item) => item.name === "Tab")) {
    const head = code.slice(call.open, call.open + 300);
    const title = /^\(Tab,\{title:`([^`]+)`/.exec(head)?.[1];
    const id = /,id:`([^`]+)`/.exec(head)?.[1];
    if (!title || !id) fail("a tab has no title or id");
    const tier = /ModelCosts,\{data:modelCostData,tier:`([A-Z_]+)`\}/.exec(code.slice(call.open, call.end))?.[1];
    if (!tier) continue; // a tab without the price table (the legacy credits tab)
    tabs.push({
      id: id!,
      title: title!,
      tier,
      rows: rows.filter((item) => item.tier === tier && userFacing(item)).map((item) => item.row),
      ...(() => {
        const read = textsIn(code, call.open, call.end);
        // Everything of the Self-serve tab that gives a price is read: a price in an element the reader does not read as
        // a note (a div, a heading) refuses the reading.
        if (id === "self-serve") for (const item of read.stray) if (gives(item.text)) fail(`the Self-serve tab gives a price in a ${item.element} element, which the reader does not read: "${item.text}"`);
        return { texts: read.texts };
      })(),
      table_notes: tableNotes.get(tier) ?? [],
    });
  }
  const selfServe = tabs.find((tab) => tab.id === "self-serve");
  if (!selfServe) fail("the page has no Self-serve tab with a price table");
  if (selfServe!.rows.length < 10) fail(`the Self-serve table shows ${selfServe!.rows.length} rows`);
  for (const line of selfServe!.table_notes) if (gives(line)) fail(`a line under the Self-serve table gives a price, which the reader does not read: "${line}"`);
  const ids = new Set<string>();
  for (const tab of tabs) {
    ids.clear();
    for (const row of tab.rows) {
      if (ids.has(row.id)) fail(`the ${tab.title} table lists ${row.id} twice`);
      ids.add(row.id);
    }
  }

  // What follows the tabs, up to the next heading.
  const next = calls(code, tabsCall.end, code.length).find((call) => call.name === "Heading");
  const afterTabs = textsIn(code, tabsCall.end, next ? next.at : code.length).texts.map((item) => item.text);

  const page: DevinPage = {
    source: DEVIN_PAGE_URL,
    as_of: isoDay(asOf![1]!),
    free_prefixes: freePrefixes,
    free_ids_by_tier: freeIdsByTier,
    long_context: { footnote: plainText(footnote!), families: longFamilies, models: longModels },
    tabs,
    after_tabs: afterTabs,
  };
  const checked = DevinPage.safeParse(page);
  if (!checked.success) fail(`the reading does not fit its structure (${checked.error.issues[0]?.path.join(".")}: ${checked.error.issues[0]?.message})`);
  return checked.data!;
}

// ---- what the reading states of each model

/** The reasoning levels a row id can carry, in their order of effort. */
export const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

/** The model a row is a level of: its id without the level (claude-opus-5-5-high, glm-5-2-max-1m, swe-2-1-low-lightning). */
export function modelOfRow(id: string): { model: string; effort: string | null } {
  const tokens = id.split("-");
  for (let index = 1; index < tokens.length; index += 1) {
    if ((EFFORTS as readonly string[]).includes(tokens[index]!)) return { model: [...tokens.slice(0, index), ...tokens.slice(index + 1)].join("-"), effort: tokens[index]! };
  }
  return { model: id, effort: null };
}

/** A label without its reasoning level: "GPT-6 Sol High Thinking" -> "GPT-6 Sol", "GLM-5.2 Max 1M" -> "GLM-5.2 1M". */
export function nameOfLabel(label: string): string {
  return label.replace(/ (?:No Thinking|None|Minimal|Low|Medium|High|XHigh|Max)(?: Thinking)?(?= |$)/, "").trim();
}

export type Meter = "input" | "cache_read" | "cache_write" | "output";
export const METERS: readonly Meter[] = ["input", "cache_read", "cache_write", "output"];
/** The column of the page's table a meter is, in words. */
export const COLUMN: Record<Meter, string> = { input: "input", cache_read: "cache read", cache_write: "cache write", output: "output" };

/** "$0.95", "$0.007", "$12.50". */
export const money = (amount: number): string => `$${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`;
/** The rate a row states for a meter: a number above 0, or 0 where the page shows it as Free. Null = no price ("—"). */
export const stated = (row: DevinRow, meter: Meter, free: readonly string[], freeIds: readonly string[] = []): number | null => {
  const amount = row[meter];
  if (amount === null) return null;
  if (amount === 0) return free.some((prefix) => row.id.startsWith(prefix)) || freeIds.includes(row.id) ? 0 : null;
  return amount;
};

/** One period of a dated note: its prices (or free), from when, until when. */
export interface Period {
  free: boolean;
  prices: [Meter, number][];
  from: string | null;
  until: string | null;
  /**
   * What the note calls the period's price: "list" ("List pricing ..."), "regular" ("Regular pricing ..."), "afterward"
   * ("Afterward, ... cost ..."), else the words before "pricing" ("promotional"), else null.
   */
  label: string | null;
  /** The sentence the period is read from. */
  sentence: string;
  /** The sentence with each list of its amounts as one "§" ("List pricing (§) applies afterward."). */
  skeleton: string;
}

/**
 * The only sentences a list price is read from: a plain list, regular or afterward price, with no qualifier (no
 * promotion, plan, trial, length or other limit the reader does not know).
 */
export const LIST_PRICE_SENTENCES: readonly RegExp[] = [/^(?:List|Regular) pricing \(§\) applies afterward\.$/, /^Afterward, (?:all (?:two|three|four|five|six|seven) variants |it |they )?costs? §\.$/];

const PERMANENT_FREE_UNAVAILABLE_SUFFIX =
  " is free with no end date in Devin Desktop and Devin CLI on Pro, Max, and Teams plans (it is not available in Devin cloud).";
const PERMANENT_FREE_NO_CLOUD_SUFFIX =
  " is free with no end date in Devin Desktop and Devin CLI on Pro, Max, and Teams plans; this does not apply to Devin cloud sessions.";
const DIRECT_FREE_TRIAL_LIST_SKELETON = "On Free (Medium only) and trial plans, it costs §.";
const TEAMS_CLOUD_FREE_MODE_SENTENCE = "Separately, Teams members can run up to 2 Devin cloud sessions at a time in Free mode at no cost.";
const SWE_2_1_ULTRAFAST_EXCLUDED_SENTENCE = "SWE-2.1 Ultrafast is not part of the offer.";

/** True only for the direct Free/trial list-price sentence paired with the permanent-free Desktop/CLI (no cloud) lead. */
export const isPermanentFreeDirectList = (first: Period | undefined, last: Period | undefined): boolean =>
  first !== undefined &&
  last !== undefined &&
  first.free &&
  first.skeleton.endsWith(PERMANENT_FREE_UNAVAILABLE_SUFFIX) &&
  last.label === "list" &&
  last.skeleton === DIRECT_FREE_TRIAL_LIST_SKELETON;

function permanentFreeSubject(sentence: string, suffix: string): string | null {
  if (!sentence.endsWith(suffix)) return null;
  const subject = sentence.slice(0, -suffix.length);
  if (!/^[A-Za-z0-9][A-Za-z0-9. -]*$/.test(subject) || /\band\b/i.test(subject) || MONEY.test(subject) || DATED.test(subject)) {
    throw new DevinPageError(`a note does not name a single model cleanly: "${sentence}"`);
  }
  return subject;
}

/**
 * Strictly fail-closed reader for Self-serve notes stating a model is free with no end date in Devin Desktop and Devin
 * CLI on Pro, Max, and Teams plans (excluding Devin cloud) while giving Free/trial and list rates in the next sentence.
 * Returns null only when sentence 0 contains no "no end date" wording; any deviation throws DevinPageError.
 */
function readPermanentFreePaidPlansNote(text: string, sentences: readonly string[], date: string): { subjects: string[]; periods: Period[] } | null {
  const lead = sentences[0] ?? "";
  const unavailableSubject = permanentFreeSubject(lead, PERMANENT_FREE_UNAVAILABLE_SUFFIX);
  const noCloudSubject = unavailableSubject === null ? permanentFreeSubject(lead, PERMANENT_FREE_NO_CLOUD_SUFFIX) : null;
  if (unavailableSubject === null && noCloudSubject === null) {
    if (/\bno end date\b/i.test(lead)) {
      throw new DevinPageError(`a sentence of a note gives a price or a date in a form the reading does not know: "${lead}"`);
    }
    return null;
  }
  const subject = (unavailableSubject ?? noCloudSubject)!;
  const schedule = sentences[1];
  if (!schedule) throw new DevinPageError(`a note says no price for non-eligible plans: "${text}"`);
  const freePeriod: Period = { free: true, prices: [], from: null, until: null, label: null, sentence: lead, skeleton: lead };

  if (unavailableSubject !== null) {
    if (sentences.length !== 2) throw new DevinPageError(`a note gives extra terms the reader does not know: "${sentences[2]}"`);
    const direct = /^On Free \(Medium only\) and trial plans, it costs (.+)\.$/.exec(schedule);
    if (!direct || /\b(?:is|are) free\b/.test(schedule) || DATED.test(schedule)) {
      throw new DevinPageError(`a sentence of a note gives a price or a date in a form the reading does not know: "${schedule}"`);
    }
    const list = pricesOf(`it costs ${direct[1]!}.`);
    if (list.prices.length === 0 || list.skeleton !== "it costs §.") {
      throw new DevinPageError(`a sentence of a note gives a price or a date in a form the reading does not know: "${schedule}"`);
    }
    return {
      subjects: [subject],
      periods: [
        freePeriod,
        { free: false, prices: list.prices, from: null, until: null, label: "list", sentence: schedule, skeleton: DIRECT_FREE_TRIAL_LIST_SKELETON },
      ],
    };
  }

  if (sentences.length > 3) throw new DevinPageError(`a note gives extra terms the reader does not know: "${sentences[3]}"`);
  const extra = sentences[2];

  const trialIntroThenList = new RegExp(`^On trial plans, it costs (.+?) through ${date} \\(Pacific time\\), and list pricing \\((.+?)\\) applies afterward\\.$`).exec(schedule);
  if (trialIntroThenList) {
    const expectedExtra = subject === "SWE-2" ? TEAMS_CLOUD_FREE_MODE_SENTENCE : undefined;
    if (extra !== expectedExtra) {
      throw new DevinPageError(`a note gives extra terms the reader does not know: "${extra ?? "missing expected clause"}"`);
    }
    if (/\b(?:is|are) free\b/.test(schedule)) {
      throw new DevinPageError(`a sentence of a note gives a price or a date in a form the reading does not know: "${schedule}"`);
    }
    const intro = pricesOf(`it costs ${trialIntroThenList[1]!}.`);
    const listSentence = `List pricing (${trialIntroThenList[3]!}) applies afterward.`;
    const list = pricesOf(listSentence);
    if (intro.prices.length === 0 || intro.skeleton !== "it costs §." || list.prices.length === 0 || list.skeleton !== "List pricing (§) applies afterward.") {
      throw new DevinPageError(`a sentence of a note gives a price or a date in a form the reading does not know: "${schedule}"`);
    }
    const introUntil = pacificMidnight(nextDay(isoDay(trialIntroThenList[2]!)));
    return {
      subjects: [subject],
      periods: [
        freePeriod,
        { free: false, prices: intro.prices, from: null, until: introUntil, label: null, sentence: `On trial plans, it costs ${trialIntroThenList[1]!} through ${trialIntroThenList[2]!} (Pacific time).`, skeleton: `On trial plans, it costs § through ${trialIntroThenList[2]!} (Pacific time).` },
        { free: false, prices: list.prices, from: introUntil, until: null, label: "list", sentence: listSentence, skeleton: list.skeleton },
      ],
    };
  }

  const trialFreeIntroThenList = new RegExp(`^On trial plans, it is free through ${date} \\(Pacific time\\), costs (.+?) from (${MONTH} \\d{1,2})(?:, (\\d{4}))? through ${date} \\(Pacific time\\), and uses list pricing \\((.+?)\\) afterward\\.$`).exec(schedule);
  if (trialFreeIntroThenList) {
    const expectedExtra = subject === "SWE-2.1" ? SWE_2_1_ULTRAFAST_EXCLUDED_SENTENCE : undefined;
    if (extra !== expectedExtra) {
      throw new DevinPageError(`a note gives extra terms the reader does not know: "${extra ?? "missing expected clause"}"`);
    }
    const freeUntil = pacificMidnight(nextDay(isoDay(trialFreeIntroThenList[1]!)));
    const intro = pricesOf(`it costs ${trialFreeIntroThenList[2]!}.`);
    const introEnd = isoDay(trialFreeIntroThenList[5]!);
    const introFrom = pacificMidnight(isoDay(`${trialFreeIntroThenList[3]!}, ${trialFreeIntroThenList[4] ?? introEnd.slice(0, 4)}`));
    const introUntil = pacificMidnight(nextDay(introEnd));
    if (introFrom !== freeUntil || introUntil <= introFrom) {
      throw new DevinPageError(`the periods of a note do not follow each other: "${text}"`);
    }
    const listSentence = `List pricing (${trialFreeIntroThenList[6]!}) applies afterward.`;
    const list = pricesOf(listSentence);
    if (intro.prices.length === 0 || intro.skeleton !== "it costs §." || list.prices.length === 0 || list.skeleton !== "List pricing (§) applies afterward.") {
      throw new DevinPageError(`a sentence of a note gives a price or a date in a form the reading does not know: "${schedule}"`);
    }
    const rangeLabel = `${trialFreeIntroThenList[3]!}${trialFreeIntroThenList[4] ? `, ${trialFreeIntroThenList[4]}` : ""}`;
    return {
      subjects: [subject],
      periods: [
        freePeriod,
        { free: true, prices: [], from: null, until: freeUntil, label: null, sentence: `On trial plans, it is free through ${trialFreeIntroThenList[1]!} (Pacific time).`, skeleton: `On trial plans, it is free through ${trialFreeIntroThenList[1]!} (Pacific time).` },
        { free: false, prices: intro.prices, from: introFrom, until: introUntil, label: null, sentence: `From ${rangeLabel} through ${trialFreeIntroThenList[5]!} (Pacific time), it costs ${trialFreeIntroThenList[2]!}.`, skeleton: `From ${rangeLabel} through ${trialFreeIntroThenList[5]!} (Pacific time), it costs §.` },
        { free: false, prices: list.prices, from: introUntil, until: null, label: "list", sentence: listSentence, skeleton: list.skeleton },
      ],
    };
  }

  throw new DevinPageError(`a sentence of a note gives a price or a date in a form the reading does not know: "${schedule}"`);
}

/** Midnight of a day in Pacific time, as an instant in UTC: 08:00Z in winter (PST), 07:00Z in summer (PDT). */
export function pacificMidnight(day: string): string {
  const [year, month, date] = day.split("-").map(Number) as [number, number, number];
  // DST runs from the second Sunday of March to the first Sunday of November (2:00 local): a midnight after the first
  // and up to the second is daylight time.
  const sunday = (m: number, nth: number): number => {
    const first = new Date(Date.UTC(year, m - 1, 1)).getUTCDay();
    return 1 + ((7 - first) % 7) + 7 * (nth - 1);
  };
  const ordinal = month * 100 + date;
  const summer = ordinal > 300 + sunday(3, 2) && ordinal <= 1100 + sunday(11, 1);
  return `${day}T${summer ? "07" : "08"}:00:00Z`;
}
const nextDay = (day: string): string => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** The prices a sentence gives: "$0.50/1M input", "$0.10 per million input tokens", "($4.00 input, ... per million tokens)". */
function pricesOf(sentence: string): { prices: [Meter, number][]; skeleton: string } {
  // Every amount of the sentence is read, or the sentence is refused: an amount is "$N", then its unit or none ("/1M",
  // " per million"), then the charge, then " tokens" or nothing. Amounts written one after another (", ", ", and ",
  // " and ") are a list; an amount with no unit of its own takes the list's, which must be " per million tokens" right
  // after it. Any other way of writing an amount or its unit is not read.
  const item = /\$(\d+(?:\.\d+)?)(\/1M| per million)? (input|output|cache reads?|cache writes?|cache input)( tokens)?/y;
  const found: { at: number; end: number; amount: number; unit: boolean; meter: Meter }[] = [];
  for (let at = sentence.indexOf("$"); at >= 0; at = sentence.indexOf("$", at + 1)) {
    item.lastIndex = at;
    const match = item.exec(sentence);
    if (!match) throw new DevinPageError(`an amount of a note is written in a way the reader does not know ("${sentence.slice(at, at + 40)}"): "${sentence}"`);
    const word = match[3]!;
    const meter: Meter = word === "input" ? "input" : word === "output" ? "output" : word.startsWith("cache write") ? "cache_write" : "cache_read";
    if (found.some((known) => known.meter === meter)) throw new DevinPageError(`a note gives two ${COLUMN[meter].toLowerCase()} prices in one sentence: "${sentence}"`);
    found.push({ at, end: at + match[0].length, amount: Number(match[1]), unit: match[2] !== undefined, meter });
  }
  // The lists, and the unit of each amount that has none of its own.
  const read: [number, number][] = found.map((known) => [known.at, known.end]);
  let first = 0;
  for (let index = 0; index < found.length; index += 1) {
    const next = found[index + 1];
    if (next && [", ", ", and ", " and "].includes(sentence.slice(found[index]!.end, next.at))) continue;
    const list = found.slice(first, index + 1);
    if (list.some((known) => !known.unit)) {
      if (!/^ per million tokens\b/.test(sentence.slice(found[index]!.end))) throw new DevinPageError(`a note gives an amount without its unit per million tokens: "${sentence}"`);
      read.push([found[index]!.end, found[index]!.end + " per million tokens".length]);
    }
    first = index + 1;
  }
  // Nothing else of the sentence is money: an amount in another unit or currency ("USD 0.30 per million cache reads") is
  // not passed over.
  let rest = sentence;
  for (const [at, end] of read.sort((a, b) => b[0] - a[0])) rest = `${rest.slice(0, at)}§${rest.slice(end)}`;
  if (MONEY.test(rest)) throw new DevinPageError(`a note gives an amount in a form or unit the reader does not know: "${sentence}"`);
  // The sentence with each list of amounts as one "§": what it says around its prices.
  let skeleton = rest.replace(/§+/g, "§");
  for (let before = ""; before !== skeleton; ) {
    before = skeleton;
    skeleton = skeleton.replace(/§(?:, and |, | and )§/g, "§");
  }
  return { prices: found.map((known) => [known.meter, known.amount]), skeleton };
}

/**
 * A note of the Self-serve tab that gives a price or a date, read into the models it names and its periods. Throws
 * DevinPageError where a sentence that gives a price or a date is not one of the forms the reading knows.
 */
export function readNote(text: string): { subjects: string[]; periods: Period[] } {
  const sentences = text.split(/(?<=[.;])\s+(?=[A-Z(])/);
  const first = /^(.+?) (?:is|are|costs) /.exec(sentences[0] ?? "");
  if (!first) throw new DevinPageError(`a note does not say which model it is about: "${text}"`);
  const subjects = first[1]!.split(/, | and /).map((item) => item.trim()).filter(Boolean);
  const periods: Period[] = [];
  const date = `(${MONTH} \\d{1,2}, \\d{4})`;
  const permanentFree = readPermanentFreePaidPlansNote(text, sentences, date);
  if (permanentFree) return permanentFree;
  for (const sentence of sentences) {
    const free = /\b(?:is|are) free\b/.test(sentence);
    const { prices, skeleton } = pricesOf(sentence);
    const dated = DATED.test(sentence);
    if (!free && prices.length === 0 && !dated) continue;
    if (free && prices.length > 0) throw new DevinPageError(`a note says free and gives a price in one sentence: "${sentence}"`);
    let from: string | null = null;
    let until: string | null = null;
    let open = false;
    const at = new RegExp(`until ${date} at (\\d{2}):(\\d{2}) UTC`).exec(sentence);
    const range = new RegExp(`^From (${MONTH} \\d{1,2})(?:, (\\d{4}))? through ${date} \\(Pacific time\\)`).exec(sentence);
    const pacific = new RegExp(`through ${date} \\(Pacific time\\)`).exec(sentence);
    const plain = new RegExp(`through ${date}(?! \\()`).exec(sentence);
    if (at) until = `${isoDay(at[1]!)}T${at[2]}:${at[3]}:00Z`;
    else if (range) {
      const end = isoDay(range[3]!);
      from = pacificMidnight(isoDay(`${range[1]}, ${range[2] ?? end.slice(0, 4)}`));
      until = pacificMidnight(nextDay(end));
    } else if (pacific) until = pacificMidnight(nextDay(isoDay(pacific[1]!)));
    else if (plain) until = `${nextDay(isoDay(plain[1]!))}T00:00:00Z`;
    else if (/^Afterward,|applies afterward\.?$/.test(sentence)) open = true;
    else throw new DevinPageError(`a sentence of a note gives a price or a date in a form the reading does not know: "${sentence}"`);
    if (!free && prices.length === 0) throw new DevinPageError(`a sentence of a note gives a date and no price: "${sentence}"`);
    if (open && periods.length === 0) throw new DevinPageError(`a note says "afterward" before any period: "${text}"`);
    if (open) from = periods.at(-1)!.until;
    const label = /^Afterward,/.test(sentence) ? "afterward" : (/^(?:\()?([A-Za-z][\w -]{0,40}?) pricing\b/.exec(sentence)?.[1]?.toLowerCase() ?? null);
    periods.push({ free, prices, from, until, label, sentence, skeleton });
  }
  if (periods.length === 0) throw new DevinPageError(`a note gives a price or a date and no period: "${text}"`);
  for (let index = 1; index < periods.length; index += 1) {
    const before = periods[index - 1]!;
    const period = periods[index]!;
    if (before.until === null || period.from !== before.until) throw new DevinPageError(`the periods of a note do not follow each other: "${text}"`);
  }
  if (periods.length > 1 && periods.at(-1)!.until !== null) throw new DevinPageError(`a note says no price after its last date: "${text}"`);
  if (periods.length === 1 && periods[0]!.until !== null) throw new DevinPageError(`a note says no price after its date: "${text}"`);
  return { subjects, periods };
}

// ---- what the Self-serve tab states of each model

/** What the Self-serve tab states of one model: its rows (one per reasoning level), its names, its dated note. */
export interface DevinPageModel {
  id: string;
  /** Devin's label of the row whose id is the model's id ("GLM-5.2 High", "SWE-1.7 Max"), where there is such a row. */
  label: string | null;
  /** The rows' labels without the reasoning level ("GLM-5.2", "SWE-1.7"), where they agree. */
  family: string | null;
  rows: DevinRow[];
  /** The note of the Self-serve tab that gives the model dated prices, read into its periods; null where none does. */
  note: { text: string; periods: Period[] } | null;
  /** A note that seems to name the model and that the reader cannot read: its list price is then not known. */
  unread: string | null;
}

export interface DevinPageModels {
  models: Map<string, DevinPageModel>;
  /** Notes that give a price or a date and that the reader cannot read: each one line. */
  problems: string[];
}

/** The Self-serve tab's models (rows grouped by id without the level), each with the note that dates its prices. */
export function readDevinModels(page: DevinPage): DevinPageModels {
  const problems: string[] = [];
  const models = new Map<string, DevinPageModel>();
  const tab = page.tabs.find((item) => item.id === "self-serve");
  if (!tab) return { models, problems: ["the page has no Self-serve tab"] };
  for (const row of tab.rows) {
    const { model } = modelOfRow(row.id);
    const known = models.get(model) ?? models.set(model, { id: model, label: null, family: null, rows: [], note: null, unread: null }).get(model)!;
    known.rows.push(row);
  }
  // A note names a model by its rows' label without the level ("SWE-1.7").
  const byName = new Map<string, string[]>();
  for (const model of models.values()) {
    const names = [...new Set(model.rows.map((row) => nameOfLabel(row.label)))];
    model.label = model.rows.find((row) => row.id === model.id)?.label ?? null;
    model.family = names.length === 1 ? names[0]! : null;
    const name = model.family ?? (model.label ? nameOfLabel(model.label) : null);
    if (name) (byName.get(name) ?? byName.set(name, []).get(name)!).push(model.id);
  }
  for (const item of tab.texts) {
    if (!gives(item.text)) continue;
    try {
      const { subjects, periods } = readNote(item.text);
      for (const subject of subjects) {
        const ids = byName.get(subject);
        if (!ids || ids.length !== 1) throw new DevinPageError(`a note names "${subject}", which ${ids ? "is the name of more than one model" : "no row of the Self-serve table has"}: "${item.text}"`);
        const model = models.get(ids[0]!)!;
        if (model.note) throw new DevinPageError(`two notes give dated prices of ${subject}`);
        model.note = { text: item.text, periods };
      }
    } catch (error) {
      if (!(error instanceof DevinPageError)) throw error;
      problems.push(error.message);
      // The models the note seems to be about: what it says of them is not known.
      const subjects = /^(.+?) (?:is|are|costs) /.exec(item.text)?.[1]?.split(/, | and /) ?? [];
      for (const subject of subjects) for (const id of byName.get(subject.trim()) ?? []) models.get(id)!.unread = item.text;
    }
  }
  return { models, problems };
}

/**
 * The long-context family of a row, by the page's own lookup (getLongContextFamily): the row's own, or for a Fast row
 * ending -priority, its standard row's family with " Fast", where the page has such a family.
 */
export function longFamilyOf(page: DevinPage, rowId: string): string | undefined {
  const own = page.long_context.models[rowId];
  if (own || !rowId.endsWith("-priority")) return own;
  const standard = page.long_context.models[rowId.slice(0, -"-priority".length)];
  return standard && page.long_context.families[`${standard} Fast`] ? `${standard} Fast` : undefined;
}

/** "272K" -> 272000, "1M" -> 1000000; null where the text is not such a figure. */
export function tokensOf(text: string): number | null {
  const match = /^(\d+(?:\.\d+)?)([KM])$/.exec(text.trim());
  if (!match) return null;
  const tokens = Number(match[1]) * (match[2] === "K" ? 1000 : 1000000);
  return Number.isSafeInteger(tokens) ? tokens : null;
}
/** "$4.00" -> 4; NaN where the text is not a price in dollars. */
export const dollarsOf = (text: string): number => (/^\$\d+(?:\.\d+)?$/.test(text.trim()) ? Number(text.trim().slice(1)) : Number.NaN);

