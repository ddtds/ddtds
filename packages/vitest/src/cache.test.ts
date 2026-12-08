import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { FAILING, fence, fixture, GUIDE, PASSED, PASSING, spawn } from "@ddtds/test-utils";
import { vitest } from "./e2e.ts";
import { vitestVersion } from "./test-utils.ts";

function cacheEntries(cache: string): string[] {
  return readdirSync(cache).toSorted();
}

describe.skipIf(vitestVersion.major < 5)("fs module cache", () => {
  test("reuses generated modules across runs instead of regenerating them", async () => {
    await using cacheDir = fixture({});
    const cache = join(cacheDir.root, ".ddt-cache");
    await using ddt = spawn(vitest({ test: { fsModuleCache: true, fsModuleCachePath: cache } }), {
      [GUIDE]: fence(PASSING),
    });

    expect(await ddt.run()).toEqual({ "guide.md:1": PASSED });
    const cold = cacheEntries(cache);
    expect(cold.length).toBeGreaterThan(0);

    expect(await ddt.run()).toEqual({ "guide.md:1": PASSED });
    expect(cacheEntries(cache)).toEqual(cold);
  });

  test("picks up an edit instead of serving a stale transform", async () => {
    await using cacheDir = fixture({});
    const cache = join(cacheDir.root, ".ddt-cache");
    await using ddt = spawn(vitest({ test: { fsModuleCache: true, fsModuleCachePath: cache } }), {
      [GUIDE]: fence(PASSING),
    });

    expect(await ddt.run()).toEqual({ "guide.md:1": PASSED });
    writeFileSync(join(ddt.root, "guide.md"), fence(FAILING));
    expect(await ddt.run()).toEqual({ "guide.md:1": "AssertionError" });
  });
});
