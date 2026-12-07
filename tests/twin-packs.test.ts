// Unit tests for packed markdown twins (src/core/twin-packs.ts; docs/design/dynamic-markdown-twins.md, sections 4 & 8).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  isPacked,
  PACKED_TWINS,
  packOf,
  packPath,
  readTwin,
  TWIN_PACK_STOP,
  TWIN_PACK_WARN,
  TWIN_PACKS,
  twinAddress,
  writePack,
} from "../src/core/twin-packs.ts";
import { ROOT } from "./helpers.ts";

const etagOf = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex").slice(0, 32);

describe("src/core/twin-packs.ts purity and constants", () => {
  it("imports nothing from node: and pins the pack constants", () => {
    const source = readFileSync(join(ROOT, "src", "core", "twin-packs.ts"), "utf8");
    expect(source).not.toMatch(/from\s+["']node:/);
    expect(TWIN_PACKS).toBe(128);
    expect(TWIN_PACK_WARN).toBe(1024 * 1024);
    expect(TWIN_PACK_STOP).toBe(2 * 1024 * 1024);
    expect(Array.isArray(PACKED_TWINS)).toBe(true);
  });
});

describe("twinAddress (section 8, guard 3)", () => {
  it("accepts canonical and non-canonical spellings of entry, provider, model and list twins", () => {
    expect(twinAddress("/entries/openai/chat-latest.md")).toEqual({
      address: "/entries/openai/chat-latest.md",
      page: "/entries/openai/chat-latest",
    });
    expect(twinAddress("/entries/openrouter/anthropic/claude-opus-5.5.md")).toEqual({
      address: "/entries/openrouter/anthropic/claude-opus-5.5.md",
      page: "/entries/openrouter/anthropic/claude-opus-5.5",
    });
    expect(twinAddress("/entries/bothub/gemma-4-31b-it:free.md")).toEqual({
      address: "/entries/bothub/gemma-4-31b-it%3Afree.md",
      page: "/entries/bothub/gemma-4-31b-it%3Afree",
    });
    expect(twinAddress("/entries/bothub/gemma-4-31b-it%3afree.md")).toEqual({
      address: "/entries/bothub/gemma-4-31b-it%3Afree.md",
      page: "/entries/bothub/gemma-4-31b-it%3Afree",
    });
    expect(twinAddress("/entries/cloudflare-workers-ai/@cf/meta/llama.md")).toEqual({
      address: "/entries/cloudflare-workers-ai/%40cf/meta/llama.md",
      page: "/entries/cloudflare-workers-ai/%40cf/meta/llama",
    });
    expect(twinAddress("/entries/provider-00/lab/model-0.md.md")).toEqual({
      address: "/entries/provider-00/lab/model-0.md.md",
      page: "/entries/provider-00/lab/model-0.md",
    });
    expect(twinAddress("/providers/index.html.md")).toEqual({
      address: "/providers/index.html.md",
      page: "/providers/",
    });
    expect(twinAddress("/models/index.html.md")).toEqual({
      address: "/models/index.html.md",
      page: "/models/",
    });
    expect(twinAddress("/providers/openrouter/index.html.md")).toEqual({
      address: "/providers/openrouter/index.html.md",
      page: "/providers/openrouter/",
    });
    expect(twinAddress("/providers/a@b/index.html.md")).toEqual({
      address: "/providers/a%40b/index.html.md",
      page: "/providers/a%40b/",
    });
    expect(twinAddress("/models/openai/gpt-5.5-instant/index.html.md")).toEqual({
      address: "/models/openai/gpt-5.5-instant/index.html.md",
      page: "/models/openai/gpt-5.5-instant/",
    });
  });

  it("rejects traversal, encoded slashes, backslashes, control bytes, bad shapes, wrong case and overlong paths", () => {
    const rejected = [
      "/",
      "/index.html.md",
      "/docs/api/index.html.md",
      "/articles/index.html.md",
      "/benchmarks/working-day/index.html.md",
      "/data/v2/gen/twins/0.pack",
      "/entries/",
      "/entries/only-one.md",
      "/entries/openai/.md",
      "/entries/openai/%2e.md",
      "/entries/openai/%2e%2e.md",
      "/entries/openai/chat-latest",
      "/entries/openai/chat-latest.MD",
      "/entries/openai/chat-latest.md/",
      "/entries/openai//chat-latest.md",
      "/entries/openai/chat-latest.md%3f.json",
      "/entries/openai/chat-latest.md?x=1",
      "/entries/openai/chat-latest.md#x",
      "/entries/../data/v2/gen/twins/0.pack",
      "/entries/%2e%2e/data/v2/gen/twins/0.pack",
      "/entries/%2e%2e/x.md",
      "/entries/./x.md",
      "/entries/..%2fdata/v2/gen/twins/0.pack",
      "/entries/openai%2fchat-latest.md",
      "/entries/openai/a%2fb.md",
      "/entries%2fopenai/chat-latest.md",
      "/entries/..\\data/v2/gen/twins/0.pack",
      "/entries/openai/a%5cb.md",
      "/entries/openai/chat-latest%00.md",
      "/entries/openai/chat-latest%0a.md",
      "/entries/openai/chat-latest%1f.md",
      "/entries/openai/chat-latest%7f.md",
      "/entries/openai/%ZZ.md",
      "/entries/openai/%E0%A4%A.md",
      "/providers/openrouter/index.md",
      "/providers/openrouter/index.html.MD",
      "/providers/index.html.md/",
      "/providers/../index.html.md",
      "/providers/%2e%2e/index.html.md",
      "/providers/a%2fb/index.html.md",
      "/providers/a%00b/index.html.md",
      "/models//index.html.md",
      "/models/a/b/index.md",
      `/entries/p/${"a".repeat(1020)}.md`,
    ];
    for (const path of rejected) {
      expect([path, twinAddress(path)]).toEqual([path, null]);
    }
    // Exactly 1,024 characters is allowed; 1,025 is rejected.
    const exact1024 = `/entries/p/${"a".repeat(1024 - "/entries/p/".length - ".md".length)}.md`;
    expect(exact1024.length).toBe(1024);
    expect(twinAddress(exact1024)?.address).toBe(exact1024);
    expect(twinAddress(`/entries/p/${"a".repeat(1025 - "/entries/p/".length - ".md".length)}.md`)).toBeNull();
  });

  it("checks family membership via isPacked", () => {
    expect(isPacked("/providers/index.html.md", ["/providers/", "/models/"])).toBe(true);
    expect(isPacked("/providers/openrouter/index.html.md", ["/providers/", "/models/"])).toBe(true);
    expect(isPacked("/models/openai/gpt/index.html.md", ["/providers/", "/models/"])).toBe(true);
    expect(isPacked("/entries/openai/chat-latest.md", ["/providers/", "/models/"])).toBe(false);
    expect(isPacked("/entries/openai/chat-latest.md", ["/entries/", "/providers/", "/models/"])).toBe(true);
    expect(isPacked("/index.html.md", ["/entries/", "/providers/", "/models/"])).toBe(false);
    expect(isPacked("/providers/openrouter/index.html.md", [])).toBe(false);
  });
});

describe("packOf and packPath", () => {
  it("hashes addresses deterministically with 32-bit FNV-1a modulo packs", () => {
    // Reference 32-bit FNV-1a (offset 0x811c9dc5, prime 0x01000193).
    const samples: [string, number][] = [
      ["/entries/openai/chat-latest.md", 115],
      ["/providers/openrouter/index.html.md", 125],
      ["/models/openai/gpt-5.5-instant/index.html.md", 119],
      ["/providers/index.html.md", 45],
      ["/models/index.html.md", 61],
    ];
    for (const [address, expected] of samples) {
      expect(packOf(address)).toBeGreaterThanOrEqual(0);
      expect(packOf(address)).toBeLessThan(TWIN_PACKS);
      expect([address, packOf(address)]).toEqual([address, expected]);
    }
    expect(packOf("/entries/openai/chat-latest.md", 1)).toBe(0);
    expect(() => packOf("/entries/a/b.md", 0)).toThrow(RangeError);
    expect(() => packOf("/entries/a/b.md", -1)).toThrow(RangeError);
    expect(() => packOf("/entries/a/b.md", 1.5)).toThrow(RangeError);
  });

  it("builds private pack paths strictly from generation and integer 0..127", () => {
    const gen = "3008841231c61bcf-2026-12-07T210045.123Z";
    expect(packPath(gen, 0)).toBe(`/data/v2/${gen}/twins/0.pack`);
    expect(packPath(gen, 127)).toBe(`/data/v2/${gen}/twins/127.pack`);
    for (const bad of [-1, 128, 129, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => packPath(gen, bad)).toThrow(RangeError);
    }
    for (const badGen of ["", ".", "..", "../x", "a/b", "a%2fb", "a\\b", "a?b"]) {
      expect(() => packPath(badGen, 0)).toThrow(RangeError);
    }
  });
});

describe("writePack and readTwin", () => {
  it("round-trips empty and populated packs with UTF-8 bytes and returns zero-copy views", () => {
    const empty = writePack([]);
    expect(new TextDecoder().decode(empty)).toBe('{"v":1,"twins":{}}\n');
    expect(readTwin(empty, "/entries/openai/chat-latest.md")).toBeNull();
    expect(readTwin(empty, "__proto__")).toBeNull();
    expect(readTwin(empty, "constructor")).toBeNull();
    expect(readTwin(empty, "toString")).toBeNull();

    const first = new TextEncoder().encode("---\ntitle: \"One\"\n---\n\nHello — €5 × 2\n");
    const second = new TextEncoder().encode("");
    const third = new TextEncoder().encode("# Third\nline 1\nline 2\n");
    const items = [
      { address: "/providers/z/index.html.md", markdown: third, etag: etagOf(third) },
      { address: "/entries/a/b.md", markdown: first, etag: etagOf(first) },
      { address: "/models/m/n/index.html.md", markdown: second, etag: etagOf(second) },
    ];
    const pack = writePack(items);
    // Deterministic order regardless of input order.
    expect(Buffer.compare(pack, writePack([...items].reverse()))).toBe(0);
    // First line is JSON terminated by a single LF.
    const nl = pack.indexOf(0x0a);
    expect(nl).toBeGreaterThan(0);
    const parsed = JSON.parse(new TextDecoder().decode(pack.subarray(0, nl))) as { v: number; twins: Record<string, unknown> };
    expect(parsed.v).toBe(1);
    expect(Object.keys(parsed.twins)).toEqual([
      "/entries/a/b.md",
      "/models/m/n/index.html.md",
      "/providers/z/index.html.md",
    ]);

    for (const item of items) {
      const found = readTwin(pack, item.address);
      expect(found, item.address).not.toBeNull();
      expect(found!.etag).toBe(item.etag);
      expect(Buffer.compare(found!.markdown, item.markdown)).toBe(0);
      // View over pack's underlying ArrayBuffer, not a copy.
      expect(found!.markdown.buffer).toBe(pack.buffer);
    }
    expect(readTwin(pack, "/entries/missing/x.md")).toBeNull();
    expect(readTwin(pack, "__proto__")).toBeNull();
    expect(readTwin(pack, "constructor")).toBeNull();
  });

  it("rejects invalid inputs on write and corrupt packs on read", () => {
    const bytes = new TextEncoder().encode("ok");
    const tag = etagOf(bytes);
    expect(() => writePack([{ address: "/entries/a/b\nc.md", markdown: bytes, etag: tag }])).toThrow(/line break/);
    expect(() => writePack([{ address: "/entries/a/b.md", markdown: bytes, etag: "not-hex" }])).toThrow(/ETag/);
    expect(() => writePack([
      { address: "/entries/a/b.md", markdown: bytes, etag: tag },
      { address: "/entries/a/b.md", markdown: bytes, etag: tag },
    ])).toThrow(/Duplicate/);

    expect(() => readTwin(new TextEncoder().encode("no-newline"), "/entries/a/b.md")).toThrow(/newline/);
    expect(() => readTwin(new TextEncoder().encode('{"v":2,"twins":{}}\n'), "/entries/a/b.md")).toThrow(/version/);
    expect(() => readTwin(new TextEncoder().encode(`{"v":1,"twins":{"/entries/a/b.md":[0,99,"${tag}"]}}\nshort`), "/entries/a/b.md")).toThrow(/slice/);
    expect(() => readTwin(new TextEncoder().encode('{"v":1,"twins":{"/entries/a/b.md":[0,1,"BAD"]}}\nx'), "/entries/a/b.md")).toThrow(/slice/);
  });
});
