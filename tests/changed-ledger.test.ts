import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkLedgers } from "../scripts/backfill-changed.ts";
import { publish } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import {
  advanceChangedLedger,
  canonicalPiModel,
  canonicalUpstreamModel,
  ChangedLedger,
  changedLedgerText,
  emptyChangedLedger,
} from "../src/core/changed.ts";
import { sha256 } from "../scripts/lib/files.ts";
import { fetchReturning, fixturePi, fixtureUpstream, ROOT, tempDataDir, writeAuthored, writePiSnapshot } from "./helpers.ts";

const advance = (
  ledger: ReturnType<typeof emptyChangedLedger>,
  models: Record<string, Record<string, unknown>>,
  day: string,
  canonicalize = canonicalUpstreamModel,
) => advanceChangedLedger(ledger, models, day, canonicalize, sha256);

describe("changed ledgers", () => {
  it("checks the committed source ledgers against their snapshots", () => {
    expect(() => checkLedgers(ROOT)).not.toThrow();
  });

  it("rejects a ledger whose hash or date drifts from the snapshot", async () => {
    const hashRoot = tempDataDir();
    const hashData = join(hashRoot, "data");
    await sync({ dataDir: hashData, fetch: fetchReturning(JSON.stringify(fixtureUpstream())) });
    const hashPath = join(hashData, "upstream", "changed.json");
    const hashLedger = JSON.parse(readFileSync(hashPath, "utf8")) as { entries: Record<string, { changed: string; sha256: string }> };
    hashLedger.entries[Object.keys(hashLedger.entries)[0]!]!.sha256 = "0".repeat(16);
    writeFileSync(hashPath, JSON.stringify(hashLedger));
    expect(() => checkLedgers(hashRoot)).toThrow(/ledger hash does not match/);

    const dateRoot = tempDataDir();
    const dateData = join(dateRoot, "data");
    await sync({ dataDir: dateData, fetch: fetchReturning(JSON.stringify(fixtureUpstream())) });
    const datePath = join(dateData, "upstream", "changed.json");
    const dateLedger = JSON.parse(readFileSync(datePath, "utf8")) as { entries: Record<string, { changed: string; sha256: string }> };
    dateLedger.entries[Object.keys(dateLedger.entries)[0]!]!.changed = "2099-12-31";
    writeFileSync(datePath, JSON.stringify(dateLedger));
    expect(() => checkLedgers(dateRoot)).toThrow(/has a date after/);

    // Also validates data/sources/litellm-changed.json when litellm.json is present.
    const litellmRoot = tempDataDir();
    const litellmData = join(litellmRoot, "data");
    await sync({ dataDir: litellmData, fetch: fetchReturning(JSON.stringify(fixtureUpstream())) });
    const sourcesDir = join(litellmData, "sources");
    mkdirSync(sourcesDir, { recursive: true });
    const litellmSnapshot = { "openai/m": { litellm_provider: "openai", mode: "chat" } };
    writeFileSync(join(sourcesDir, "litellm.json"), JSON.stringify(litellmSnapshot));
    writeFileSync(join(sourcesDir, "litellm.meta.json"), JSON.stringify({ fetched_at: "2026-12-18T00:00:00.000Z" }));
    const goodLitellmLedger = advance(emptyChangedLedger(), { openai: { "openai/m": litellmSnapshot["openai/m"] } }, "2026-12-18", canonicalPiModel);
    writeFileSync(join(sourcesDir, "litellm-changed.json"), changedLedgerText(goodLitellmLedger));
    expect(() => checkLedgers(litellmRoot)).not.toThrow();

    goodLitellmLedger.entries["openai/openai/m"]!.sha256 = "0".repeat(16);
    writeFileSync(join(sourcesDir, "litellm-changed.json"), changedLedgerText(goodLitellmLedger));
    expect(() => checkLedgers(litellmRoot)).toThrow(/litellm ledger hash does not match/);

    const futureLitellmLedger = advance(emptyChangedLedger(), { openai: { "openai/m": litellmSnapshot["openai/m"] } }, "2099-12-31", canonicalPiModel);
    writeFileSync(join(sourcesDir, "litellm-changed.json"), changedLedgerText(futureLitellmLedger));
    expect(() => checkLedgers(litellmRoot)).toThrow(/litellm ledger entry .* has a date after/);
  });

  it("canonicalizes models.dev and Pi records with their distinct cost-order rules", () => {
    const one = {
      id: "model",
      options: { z: 1, a: undefined, m: { y: 2, x: 1 } },
      cost: { input: 1, output: 2 },
      list: [{ b: 2, a: 1 }, "second"],
    };
    const reordered = {
      list: [{ a: 1, b: 2 }, "second"],
      cost: { input: 1, output: 2 },
      options: { m: { x: 1, y: 2 }, z: 1 },
      id: "model",
    };
    const costReordered = { ...reordered, cost: { output: 2, input: 1 } };
    const arrayReordered = { ...reordered, list: ["second", { a: 1, b: 2 }] };

    expect(canonicalUpstreamModel(one)).toBe(canonicalUpstreamModel(reordered));
    expect(canonicalUpstreamModel(one)).not.toBe(canonicalUpstreamModel(costReordered));
    expect(canonicalPiModel(one)).toBe(canonicalPiModel(costReordered));
    expect(canonicalPiModel(one)).not.toBe(canonicalPiModel(arrayReordered));
  });

  it("retains removed rows, preserves identical re-additions and advances only changed rows", () => {
    const initialModels = {
      acme: {
        stable: { id: "stable", details: { b: 2, a: 1 } },
        returning: { id: "returning", value: 1 },
      },
      other: { alone: { id: "alone", value: 1 } },
    };
    const first = advance(emptyChangedLedger(), initialModels, "2026-11-13");
    const unchanged = advance(first, {
      acme: {
        stable: { details: { a: 1, b: 2 }, id: "stable" },
        returning: { value: 1, id: "returning" },
      },
      other: { alone: { value: 1, id: "alone" } },
    }, "2026-11-14");
    expect(unchanged).toEqual(first);

    const edited = advance(unchanged, {
      acme: { stable: { id: "stable", details: { a: 2, b: 2 } }, returning: initialModels.acme.returning },
      other: initialModels.other,
    }, "2026-11-15");
    expect(edited.entries["acme/stable"]!.changed).toBe("2026-11-15");
    expect(edited.entries["acme/returning"]!.changed).toBe("2026-11-13");
    expect(edited.entries["other/alone"]!.changed).toBe("2026-11-13");
    expect(edited.providers.acme!.changed).toBe("2026-11-15");
    expect(edited.providers.other!.changed).toBe("2026-11-13");

    const removed = advance(edited, {
      acme: { stable: { id: "stable", details: { a: 2, b: 2 } } },
      other: initialModels.other,
    }, "2026-11-16");
    expect(removed.entries["acme/returning"]!.changed).toBe("2026-11-13");
    expect(removed.providers.acme!.changed).toBe("2026-11-16");

    const restored = advance(removed, {
      acme: { stable: { id: "stable", details: { a: 2, b: 2 } }, returning: initialModels.acme.returning },
      other: initialModels.other,
    }, "2026-11-17");
    expect(restored.entries["acme/returning"]!.changed).toBe("2026-11-13");

    const alteredReaddition = advance(restored, {
      acme: { stable: { id: "stable", details: { a: 2, b: 2 } }, returning: { id: "returning", value: 2 } },
      other: initialModels.other,
    }, "2026-11-18");
    expect(alteredReaddition.entries["acme/returning"]!.changed).toBe("2026-11-18");
  });

  it("writes sorted, one-row-per-line JSON that re-validates as the ledger schema", () => {
    const ledger = advance(emptyChangedLedger(), {
      zeta: { z: { id: "z" } },
      alpha: { b: { id: "b" }, a: { id: "a" } },
    }, "2026-11-13");
    const text = changedLedgerText(ledger);

    expect(ChangedLedger.parse(JSON.parse(text))).toEqual(ledger);
    expect(text).toContain('  "alpha/a": {"changed":"2026-11-13","sha256":');
    expect(text.indexOf('  "alpha/a"')).toBeLessThan(text.indexOf('  "alpha/b"'));
    expect(text.indexOf('  "alpha"')).toBeLessThan(text.indexOf('  "zeta"'));
  });

  it("rejects a present corrupt models.dev ledger instead of silently using the import day", async () => {
    const dataDir = tempDataDir();
    await sync({ dataDir, fetch: fetchReturning(JSON.stringify(fixtureUpstream())) });
    writeAuthored(dataDir);
    writeFileSync(join(dataDir, "upstream", "changed.json"), "{");

    expect(() => publish({ dataDir, rootDir: ROOT })).toThrow();
  });

  it("turns Pi away, but keeps the build usable, when its present ledger is corrupt", async () => {
    const dataDir = tempDataDir();
    await sync({ dataDir, fetch: fetchReturning(JSON.stringify(fixtureUpstream())) });
    writeAuthored(dataDir);
    writePiSnapshot(dataDir, fixturePi());
    writeFileSync(join(dataDir, "pi", "changed.json"), "{");

    const result = publish({ dataDir, rootDir: ROOT });
    expect(result.ok).toBe(true);
    expect(result.meta?.pi.snapshot).toBeNull();
    expect(result.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "pi-snapshot-unreadable" }),
    ]));
  });
});
