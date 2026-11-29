// The gzip exports (/data/index.json, /data/catalog.json, /api/v1/catalog) are passed on compressed, never inflated
// or parsed by the Worker (docs/design/static-at-deploy.md, section 2.2), and their stored file carries nothing of the
// publication: the head that names it (its version and time) is written by the Worker in front of the stored part.
//
// The stored file is a gzip member of the export's text after that head, whose deflate data ends with a sync flush
// (an empty stored block, byte-aligned) before its final empty block. The Worker sends one gzip member of the whole
// text: a gzip header, the head as a stored deflate block, the stored file's deflate data as it is, a final empty
// block, and the trailer, whose CRC-32 and length it works out from the head's and the stored file's own. Any gzip
// reader reads it as one stream; the bytes it gives are the export's text, the same as when the head was in the file.

const POLY = 0xedb88320;
const TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? (c >>> 1) ^ POLY : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** CRC-32 (the one of gzip) of `bytes`, continued from `crc`. */
export function crc32(bytes: Uint8Array, crc = 0): number {
  let c = ~crc >>> 0;
  for (let i = 0; i < bytes.length; i += 1) c = TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  return ~c >>> 0;
}

/** a(x) b(x) modulo the CRC's polynomial, both reflected (zlib's multmodp). */
function multmodp(a: number, b: number): number {
  let m = 0x80000000;
  let p = 0;
  for (;;) {
    if (a & m) {
      p ^= b;
      if ((a & (m - 1)) === 0) break;
    }
    m >>>= 1;
    b = b & 1 ? (b >>> 1) ^ POLY : b >>> 1;
  }
  return p >>> 0;
}
/** x^(2^k) modulo the polynomial, for k of 0 to 31. */
const X2N = (() => {
  const table = new Array<number>(32);
  let p = 0x40000000;
  table[0] = p;
  for (let n = 1; n < 32; n += 1) table[n] = p = multmodp(p, p);
  return table;
})();
/** x^(n * 2^k) modulo the polynomial. */
function x2nmodp(n: number, k: number): number {
  let p = 0x80000000;
  while (n) {
    if (n & 1) p = multmodp(X2N[k & 31]!, p);
    n = Math.floor(n / 2);
    k += 1;
  }
  return p;
}
/** The CRC-32 of two texts one after the other, from the CRC of each and the length of the second (zlib's crc32_combine). */
export function crc32Combine(crc1: number, crc2: number, length2: number): number {
  return (multmodp(x2nmodp(length2, 3), crc1) ^ crc2) >>> 0;
}

/** The gzip header the Worker writes: deflate, no name, no time, any system. */
const HEADER = Uint8Array.of(0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 0xff);
/** What ends the stored file: its final empty stored block (5 bytes) and its trailer (8). */
const TAIL = 13;

/** `bytes` as stored deflate blocks, not final, each at most 65,535 bytes. */
function storedBlocks(bytes: Uint8Array): Uint8Array {
  const blocks: number[] = [];
  for (let at = 0; at < bytes.length; at += 0xffff) {
    const length = Math.min(0xffff, bytes.length - at);
    blocks.push(0, length & 0xff, length >>> 8, ~length & 0xff, (~length >>> 8) & 0xff, ...bytes.subarray(at, at + length));
  }
  return Uint8Array.from(blocks);
}

/**
 * One gzip member of `head` and then the text of `stored` (a file as described above), streamed: the stored deflate
 * data is passed on as it comes, but for its last 13 bytes, which give the CRC and the length of the text it holds.
 */
export function gzipWithHead(head: string, stored: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const headBytes = new TextEncoder().encode(head);
  let skip = HEADER.length;
  let held = new Uint8Array(0);
  return stored.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    start(controller) {
      controller.enqueue(HEADER);
      if (headBytes.length > 0) controller.enqueue(storedBlocks(headBytes));
    },
    transform(chunk, controller) {
      let bytes = chunk;
      if (skip > 0) {
        const dropped = Math.min(skip, bytes.length);
        skip -= dropped;
        bytes = bytes.subarray(dropped);
      }
      if (bytes.length === 0) return;
      const all = new Uint8Array(held.length + bytes.length);
      all.set(held);
      all.set(bytes, held.length);
      const keep = Math.min(TAIL, all.length);
      if (all.length > keep) controller.enqueue(all.subarray(0, all.length - keep));
      held = all.slice(all.length - keep);
    },
    flush(controller) {
      if (held.length !== TAIL || held[0] !== 1) throw new Error("The stored export does not end as it should.");
      const view = new DataView(held.buffer, held.byteOffset, held.byteLength);
      const crc = crc32Combine(crc32(headBytes), view.getUint32(5, true), view.getUint32(9, true));
      const length = (headBytes.length + view.getUint32(9, true)) >>> 0;
      const end = new Uint8Array(TAIL);
      end.set([1, 0, 0, 0xff, 0xff]);
      const out = new DataView(end.buffer);
      out.setUint32(5, crc, true);
      out.setUint32(9, length, true);
      controller.enqueue(end);
    },
  }));
}

/** Whether a request takes a gzip body: its Accept-Encoding names gzip (or any encoding) and does not refuse it. */
export function acceptsGzip(header: string | null): boolean {
  if (!header) return false;
  return header.split(",").some((item) => {
    const [name = "", ...params] = item.trim().toLowerCase().split(";");
    const q = params.map((param) => param.trim()).find((param) => param.startsWith("q="));
    return (name.trim() === "gzip" || name.trim() === "*") && (q === undefined || Number(q.slice(2)) > 0);
  });
}
