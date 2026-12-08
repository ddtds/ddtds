import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  adapter,
  defined,
  FAILING,
  jsdoc,
  markdown,
  memorySession,
  only,
  PASSING,
  ROOT,
  tempFixture,
} from "../test-utils.ts";
import { DdtSession } from "./session.ts";

const EDITED = "expect(2).toBe(2);";
const GUIDE_PATH = join(ROOT, "guide.md");
const NO_FENCES = "# Guide\n";
const DOCUMENTED = jsdoc(markdown(PASSING));

function docsOf(session: DdtSession, root: string): string[] {
  return Array.from(session.index.docs(), ([doc]) => doc.slice(root.length + 1)).toSorted();
}

function sessionOver(root: string): DdtSession {
  return DdtSession.fromFiles(adapter, { root });
}

function guideOnDisk(): { root: string; session: DdtSession } {
  const root = tempFixture({ "guide.md": markdown(PASSING) });
  return { root, session: sessionOver(root) };
}

describe("DdtSession.fromFiles", () => {
  test("indexes each doc under the root", () => {
    const { root, session } = guideOnDisk();

    expect(session.index.root).toBe(root);
    expect(docsOf(session, root)).toEqual(["guide.md"]);
  });

  test("serves a doc's test module and its fence module", () => {
    const { session } = guideOnDisk();
    const fence = only(session.index.fences());

    expect(session.load(defined(session.entry("guide.md")))?.code).toContain(`test("guide.md:1"`);
    expect(session.load(fence.id)?.code).toContain(PASSING);
  });

  test("serves nothing for the doc file itself or a missing doc", () => {
    const { root, session } = guideOnDisk();

    expect(session.load(join(root, "guide.md"))).toBeUndefined();
    expect(session.entry("missing.md")).toBeUndefined();
  });
});

describe("DdtSession.open", () => {
  test("serves any doc it is asked about, and nothing else", () => {
    const root = tempFixture({ "guide.md": markdown(PASSING), "notes.json": markdown(PASSING) });
    const session = DdtSession.open(adapter, root);

    const entry = defined(session.entry("guide.md"));
    expect(session.isEntry(entry)).toBe(true);
    expect(session.isEntry(join(root, "guide.md"))).toBe(false);
    expect(session.entry("notes.json")).toBeUndefined();
  });
});

describe("DdtSession.fromFiles source files", () => {
  const files = {
    "src/a.ts": DOCUMENTED,
    "src/b.ts": DOCUMENTED,
    "dist/a.d.ts": DOCUMENTED,
    "node_modules/pkg/index.js": DOCUMENTED,
  };

  test("scans source files by default, skipping dependencies and build output", () => {
    const root = tempFixture(files);
    expect(docsOf(sessionOver(root), root)).toEqual(["src/a.ts", "src/b.ts"]);
  });

  test("scans only the given include", () => {
    const root = tempFixture(files);
    const session = DdtSession.fromFiles(adapter, { root, include: ["src/a.ts"] });
    expect(docsOf(session, root)).toEqual(["src/a.ts"]);
  });
});

