// Packed markdown twins (docs/design/dynamic-markdown-twins.md, sections 4, 8 and 10).
// Pure module: imports nothing from node: and reads no data, so the build, the Worker and the tests share one
// implementation.

/** How many packs a build writes. A constant, so that the Worker needs no index of them. */
export const TWIN_PACKS = 128;
/** The build warns when its largest pack reaches the first and fails at the second. */
export const TWIN_PACK_WARN = 1024 * 1024;
export const TWIN_PACK_STOP = 2 * 1024 * 1024;
/**
 * The folders whose twins are in packs and not files. Single toggle for staged rollout and rollback:
 * - Rollback (all twins as files): `[]`
 * - Step 1 (providers, models and the two lists: 872 twins): `["/providers/", "/models/"]`
 * - Step 2 (all 7,697 dataset twins): `["/entries/", "/providers/", "/models/"]`
 */
export const PACKED_TWINS: readonly string[] = ["/entries/", "/providers/", "/models/"];

const MAX_TWIN_PATH = 1024;
const ETAG_HEX = /^[0-9a-f]{32}$/;
const SAFE_GENERATION = /^[A-Za-z0-9._-]+$/;
// eslint-disable-next-line no-control-regex
const UNSAFE_SEGMENT = /[/\\\x00-\x1f\x7f]/;
const INDEX_SUFFIX = "index.html.md";
const LIST_FAMILIES = ["/providers/", "/models/"] as const;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

/** A twin of a packed family as the site writes its address, and the page it is the markdown of. */
export interface TwinAddress { address: string; page: string }

function decodeSegment(raw: string): string | null {
  if (raw === "") return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (decoded === "" || decoded === "." || decoded === ".." || UNSAFE_SEGMENT.test(decoded)) return null;
  return decoded;
}

/** The twin a path names, whatever its spelling, or null where the path cannot be a twin's (section 8, guard 3). */
export function twinAddress(pathname: string): TwinAddress | null {
  if (pathname.length > MAX_TWIN_PATH || pathname.includes("?") || pathname.includes("#")) return null;
  if (pathname.startsWith("/entries/")) {
    if (!pathname.endsWith(".md")) return null;
    const raw = pathname.slice("/entries/".length).split("/");
    if (raw.length < 2) return null;
    const decoded: string[] = [];
    for (const part of raw) {
      const segment = decodeSegment(part);
      if (segment === null) return null;
      decoded.push(segment);
    }
    const last = decoded.pop()!;
    const base = last.slice(0, -".md".length);
    if (base === "" || base === "." || base === "..") return null;
    const page = `/entries/${[...decoded, base].map(encodeURIComponent).join("/")}`;
    return { address: `${page}.md`, page };
  }
  for (const family of LIST_FAMILIES) {
    if (!pathname.startsWith(family)) continue;
    const raw = pathname.slice(family.length).split("/");
    if (raw.at(-1) !== INDEX_SUFFIX) return null;
    const decoded: string[] = [];
    for (const part of raw.slice(0, -1)) {
      const segment = decodeSegment(part);
      if (segment === null) return null;
      decoded.push(segment);
    }
    const page = decoded.length === 0 ? family : `${family}${decoded.map(encodeURIComponent).join("/")}/`;
    return { address: `${page}${INDEX_SUFFIX}`, page };
  }
  return null;
}

/** Whether the build packs the twin at this address (PACKED_TWINS). */
export function isPacked(address: string, packed: readonly string[] = PACKED_TWINS): boolean {
  return packed.some((family) => address.startsWith(family));
}

