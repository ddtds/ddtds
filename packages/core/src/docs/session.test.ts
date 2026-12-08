import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { adapter } from "../codegen/test-utils.ts";
import { markdown, tempFixture } from "../test-utils.ts";
import { DdtSession } from "./session.ts";

const ROOT = "/repo";

function source(name: string): string {
  return `/**\n * \`\`\`ts run\n * expect(1).toBe(1);\n * \`\`\`\n */\nexport const ${name} = 1;\n`;
}

function docsOf(session: DdtSession, root: string): string[] {
  return Array.from(session.index.docs(), ([doc]) => doc.slice(root.length + 1)).toSorted();
}

function sessionOver(root: string): DdtSession {
  return DdtSession.fromFiles(adapter, { root });
}

/** A session over in-memory docs: `edit` changes what the injected reader returns */
function memorySession(files: Record<string, string> = {}): {
  session: DdtSession;
  edit: (file: string, content: string) => void;
} {
  const contents = new Map(
    Object.entries(files).map(([file, content]) => [join(ROOT, file), content] as const),
  );
  const session = DdtSession.fromSources(adapter, contents, ROOT, (doc) => contents.get(doc));
  return {
    session,
    edit: (file, content) => {
      contents.set(join(ROOT, file), content);
    },
  };
}

describe("DdtSession.fromFiles", () => {
  test("indexes each doc and serves both its doc and fence modules", () => {
    const root = tempFixture({ "guide.md": markdown("expect(1).toBe(1);") });
    const session = sessionOver(root);
    const [fence] = session.index.fences();

    expect(session.index.root).toBe(root);
    expect(session.index.size).toBe(1);
    expect(Array.from(session.index.docs(), ([doc]) => doc)).toEqual([join(root, "guide.md")]);
    expect(session.index.hasDoc(join(root, "guide.md"))).toBe(true);
    expect(session.index.fence(fence!.id)).toBe(fence);
    expect(session.load(session.entry("guide.md")!)?.code).toContain('test("guide.md:1"');
    expect(session.load(fence!.id)?.code).toContain("expect(1).toBe(1);");
    expect(session.load(join(root, "guide.md"))).toBeUndefined();
    expect(session.entry("missing.md")).toBeUndefined();
  });
});

describe("DdtSession.fromFiles source files", () => {
  const files = {
    "src/a.ts": source("a"),
    "src/b.ts": source("b"),
    "dist/a.d.ts": source("built"),
    "node_modules/pkg/index.js": source("dep"),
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
    const { session, edit } = memorySession({ "guide.md": markdown("expect(1).toBe(1);") });
    const [fence] = session.index.fences();

    edit("guide.md", markdown("expect(2).toBe(2);"));
    session.refresh(join(ROOT, "guide.md"));

    expect(session.index.size).toBe(1);
    // the fence id is content-addressed, so the edit produces a new id
    const [after] = session.index.fences();
    expect(after!.id).not.toBe(fence!.id);
    expect(session.load(after!.id)?.code).toContain("expect(2).toBe(2);");
  });

  test("refreshes a doc when the watcher reports a root-relative id", () => {
    const { session, edit } = memorySession({ "guide.md": markdown("expect(1).toBe(1);") });
    edit("guide.md", markdown("expect(2).toBe(2);"));

    session.refresh("guide.md");

    const [updated] = session.index.fences();
    expect(session.load(updated!.id)?.code).toContain("expect(2).toBe(2);");
    expect(Array.from(session.index.docs(), ([doc]) => doc)).toEqual([join(ROOT, "guide.md")]);
  });

  test("picks up a fence that appears in a tracked doc", () => {
    const { session, edit } = memorySession({ "guide.md": "# Guide\n" });
    const path = join(ROOT, "guide.md");
    expect(session.index.size).toBe(0);

    edit("guide.md", markdown("expect(1).toBe(1);"));
    expect(session.entry(path)).toBe(`${path}?ddtds`);
    expect(session.index.size).toBe(1);
  });

  test("does not run a doc it was never given", () => {
    const { session } = memorySession();
    expect(session.entry("guide.md")).toBeUndefined();
  });

  test("forgets a doc whose file is gone, and picks it up again when it returns", () => {
    const path = join(ROOT, "guide.md");
    const first = markdown("expect(1).toBe(1);");
    let source: string | undefined = first;
    const session = DdtSession.fromSources(adapter, new Map([[path, first]]), ROOT, () => source);

    source = undefined;
    session.refresh(path);
    expect(session.index.hasDoc(path)).toBe(false);
    expect(session.index.size).toBe(0);

    source = markdown("expect(2).toBe(2);");
    session.refresh(path);
    expect(session.index.hasDoc(path)).toBe(true);
    expect(session.index.size).toBe(1);
  });

  test("indexes a doc it has not seen yet", () => {
    const { session, edit } = memorySession();
    const path = join(ROOT, "guide.md");
    edit("guide.md", markdown("expect(1).toBe(1);"));

    session.refresh(path);
    expect(session.index.hasDoc(path)).toBe(true);
    const [fence] = session.index.fences();
    expect(session.load(session.entry(path)!)?.code).toContain("test(");
    expect(session.load(fence!.id)?.code).toContain("expect(1).toBe(1);");
  });

  test("leaves anything that is not a doc alone", () => {
    const { session } = memorySession({ "guide.md": markdown("expect(1).toBe(1);") });

    expect(session.index.hasDoc(join(ROOT, "src/index.ts"))).toBe(false);
    session.refresh(join(ROOT, "src/index.ts"));
    expect(session.entry(join(ROOT, "src/index.ts"))).toBeUndefined();
  });

  test("keeps a doc's fences when it is reread unchanged", () => {
    const { session } = memorySession({ "guide.md": markdown("expect(1).toBe(1);") });
    const [before] = session.index.fences();

    session.refresh(join(ROOT, "guide.md"));

    const [after] = session.index.fences();
    expect(after).toBe(before);
  });

  test("replaces a doc's fences when it is reread changed", () => {
    const { session, edit } = memorySession({ "guide.md": markdown("expect(1).toBe(1);") });
    const [before] = session.index.fences();

    edit("guide.md", markdown("expect(2).toBe(2);"));
    session.refresh(join(ROOT, "guide.md"));

    const [after] = session.index.fences();
    expect(after).not.toBe(before);
    expect(session.load(after!.id)?.code).toContain("expect(2).toBe(2);");
  });
});

