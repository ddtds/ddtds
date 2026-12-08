import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { onTestFinished } from "vitest";
import { ANNOTATIONS } from "./annotations.ts";
import { adapter } from "./codegen/test-utils.ts";
import { planFence, type FenceOutcome } from "./codegen/plan.ts";
import { DdtSession } from "./docs/session.ts";
import { parseCodeFences, type CodeBlock } from "./fences/blocks.ts";
import { isSourceFile } from "./fences/doc-kinds.ts";
import { parseJsDocFences } from "./fences/jsdoc.ts";

export const ROOT = "/repo";
export const GUIDE = "guide.md";
export const PASSING = "expect(1).toBe(1);";
export const FAILING = "expect(1).toBe(2);";
export const SYNTAX_ERROR = "const = 1;";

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

export function blockOf(source: string, path: string = GUIDE): CodeBlock {
  const parse = isSourceFile(path) ? parseJsDocFences : parseCodeFences;
  return only(parse(source, path));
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

/** The tests a runner would get from `files`, by test name */
export function testsOf(files: Record<string, string>): Record<string, Planned> {
  const { session } = memorySession(files);
  return Object.fromEntries(
    Array.from(session.index.fences(), (fence) => [
      fence.block.title ?? `${fence.block.details.file}:${fence.block.line}`,
      planned(planFence(fence)),
    ]),
  );
}
