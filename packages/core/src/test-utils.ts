import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { onTestFinished } from "vitest";
import { ANNOTATIONS } from "./annotations.ts";
import { adapter } from "./codegen/test-utils.ts";
import { DdtSession } from "./docs/session.ts";
import type { Lang } from "./languages.ts";

/** Where in-memory sessions place their docs */
export const ROOT = "/repo";
/** A doc's name, when the name does not matter */
export const GUIDE = "guide.md";
/** Fence code that passes when run */
export const PASSING = "expect(1).toBe(1);";
/** Fence code that fails when run */
export const FAILING = "expect(1).toBe(2);";
/** Fence code that does not parse */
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

export function markdown(code: string, info: string = ANNOTATIONS.RUN, lang: Lang = "ts"): string {
  return `\`\`\`${lang} ${info}\n${code}\n\`\`\`\n`;
}

/** A source file with `text`, such as a `markdown` fence, in a JSDoc comment above `declaration` */
export function jsdoc(text: string, declaration = "export {};"): string {
  const lines = text
    .trimEnd()
    .split("\n")
    .map((line) => (line === "" ? " *" : ` * ${line}`));
  return ["/**", ...lines, " */", declaration, ""].join("\n");
}

/** The one item of `items`, failing the test when there are none or several */
export function only<T>(items: Iterable<T>): T {
  const all = [...items];
  const [item] = all;
  if (all.length !== 1 || item === undefined) {
    throw new Error(`expected exactly one item, got ${all.length}`);
  }
  return item;
}

/** `value`, failing the test when it is `undefined` */
export function defined<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("expected a value, got undefined");
  return value;
}

/** A session over in-memory docs under `ROOT`: `edit` changes what its reader returns */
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
