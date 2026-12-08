import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { onTestFinished } from "vitest";
import { ANNOTATIONS, type Annotation } from "./annotations.ts";
import type { TestAdapter } from "./codegen/adapter.ts";
import { planFence, type FenceOutcome } from "./codegen/plan.ts";
import { typedImports } from "./config.ts";
import { DocIndex, type Fence } from "./docs/docs.ts";
import { DdtSession } from "./docs/session.ts";
import { parseCodeFences, type CodeBlock } from "./fences/blocks.ts";
import { DdtCompileError, type Position } from "./fences/compile-error.ts";
import { isSourceFile } from "./fences/doc-kinds.ts";
import { parseJsDocFences } from "./fences/jsdoc.ts";
import { splitImportsAndBlock, type ParseableBlock, type PreparedBlock } from "./fences/parse.ts";
import type { Lang } from "./languages.ts";

export const ROOT = "/repo";
export const PASSING = "expect(1).toBe(1);";
export const FAILING = "expect(1).toBe(2);";
export const SYNTAX_ERROR = "const = 1;";

const testImports = typedImports<Record<string, unknown>>("test");
const expectImports = typedImports<Record<string, unknown>>("expect");

// these are unit tests and don't need to resolve
export const adapter: TestAdapter = {
  runtime: "@ddtds/test/runtime",
  testImport: testImports("test"),
  fenceImports: [expectImports("expect")],
  module: "esm",
};

/** Writes `files` under a temporary directory, removed when the test finishes. */
export function tempFixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "ddtds-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), content);
  }
  return root;
}

export function markdown(
  code: string,
  info: string = ANNOTATIONS.RUN,
  lang: string = "ts",
): string {
  return `\`\`\`${lang} ${info}\n${code}\n\`\`\`\n`;
}

export function jsdoc(text: string, declaration = "export {};"): string {
  const lines = text
    .trimEnd()
    .split("\n")
    .map((line) => (line === "" ? " *" : ` * ${line}`));
  return ["/**", ...lines, " */", declaration, ""].join("\n");
}

export function only<T>(items: Iterable<T>): T {
  const all = [...items];
  const [item] = all;
  if (all.length !== 1 || item === undefined) {
    throw new Error(`expected exactly one item, got ${all.length}`);
  }
  return item;
}

export function defined<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("expected a value, got undefined");
  return value;
}

export function memorySession(files: Record<string, string> = {}): {
  session: DdtSession;
  edit: (file: string, content: string) => void;
} {
  const contents = new Map(
    Object.entries(files).map(([file, content]) => [join(ROOT, file), content] as const),
  );
  const session = DdtSession.fromSources(adapter, contents, ROOT, (doc) => contents.get(doc));
  return {
    session,
    edit: (file, content): void => {
      contents.set(join(ROOT, file), content);
    },
  };
}

export function blockOf(source: string, path: string = "guide.md"): CodeBlock {
  const parse = isSourceFile(path) ? parseJsDocFences : parseCodeFences;
  return only(parse(source, path));
}

/** Where `text` first appears in the block's code, as a position in its doc */
export function positionOf(block: CodeBlock, text: string): Position {
  const offset = block.code.indexOf(text);
  if (offset === -1) throw new Error(`${JSON.stringify(text)} is not in the block`);
  return block.positionAt(offset);
}

/** The one fence an index finds in `t.md`, with its code starting on the line after `line` */
export function fence(
  code: string,
  annotation: Annotation = ANNOTATIONS.RUN,
  { lang = "ts", line = 3 }: { lang?: Lang; line?: number } = {},
): Fence {
  const doc = "/repo/docs/t.md";
  const source = "\n".repeat(line - 1) + markdown(code, annotation, lang);
  const index = DocIndex.fromSources(new Map([[doc, source]]), {
    root: "/repo/docs",
    moduleDir: "/repo/__doctests__",
  });
  return only(index.fences());
}

export function compileErrorOf(block: ParseableBlock): DdtCompileError {
  try {
    splitImportsAndBlock(block);
  } catch (error) {
    if (error instanceof DdtCompileError) return error;
    throw error;
  }
  throw new Error("expected a compile error");
}

/** A fence whose parse fails with `cause` behind the compile error */
export function failingWithCause(
  f: Fence,
  cause: unknown,
): { fence: Fence; split: (block: ParseableBlock) => PreparedBlock } {
  const { details } = compileErrorOf(blockOf(markdown(SYNTAX_ERROR)));
  const error = new DdtCompileError(details, { cause });
  return {
    fence: f,
    split: (): never => {
      throw error;
    },
  };
}

/** What a fence's test does, decided before anything runs */
export type Planned =
  | "runs"
  | "expects a throw"
  | "fails to compile"
  | "misses its compile error"
  | "passes without running";

const NOT_RUN = {
  compileError: "fails to compile",
  missingCompileError: "misses its compile error",
  emptyPass: "passes without running",
} as const satisfies Record<Exclude<FenceOutcome["tag"], "run">, Planned>;

function planned(outcome: FenceOutcome): Planned {
  if (outcome.tag === "run") return outcome.shouldFail ? "expects a throw" : "runs";
  return NOT_RUN[outcome.tag];
}

/** The tests a runner would get from one doc, by the line of each fence, or by title for a titled fence */
export function testsOf(
  source: string,
  path: string = "guide.md",
): Record<number | string, Planned> {
  const { session } = memorySession({ [path]: source });
  return Object.fromEntries(
    Array.from(session.index.fences(), (fence) => [
      fence.block.title ?? fence.block.line,
      planned(planFence(fence)),
    ]),
  );
}
