// Wire types and strict readers for Provimux's gateway model lists: gateway protocol 3 (GET /v1/models with
// X-Provimux-Protocol: 3) and contract 2 (GET /v1/models?include=entries of a gateway older than protocol 3).
// Neither is turned into the other.
import { splitRef } from "../reference-reader.ts";

/** The header a client negotiates gateway protocol 3 with, on GET /v1/models. */
export const PROTOCOL_HEADER = "X-Provimux-Protocol";
/** An account marker as Provimux makes it (installation-scoped, opaque): pi-provimux reads a forecast with no other. */
export const ACCOUNT_MARKER = /^[as]\.[a-z2-7]{20}$/;

/** What the gateway says of one account on one model, as read (protocol 3's forecast, or a contract-2 row). */
export interface Forecast {
  /** The account's marker; null on a contract-2 row that carries none. */
  account: string | null;
  /** The entries its answers named, newest first (a contract-2 answer could name none: null). */
  answered: Array<string | null>;
  /** The entry the gateway expects there; null where it cannot be sure. */
  expected: string | null;
  /** What the gateway adds to a request there, by control id; null where a rewrite or an unknown policy may change it. */
  adds: Record<string, string> | null;
  /** Protocol 3's billing mode of the account; contract 2 had none. Not compared: a scratch gateway sends no request. */
  billing_mode: string | null;
}

/** One account's row of a model: its provider and kind, and its forecast; null where the gateway withholds it, or where `problem` says why it cannot be read. */
export interface GatewayRow { provider: string; kind: string; forecast: Forecast | null; problem?: string }
/** The model list as the check reads it, whichever the gateway served. */
export interface GatewayList { data: Array<{ id: string; accounts: GatewayRow[] }> }

/** What the gateway served: gateway protocol 3, or the contract-2 list of a gateway older than it. */
export type GatewayProtocol = "protocol 3" | "contract 2";
/** The forms a saved answer (--gateway-answers) may take. */
export type SavedForm = "protocol-3 list" | "check:clients answer" | "contract-2 answer" | "model list with no accounts";

/** What the check holds of the gateway: the list, how it was served, where it comes from, and the gateway's version. */
export interface GatewayAnswers {
  /** The list as read; null where the gateway served none (`unavailable` says why). */
  list: GatewayList | null;
  protocol: GatewayProtocol | null;
  /** Why no list is held: the gateway refused protocol 3, served only the stock list, answered none, or a malformed one. */
  unavailable: string | null;
  /** Read from a binary started here, or from a saved file (its form and SHA-256). */
  source: { kind: "direct"; binary: string; settled: boolean } | { kind: "saved"; path: string; sha256: string; form: SavedForm; read: string | null };
  /** The binary's version line, where it was started (or as a saved answer states it). */
  gateway: { version: string | null; commit: string | null };
  /** The body the list was read from, as served (parsed); with its bytes' SHA-256 where read here. */
  served: unknown;
  served_sha256: string | null;
}

/** Contract 2, before protocol 3: the model list with, on each account's row, the entry the gateway expects and what it adds. */
export interface Contract2Answer {
  contract?: number;
  data: Array<{ id: string; accounts?: Contract2Row[] }>;
}
export interface Contract2Row { provider: string; kind: string; account?: string; answered?: Array<{ entry: string | null }>; expected?: string | null; adds?: Record<string, string> | null }

/** Internal plain-object guard shared across the gateway wire and saved-answer modules. */
export const isObj = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isRef = (value: unknown): value is string => typeof value === "string" && splitRef(value) !== null;
const FORECAST_FIELDS = ["account", "adds", "answered", "billing_mode", "expected", "gateway_protocol", "model"].join();