describe("DdtSession.refresh", () => {
  test("re-reads a doc and picks up the edit", () => {
    const { session, edit } = memorySession({ "guide.md": markdown(PASSING) });
    const before = only(session.index.fences());

    edit("guide.md", markdown(EDITED));
    session.refresh(GUIDE_PATH);

    // the fence id is content-addressed, so the edit produces a new id
    const after = only(session.index.fences());
    expect(after.id).not.toBe(before.id);
    expect(session.load(after.id)?.code).toContain(EDITED);
  });

  test("refreshes a doc when the watcher reports a root-relative id", () => {
    const { session, edit } = memorySession({ "guide.md": markdown(PASSING) });
    edit("guide.md", markdown(EDITED));

    session.refresh("guide.md");

    expect(session.load(only(session.index.fences()).id)?.code).toContain(EDITED);
    expect(docsOf(session, ROOT)).toEqual(["guide.md"]);
  });

  test("picks up a fence that appears in a tracked doc", () => {
    const { session, edit } = memorySession({ "guide.md": NO_FENCES });
    expect(session.index.size).toBe(0);

    edit("guide.md", markdown(PASSING));
    expect(session.entry(GUIDE_PATH)).toBe(`${GUIDE_PATH}?ddtds`);
    expect(session.index.size).toBe(1);
  });

  test("does not run a doc it was never given", () => {
    const { session } = memorySession();
    expect(session.entry("guide.md")).toBeUndefined();
  });

  test("forgets a doc whose file is gone, and picks it up again when it returns", () => {
    const first = markdown(PASSING);
    let current: string | undefined = first;
    const session = DdtSession.fromSources(
      adapter,
      new Map([[GUIDE_PATH, first]]),
      ROOT,
      () => current,
    );

    current = undefined;
    session.refresh(GUIDE_PATH);
    expect(session.index.hasDoc(GUIDE_PATH)).toBe(false);
    expect(session.index.size).toBe(0);

    current = markdown(EDITED);
    session.refresh(GUIDE_PATH);
    expect(session.index.hasDoc(GUIDE_PATH)).toBe(true);
    expect(session.index.size).toBe(1);
  });

  test("indexes a doc it has not seen yet", () => {
    const { session, edit } = memorySession();
    edit("guide.md", markdown(PASSING));

    session.refresh(GUIDE_PATH);
    expect(session.index.hasDoc(GUIDE_PATH)).toBe(true);
    expect(session.load(defined(session.entry(GUIDE_PATH)))?.code).toContain("test(");
    expect(session.load(only(session.index.fences()).id)?.code).toContain(PASSING);
  });

  test("leaves anything that is not a doc alone", () => {
    const { session } = memorySession({ "guide.md": markdown(PASSING) });
    const notADoc = join(ROOT, "src/index.ts");

    expect(session.index.hasDoc(notADoc)).toBe(false);
    session.refresh(notADoc);
    expect(session.entry(notADoc)).toBeUndefined();
  });

  test("leaves a source file it was not given alone, even with fences", () => {
    const { session, edit } = memorySession({ "guide.md": markdown(PASSING) });
    const source = join(ROOT, "src/a.ts");
    edit("src/a.ts", DOCUMENTED);

    session.refresh(source);
    expect(session.index.hasDoc(source)).toBe(false);
    expect(session.entry(source)).toBeUndefined();
  });

  test("keeps a doc's fences when it is reread unchanged", () => {
    const { session } = memorySession({ "guide.md": markdown(PASSING) });
    const before = only(session.index.fences());

    session.refresh(GUIDE_PATH);

    expect(only(session.index.fences())).toBe(before);
  });

  test("replaces a doc's fences when it is reread changed", () => {
    const { session, edit } = memorySession({ "guide.md": markdown(PASSING) });
    const before = only(session.index.fences());

    edit("guide.md", markdown(EDITED));
    session.refresh(GUIDE_PATH);

    const after = only(session.index.fences());
    expect(after).not.toBe(before);
    expect(session.load(after.id)?.code).toContain(EDITED);
  });
});

type Served = {
  entry: string | undefined;
  fences: [id: string, code: string | undefined][];
};

function servedFor(session: DdtSession, file: string): Served {
  const entry = session.entry(file);
  return {
    entry: entry === undefined ? undefined : session.load(entry)?.code,
    fences: Array.from(session.index.fences(), ({ id }) => [id, session.load(id)?.code]),
  };
}

describe("DdtSession edits", () => {
  const passing = markdown(PASSING);
  const failing = markdown(FAILING);

  // A fence id hashes its line, annotation, setup and code, so any change to those is a new id.
  // One case per way the set of ids can change is enough
  const edits: [title: string, file: string, versions: [string, ...string[]]][] = [
    ["a fence whose code changes and changes back", "guide.md", [passing, failing, passing]],
    ["a fence that is added and removed", "guide.md", [passing, passing + failing, passing]],
    ["a doc that gains and loses its only fence", "guide.md", [NO_FENCES, passing, NO_FENCES]],
    ["a JSDoc example that changes", "src/a.ts", [DOCUMENTED, jsdoc(markdown(EDITED))]],
  ];

  test.each(edits)("%s serves what a fresh session would", (_title, file, [first, ...rest]) => {
    const { session, edit } = memorySession({ [file]: first });
    for (const next of rest) {
      edit(file, next);
      session.refresh(join(ROOT, file));
      expect(servedFor(session, file)).toEqual(
        servedFor(memorySession({ [file]: next }).session, file),
      );
    }
  });
});

describe("DdtSession.resolve", () => {
  test("resolves absolute and root-relative fence ids", () => {
    const { session } = memorySession({ "guide.md": markdown(PASSING) });
    const { id } = only(session.index.fences());

    expect(session.resolve(id)).toBe(id);
    expect(session.resolve(id.slice(ROOT.length))).toBe(id);
    expect(session.resolve("guide.md")).toBeUndefined();
  });
});