/** What a session serves for `file`: its test module and every fence module, by id */
function servedFor(session: DdtSession, file: string): unknown {
  const entry = session.entry(file);
  return {
    entry: entry && session.load(entry)?.code,
    fences: Array.from(session.index.fences(), ({ id }) => [id, session.load(id)?.code]),
  };
}

describe("DdtSession edits", () => {
  const passing = "expect(1).toBe(1);";
  const failing = "expect(1).toBe(2);";
  const setup = (n: number): string =>
    `<!-- ddt-setup const n = ${n}; -->\n\n${markdown("expect(n).toBe(1);")}`;
  const undefinedN = markdown('expect(typeof n).toBe("undefined");');

  const edits: [title: string, file: string, versions: string[]][] = [
    [
      "a fence that starts passing, fails, then passes again",
      "guide.md",
      [markdown(passing), markdown(failing), markdown(passing)],
    ],
    [
      "a syntax error that is introduced and then fixed",
      "guide.md",
      [markdown(passing), markdown("const = 1;"), markdown(passing)],
    ],
    [
      "an annotation that changes",
      "guide.md",
      [markdown(failing), markdown(failing, "fail"), markdown(failing, "run")],
    ],
    [
      "prose around a fence that changes",
      "guide.md",
      [`# One\n\n${markdown(passing)}`, `# Two\n\n${markdown(passing)}`],
    ],
    [
      "a second fence that is added",
      "guide.md",
      [markdown(passing), markdown(passing) + markdown(failing)],
    ],
    [
      "one of two fences that is removed",
      "guide.md",
      [markdown(passing) + markdown(failing), markdown(failing)],
    ],
    [
      "a fence that moves down the doc",
      "guide.md",
      [markdown(passing), `# Guide\n\n${markdown(passing)}`],
    ],
    [
      "fences that swap places",
      "guide.md",
      [markdown(passing) + markdown(failing), markdown(failing) + markdown(passing)],
    ],
    ["a setup comment that is edited", "guide.md", [setup(1), setup(2), setup(1)]],
    [
      "a setup comment that is added and removed",
      "guide.md",
      [undefinedN, `<!-- ddt-setup const n = 1; -->\n\n${undefinedN}`, undefinedN],
    ],
    [
      "one of two identical fences that is edited",
      "guide.md",
      [markdown(passing) + markdown(passing), markdown(failing) + markdown(passing)],
    ],
    ["a doc that gains its first fence", "guide.md", ["# Guide\n", markdown(passing)]],
    ["a doc that loses its last fence", "guide.md", [markdown(passing), "# Guide\n"]],
    [
      "a JSDoc example that is edited",
      "src/a.ts",
      [source("a"), source("a").replace("(1)", "(2)")],
    ],
  ];

  test.each(edits)("%s serves what a fresh session would", (_title, file, [first, ...rest]) => {
    const { session, edit } = memorySession({ [file]: first! });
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
    const { session } = memorySession({ "guide.md": markdown("expect(1).toBe(1);") });
    const [fence] = session.index.fences();

    expect(session.resolve(fence!.id)).toBe(fence!.id);
    expect(session.resolve(fence!.id.slice(ROOT.length))).toBe(fence!.id);
    expect(session.resolve("guide.md")).toBeUndefined();
  });
});