/** The pack a twin is in: 32-bit FNV-1a over the address's UTF-16 code units, modulo `packs`. */
export function packOf(address: string, packs: number = TWIN_PACKS): number {
  if (!Number.isInteger(packs) || packs < 1) throw new RangeError(`Expected a positive integer pack count, got ${packs}.`);
  let hash = 0x811c9dc5;
  for (let i = 0; i < address.length; i++) {
    hash ^= address.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % packs;
}

/** The private file of a pack: `/data/v2/{generation}/twins/{n}.pack`. Takes a number, never a text of the visitor. */
export function packPath(generation: string, pack: number): string {
  if (!SAFE_GENERATION.test(generation) || generation === "." || generation === "..") {
    throw new RangeError(`Invalid v2 generation for twin pack: ${generation}.`);
  }
  if (!Number.isInteger(pack) || pack < 0 || pack >= TWIN_PACKS) {
    throw new RangeError(`Twin pack number out of range: ${pack}.`);
  }
  return `/data/v2/${generation}/twins/${pack}.pack`;
}

/** One twin as the build hands it over. `etag` is 32 hex digits, made by the build (scripts/lib, node:crypto). */
export interface PackedTwin { address: string; markdown: Uint8Array; etag: string }

interface PackHeader {
  v: 1;
  twins: Record<string, [number, number, string]>;
}

/** A pack: one line of JSON (`{ v: 1, twins: { [address]: [at, bytes, etag] } }`), a line feed, the twins' bytes. */
export function writePack(twins: readonly PackedTwin[]): Uint8Array<ArrayBuffer> {
  const ordered = [...twins].sort((a, b) => (a.address < b.address ? -1 : a.address > b.address ? 1 : 0));
  const index: Record<string, [number, number, string]> = Object.create(null) as Record<string, [number, number, string]>;
  let bodyLength = 0;
  for (const twin of ordered) {
    if (twin.address.includes("\n") || twin.address.includes("\r")) {
      throw new Error(`Twin address contains a line break: ${JSON.stringify(twin.address)}.`);
    }
    if (!ETAG_HEX.test(twin.etag)) {
      throw new Error(`Invalid twin ETag for ${twin.address}: ${twin.etag}.`);
    }
    if (Object.hasOwn(index, twin.address)) {
      throw new Error(`Duplicate twin address in pack: ${twin.address}.`);
    }
    index[twin.address] = [bodyLength, twin.markdown.byteLength, twin.etag];
    bodyLength += twin.markdown.byteLength;
  }
  const header = encoder.encode(`${JSON.stringify({ v: 1, twins: index } satisfies PackHeader)}\n`);
  const out = new Uint8Array(new ArrayBuffer(header.byteLength + bodyLength));
  out.set(header, 0);
  let cursor = header.byteLength;
  for (const twin of ordered) {
    out.set(twin.markdown, cursor);
    cursor += twin.markdown.byteLength;
  }
  return out;
}

/** A twin out of its pack: a view of the pack's bytes, not a copy. Null where the pack has no such address. */
export function readTwin<T extends ArrayBufferLike = ArrayBufferLike>(
  pack: Uint8Array<T>,
  address: string,
): { markdown: Uint8Array<T>; etag: string } | null {
  const newline = pack.indexOf(0x0a);
  if (newline < 0) throw new Error("Corrupt twin pack: missing index newline.");
  const raw: unknown = JSON.parse(decoder.decode(pack.subarray(0, newline)));
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("Corrupt twin pack: header is not an object.");
  }
  const header = raw as { v?: unknown; twins?: unknown };
  if (header.v !== 1 || typeof header.twins !== "object" || header.twins === null || Array.isArray(header.twins)) {
    throw new Error("Corrupt twin pack: unsupported version or index.");
  }
  const table = header.twins as Record<string, unknown>;
  if (!Object.hasOwn(table, address)) return null;
  const entry = table[address];
  if (!Array.isArray(entry) || entry.length !== 3) {
    throw new Error(`Corrupt twin pack entry for ${address}.`);
  }
  const [at, bytes, etag] = entry as [unknown, unknown, unknown];
  const bodyStart = newline + 1;
  if (
    typeof at !== "number" || !Number.isSafeInteger(at) || at < 0
    || typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes < 0
    || typeof etag !== "string" || !ETAG_HEX.test(etag)
    || bodyStart + at + bytes > pack.byteLength
  ) {
    throw new Error(`Corrupt twin pack slice for ${address}.`);
  }
  return { markdown: pack.subarray(bodyStart + at, bodyStart + at + bytes), etag };
}