/** A protocol-3 forecast, read as strictly as pi-provimux reads one: the closed object, of this model, with an account marker; else why not. */
export function readForecast(value: unknown, model: string): { forecast: Forecast } | { problem: string } {
  if (!isObj(value)) return { problem: "not an object" };
  const fields = Object.keys(value).sort().join();
  if (fields !== FORECAST_FIELDS) return { problem: `fields ${fields}` };
  if (value.gateway_protocol !== 3) return { problem: `gateway_protocol ${JSON.stringify(value.gateway_protocol)}` };
  if (typeof value.account !== "string" || !ACCOUNT_MARKER.test(value.account)) return { problem: `account ${JSON.stringify(value.account)} is no account marker` };
  if (value.model !== model) return { problem: `model ${JSON.stringify(value.model)} on the list's ${model}` };
  if (!Array.isArray(value.answered) || !value.answered.every(isRef)) return { problem: `answered ${JSON.stringify(value.answered)}` };
  if (value.expected !== null && !isRef(value.expected)) return { problem: `expected ${JSON.stringify(value.expected)}` };
  const adds = value.adds;
  const retention = isObj(adds) ? adds["cache.retention"] : undefined;
  if (adds !== null && !(isObj(adds) && Object.keys(adds).every((key) => key === "cache.retention") && (retention === undefined || retention === "5m" || retention === "1h"))) return { problem: `adds ${JSON.stringify(adds)}` };
  if (value.billing_mode !== null && typeof value.billing_mode !== "string") return { problem: `billing_mode ${JSON.stringify(value.billing_mode)}` };
  return { forecast: { account: value.account, answered: [...(value.answered as string[])], expected: value.expected, adds: isObj(adds) ? { ...(adds as Record<string, string>) } : null, billing_mode: value.billing_mode } };
}

/** Whether a body is a protocol-3 list: what GET /v1/models answers when X-Provimux-Protocol: 3 was negotiated. */
export function isProtocol3List(body: unknown): boolean {
  return isObj(body) && body.object === "list" && body.gateway_protocol === 3 && Array.isArray(body.data);
}

/**
 * A protocol-3 list, row by row. A row whose forecast is null stays a row with none (the gateway withholds who the
 * account is: never read as an expected entry, nor as "no expected"); one whose forecast cannot be read stays a row
 * with none and the reason. A model or row the list cannot be read by at all throws.
 */
export function readProtocol3List(body: unknown): GatewayList {
  if (!isProtocol3List(body)) throw new Error("not a protocol-3 list (object: list, gateway_protocol: 3, data)");
  const data: GatewayList["data"] = [];
  for (const item of (body as { data: unknown[] }).data) {
    if (!isObj(item) || typeof item.id !== "string" || item.id === "") throw new Error(`a model with no id: ${JSON.stringify(item).slice(0, 200)}`);
    if (!Array.isArray(item.accounts)) throw new Error(`${item.id}: no accounts list`);
    const accounts: GatewayRow[] = [];
    for (const raw of item.accounts as unknown[]) {
      if (!isObj(raw) || typeof raw.provider !== "string" || typeof raw.kind !== "string") throw new Error(`${item.id}: an account with no provider or kind: ${JSON.stringify(raw).slice(0, 200)}`);
      const row = { provider: raw.provider, kind: raw.kind };
      if (!Object.hasOwn(raw, "forecast")) accounts.push({ ...row, forecast: null, problem: "no forecast field" });
      else if (raw.forecast === null) accounts.push({ ...row, forecast: null });
      else {
        const read = readForecast(raw.forecast, item.id);
        accounts.push("forecast" in read ? { ...row, forecast: read.forecast } : { ...row, forecast: null, problem: read.problem });
      }
    }
    data.push({ id: item.id, accounts });
  }
  return { data };
}

/**
 * A contract-2 answer, read as the check read it before protocol 3: on each row, the entries its answers named, the one
 * it expects, and what it adds (a row that states nothing it adds adds nothing, as before).
 */
export function readContract2Answer(body: unknown): GatewayList {
  if (!isObj(body) || body.contract !== 2 || !Array.isArray(body.data)) throw new Error("not a contract-2 answer (contract: 2, data)");
  return {
    data: (body.data as Contract2Answer["data"]).map((model) => ({
      id: model.id,
      accounts: (model.accounts ?? []).map((row) => ({
        provider: row.provider,
        kind: row.kind,
        forecast: { account: row.account ?? null, answered: (row.answered ?? []).map((one) => one.entry), expected: row.expected ?? null, adds: row.adds === undefined ? {} : row.adds, billing_mode: null },
      })),
    })),
  };
}
