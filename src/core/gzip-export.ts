// The gzip exports (/api.json, /data/index.json, /data/catalog.json, /api/v1/catalog, and the downloads
// /data/index.json.gz and /data/catalog.json.gz) are passed on compressed, never inflated or parsed by the Worker
// (docs/design/static-at-deploy.md, section 2.2), and their stored file carries nothing of the publication.
//
// One gzip member of the export's whole text, in three parts:
// - the prefix: the gzip header, and the head of the text that names the publication (its version and time) as
//   stored deflate blocks. In the Worker's bundle.
// - the stored file: the deflate data of the rest of the text, ending with a sync flush (an empty stored block,
//   byte-aligned), not final. The same data gives the same file, whenever it is built.
// - the trailer: a final empty stored block, and the CRC-32 and the length of the whole text. In the bundle.
// The build knows the whole text, so it works out the prefix and the trailer (exportFrame); the Worker sends the three
// one after another and computes nothing. Any gzip reader reads them as the export's text.

/** The gzip header: deflate, no name, no time, any system. */
export const GZIP_HEADER = Uint8Array.of(0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 0xff);
/** The final empty stored block that ends the deflate data. */
const FINAL_BLOCK = [1, 0, 0, 0xff, 0xff];

/** `bytes` as stored deflate blocks, not final, each at most 65,535 bytes. */
export function storedBlocks(bytes: Uint8Array): Uint8Array {
  const blocks: number[] = [];
  for (let at = 0; at < bytes.length; at += 0xffff) {
    const length = Math.min(0xffff, bytes.length - at);
    blocks.push(0, length & 0xff, length >>> 8, ~length & 0xff, (~length >>> 8) & 0xff, ...bytes.subarray(at, at + length));
  }
  return Uint8Array.from(blocks);
}

/** What the Worker sends around an export's stored file. */
export interface ExportFrame { prefix: Uint8Array; trailer: Uint8Array }

/** The frame of an export whose text is `head` and then the stored file's text; `crc` and `length` are of the whole text. */
export function exportFrame(head: string, crc: number, length: number): ExportFrame {
  const headBytes = new TextEncoder().encode(head);
  const blocks = storedBlocks(headBytes);
  const prefix = new Uint8Array(GZIP_HEADER.length + blocks.length);
  prefix.set(GZIP_HEADER);
  prefix.set(blocks, GZIP_HEADER.length);
  const trailer = new Uint8Array(FINAL_BLOCK.length + 8);
  trailer.set(FINAL_BLOCK);
  const view = new DataView(trailer.buffer);
  view.setUint32(FINAL_BLOCK.length, crc >>> 0, true);
  view.setUint32(FINAL_BLOCK.length + 4, length >>> 0, true);
  return { prefix, trailer };
}

/**
 * Whether a client takes a gzip body, by its Accept-Encoding (RFC 9110, section 12.5.3): `gzip` (or `x-gzip`) where
 * it names it, with a weight above 0; else `*`, with a weight above 0. `gzip;q=0` refuses it, and so does `*;q=0`
 * where gzip is not named. No header: not taken (the Worker sends the text).
 */
export function acceptsGzip(header: string | null): boolean {
  if (!header) return false;
  let named: number | null = null;
  let any: number | null = null;
  for (const item of header.split(",")) {
    const [coding = "", ...params] = item.split(";").map((part) => part.trim().toLowerCase());
    if (coding === "") continue;
    const q = params.find((param) => /^q\s*=/.test(param));
    const weight = q === undefined ? 1 : Number(q.slice(q.indexOf("=") + 1).trim());
    const value = Number.isFinite(weight) ? weight : 0;
    if (coding === "gzip" || coding === "x-gzip") named = Math.max(named ?? 0, value);
    else if (coding === "*") any = Math.max(any ?? 0, value);
  }
  return named !== null ? named > 0 : any !== null && any > 0;
}
