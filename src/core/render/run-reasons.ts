import { lifetimeSeconds, staleReplacement, type CacheEvaluation, type CacheFinding, type LifetimeProof, type ProofClient } from "../cache.ts";
import { escapeHtml as e, exact, isStale, plural, type Today } from "../format.ts";
import { span } from "../safe-view.ts";
import { andList } from "./words.ts";

/** The short names of the clients in a proof's line; any other client is named by its label. */
const PROOF_CLIENT: Record<string, string> = {
  "claude-code": "Claude Code",
  "codex-cli": "the Codex CLI",
  "devin-cli": "the Devin CLI",
  "muse-code": "Muse Code",
  "antigravity-cli": "the Antigravity CLI",
  pi: "Pi",
  "agent+cliproxyapi": "Pi via Provimux",
  direct: "groundtruth's probe",
  cliproxyapi: "groundtruth's probe via Provimux",
};

/** The size of the prompt an evaluation cached, in words: "24,000-token prompt", or that it is not established. Since 1.29.0. */
export const promptText = (tokens: number | null): string => (tokens === null ? "Prompt size not established" : `${exact(tokens)}-token prompt`);

const proofClient = (client: ProofClient): string => PROOF_CLIENT[client.client] ?? client.client_label;

/** "a, b or c". */
const orList = (items: readonly string[]): string => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`);

/** groundtruth's ages in a reason ("32.5m", "1h") as the page writes them ("32.5 min", "1 h"). */
const reasonAges = (words: string): string => words.replace(/\b(\d+(?:\.\d+)?)m\b/g, "$1 min").replace(/\b(\d+(?:\.\d+)?)h\b/g, "$1 h");

/**
 * One run's own reasons (its `proof`, since 1.29.0) in plain words, each once, in a fixed order: who sent it, when and
 * through what, what was recorded, the prompt size, the counting rules, then the newer run that replaces it (`stale`,
 * its `replaced_by`). A missing client is about the lifetime, not the run: its line says it, and no row repeats it. A
 * code the site does not know is given as it is.
 */
export function runReasons(reasons: readonly string[]): string[] {
  const said = new Map<number, Set<string>>();
  const say = (rank: number, text: string): void => void (said.get(rank) ?? said.set(rank, new Set()).get(rank)!).add(text);
  for (const reason of reasons) {
    const at = reason.indexOf(":");
    const code = at < 0 ? reason : reason.slice(0, at);
    const words = at < 0 ? "" : reason.slice(at + 1).trim();
    switch (code) {
      case "client_missing":
        break;
      case "not_a_client_people_use":
        say(0, "sent by groundtruth's probe (no client people use)");
        break;
      case "not_measured":
        say(0, "not measured");
        break;
      case "before_2026-11-24":
        say(1, "measured before 24 November 2026");
        break;
      case "old_gateway":
        say(2, "through a gateway older than Provimux 8.1.8");
        break;
      case "versions_not_recorded":
        say(3, "versions not recorded");
        break;
      case "size_not_recorded":
        say(4, "prompt size not recorded");
        break;
      case "size_not_established":
        say(4, "prompt size not established");
        break;
      case "size_below_realistic": {
        const bar = /the bar is ([\d,]+)/.exec(words)?.[1];
        say(5, bar ? `a prompt below ${bar} tokens` : "a prompt below the realistic size");
        break;
      }
      case "size_above_realistic": {
        const bar = /the bar is ([\d,]+)/.exec(words)?.[1];
        say(5, bar ? `a prompt above ${bar} tokens` : "a prompt above the realistic size");
        break;
      }
      case "stopped_at_cold_control":
        say(6, "a control that was not warm (no sample primed)");
        break;
      case "counting_rules":
        say(6, "held back by the counting rules");
        break;
      case "not_standing":
        say(6, words === "another run of its setting gives the value" ? "another evaluation of its setting gives the value" : words || "not the evaluation that gives its setting's value");
        break;
      case "thin_ages":
        say(7, "too few checks at some ages");
        break;
      case "ages_jump":
        say(8, words ? reasonAges(words) : "a jump between the ages checked");
        break;
      case "documented_age_unchecked":
        say(9, words ? `${reasonAges(words)} not checked` : "a documented lifetime not checked");
        break;
      case "documented_ages_missing":
        say(9, words ? reasonAges(words.replace(/\s*\(.*\)\s*$/, "")) : "a documented lifetime not checked with the age after it");
        break;
      case "stale": {
        const by = staleReplacement([reason]);
        say(11, by ? `replaced by the newer run ${by}` : "replaced by a newer run");
        break;
      }
      default:
        say(12, reason);
    }
  }
  return [...said.entries()].sort(([a], [b]) => a - b).flatMap(([, texts]) => [...texts]);
}

/**
 * Whether one measured value of a retention is proven, on one plain line (`proofs` of the entry's lifetime record,
 * since 1.29.0): the lifetime asked, then proven with the clients that show it, or not proven with the clients people
 * use that have no run meeting the bar. What one run lacks is on that run's row (`runLabel`), never here. The bar is
 * said once, in the methodology. Nothing is decided here.
 */
export function proofLine(proof: LifetimeProof): string {
  const seconds = proof.value === null ? undefined : lifetimeSeconds(proof.value);
  const asked = proof.value === null ? "No lifetime asked" : `${seconds === undefined ? proof.value : span(seconds)} asked`;
  const head = `<span class="proof-mark ${proof.met ? "proven" : "unproven"}">${proof.met ? "Proven" : "Not proven"}</span> · ${e(asked)}`;
  const text = proof.met
    ? `measured by the bar through ${andList(proof.clients_present.map(proofClient))}`
    : proof.clients_missing.length > 0
      ? `not yet measured by the bar through ${andList(proof.clients_missing.map(proofClient))}`
      : "no evaluation of it meets the bar";
  const none = proof.not_applicable.length > 0 ? ` (not asked of ${orList(proof.not_applicable.map((item) => `${proofClient(item)}: ${item.why}`))})` : "";
  return `<div class="proof-line" title="The bar a value must meet to be proven is in the methodology. Each evaluation below says whether it meets it.">${head}: ${e(text + none)}.</div>`;
}

/**
 * One run's own label, as the measurements file gives it (`proof` of the evaluation, since 1.29.0): it meets the bar,
 * or it does not and why, in its own reasons. A run whose only reason is a client the lifetime lacks says so without
 * naming that client: the lifetime's line names it. No label where the file states none.
 */
export function runLabel(run: CacheEvaluation): string {
  if (!run.proof) return "";
  if (run.proof.met) return '<div class="run-proof"><span class="proof-mark proven">Meets the bar</span></div>';
  const own = runReasons(run.proof.reasons);
  const why = own.length > 0 ? own.join(", ") : "This run meets the individual requirements. Another required client still lacks a qualifying run.";
  return `<div class="run-proof"><span class="proof-mark unproven">Doesn't meet the bar</span>: ${e(why)}</div>`;
}

