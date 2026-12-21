// Saved-answer representation and file loader (--gateway-answers / provimux-entries.json):
// serializes captured gateway answers and reads back raw protocol-3 lists, check:clients saved answers,
// and legacy contract-2 answers without touching subprocess or scratch fixture code.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  isObj,
  isProtocol3List,
  readContract2Answer,
  readProtocol3List,
  type GatewayAnswers,
  type GatewayList,
  type GatewayProtocol,
  type SavedForm,
} from "./gateway-protocol.ts";

const sha256Of = (data: string | Uint8Array): string => createHash("sha256").update(data).digest("hex");

/** The mark of an answer this check saved (provimux-entries.json in its output folder). */
export const SAVED_BY = "check:clients";

/** Where a list comes from, in words: the binary it was read from, or the saved file (its form and SHA-256). */
export function sourceText(answers: GatewayAnswers): string {
  const source = answers.source;
  if (source.kind === "direct") return `read from ${source.binary}${source.settled ? "" : " (never settled: the list as last read)"}`;
  return `saved ${source.path} (${source.form}, sha256 ${source.sha256.slice(0, 12)})${source.read ? `, ${source.read}` : ""}`;
}

/** What --gateway-answers reads back: the body as served, how it was served, and where it came from. */
export function savedAnswer(answers: GatewayAnswers): Record<string, unknown> {
  return { saved_by: SAVED_BY, protocol: answers.protocol, unavailable: answers.unavailable, read: sourceText(answers), gateway: answers.gateway, served_sha256: answers.served_sha256, served: answers.served };
}

/**
 * A saved answer (--gateway-answers): a protocol-3 list as a gateway served it, an answer this check saved, or a
 * contract-2 answer saved before protocol 3 ({entries_answer: {contract: 2, …}, gateway}). A model list with no
 * accounts, or a saved answer of a run that read none, holds no list: the column is unavailable. Anything else throws.
 */
export function loadGatewayAnswers(path: string): GatewayAnswers {
  const bytes = readFileSync(path);
  const sha256 = sha256Of(bytes);
  const value = JSON.parse(bytes.toString("utf8")) as unknown;
  const versionOf = (gateway: unknown): GatewayAnswers["gateway"] => ({
    version: isObj(gateway) && typeof gateway.version === "string" ? gateway.version : null,
    commit: isObj(gateway) && typeof gateway.commit === "string" ? gateway.commit : null,
  });
  const answer = (form: SavedForm, protocol: GatewayProtocol | null, served: unknown, more: { unavailable?: string; gateway?: GatewayAnswers["gateway"]; read?: string | null; served_sha256?: string | null } = {}): GatewayAnswers => {
    let list: GatewayList | null = null;
    let unavailable = more.unavailable ?? null;
    if (protocol && unavailable === null) {
      try {
        list = protocol === "protocol 3" ? readProtocol3List(served) : readContract2Answer(served);
      } catch (error) {
        unavailable = `the saved ${protocol} list cannot be read: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
    return {
      list,
      protocol: list ? protocol : null,
      unavailable,
      source: { kind: "saved", path, sha256, form, read: more.read ?? null },
      gateway: more.gateway ?? { version: null, commit: null },
      served,
      served_sha256: more.served_sha256 !== undefined ? more.served_sha256 : form === "protocol-3 list" ? sha256 : null,
    };
  };
  if (isProtocol3List(value)) return answer("protocol-3 list", "protocol 3", value);
  if (isObj(value) && value.saved_by === SAVED_BY) {
    const protocol = value.protocol === "protocol 3" || value.protocol === "contract 2" ? value.protocol : null;
    const reason = typeof value.unavailable === "string" ? value.unavailable : null;
    if (protocol === null && reason === null) throw new Error(`${path}: an answer of check:clients with no protocol and no reason`);
    return answer("check:clients answer", protocol, value.served ?? null, {
      ...(protocol ? {} : { unavailable: `the saved run read no list: ${reason}` }),
      gateway: versionOf(value.gateway),
      read: typeof value.read === "string" ? value.read : null,
      served_sha256: typeof value.served_sha256 === "string" ? value.served_sha256 : null,
    });
  }
  if (isObj(value) && Object.hasOwn(value, "entries_answer")) {
    const entries = value.entries_answer;
    if (entries === null) return answer("contract-2 answer", null, null, { unavailable: "the saved answer states the gateway served no contract 2", gateway: versionOf(value.gateway) });
    if (!isObj(entries) || entries.contract !== 2) throw new Error(`${path} holds an answer of contract ${JSON.stringify(isObj(entries) ? entries.contract : entries)}, not 2`);
    return answer("contract-2 answer", "contract 2", entries, { gateway: versionOf(value.gateway) });
  }
  if (isObj(value) && Array.isArray(value.data)) return answer("model list with no accounts", null, value, { unavailable: "the saved list is a model list with no accounts: neither protocol 3 (gateway_protocol: 3) nor contract 2" });
  throw new Error(`${path} holds no gateway list: neither a protocol-3 list (gateway_protocol: 3), nor an answer check:clients saved, nor a contract-2 answer`);
}