/**
 * A finding of the measurements file in a retention's band, under what its value rests on (`findings` of the entry's
 * cache, since 1.14.0): its words, then the runs it rests on, each with its date and raw result. A client whose runs
 * reported no cached token measured nothing and sets no value; a lifetime the provider serves is shown by its runs.
 */
export function findingLine(finding: CacheFinding, today: Today): string {
  const runs = finding.runs.map((run) => {
    const date = isStale(run.date, today) ? `<span class="stale" title="More than ${plural(today.stale_after_days, "day")} ago.">${e(run.date)} · stale</span>` : `<span class="date">${e(run.date)}</span>`;
    return `<a href="${e(run.source)}" rel="noopener" title="The raw result of ${e(run.id)}."><code>${e(run.id)}</code></a> ${date}`;
  }).join(" · ");
  const said = finding.kind === "no_cached_tokens"
    ? `${e(finding.text)} on any reply: ${finding.runs.length === 1 ? "its run measured" : `its ${exact(finding.runs.length)} runs measured`} nothing, and it sets no value.`
    : `${e(finding.text)}.`;
  const by = finding.kind === "no_cached_tokens" ? (finding.runs.length === 1 ? "Run" : "Runs") : `Shown by ${plural(finding.runs.length, "evaluation")}`;
  return `<div class="rests-finding ${finding.kind === "no_cached_tokens" ? "no-cache" : "served"}"><div class="finding-text">${said}</div><div class="rests-by">${by}: ${runs}</div></div>`;
}
