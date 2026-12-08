import { spawn as launch } from "node:child_process";
import { EventEmitter, once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { ANNOTATIONS, type Lang } from "@ddtds/core/fences";
import * as v from "valibot";
import { frame, type Frame } from "./frames.ts";

export { framesOf, projectFrames, type Frame } from "./frames.ts";

const MARKDOWN_EXTENSION = /\.mdx?$/;
const TRAILING_NEWLINE = /\n$/;

const emptyReport: Report = { outcomes: {}, failures: {} };

/** The outcome of a test that passed */
export const PASSED = "passed";
/** The outcome of a test that failed, when the reason does not matter */
export const FAILED = "failed";

export type Mode = "run" | "watch";

const message = v.strictObject({
  type: v.literal("outcomes"),
  outcomes: v.record(v.string(), v.string()),
  failures: v.record(v.string(), v.array(frame)),
});

export type Report = Omit<v.InferOutput<typeof message>, "type">;
export type Outcomes = Report["outcomes"];
export type Failures = Report["failures"];

const decoded = v.pipe(v.string(), v.parseJson(), message);

export class Lines extends EventEmitter {
  #last: string | undefined;

  public constructor(stream: Readable) {
    super();
    createInterface({ input: stream }).on("line", (line: string) => {
      if (!line) return;
      this.#last = line;
      this.emit("line");
    });
  }

  public get last(): string | undefined {
    return this.#last;
  }
}

export type Watcher = {
  /** The report of the next run, or an error if none arrives in time */
  next(): Promise<Report>;
  /** Forgets reports no one has asked for, so the next one comes from a later run */
  discard(): void;
  close(): Promise<void>;
};

const RERUN_TIMEOUT = 20_000;

/** The reports of a watched runner, in order, for a `Watcher` to hand out one run at a time */
export class ReportQueue {
  readonly #name: string;
  readonly #details: () => string;
  #entries: (Report | Error)[] = [];
  #wake: (() => void) | undefined;

  public constructor(name: string, details: () => string = (): string => "") {
    this.#name = name;
    this.#details = details;
  }

  public push(entry: Report | Error): void {
    this.#entries.push(entry);
    this.#wake?.();
  }

  public discard(): void {
    this.#entries = [];
  }

  public next(): Promise<Report> {
    return new Promise((resolve, reject) => {
      const take = (): void => {
        const entry = this.#entries.shift();
        if (entry === undefined) return;
        clearTimeout(timer);
        this.#wake = undefined;
        if (entry instanceof Error) reject(entry);
        else resolve(entry);
      };
      const timer = setTimeout(() => {
        this.#wake = undefined;
        reject(new Error(`${this.#name} did not rerun${this.#details()}`));
      }, RERUN_TIMEOUT);
      this.#wake = take;
      take();
    });
  }
}

const tsconfig = JSON.stringify({
  compilerOptions: {
    strict: true,
    target: "esnext",
    module: "preserve",
    moduleResolution: "bundler",
    skipLibCheck: true,
  },
});

/** Gives a fixture project TypeScript 6 and, unless it brings one, a strict tsconfig */
export function prepareTypecheck(root: string): void {
  const config = join(root, "tsconfig.json");
  if (!existsSync(config)) writeFileSync(config, tsconfig);
  const typescript = dirname(createRequire(import.meta.url).resolve("typescript6/package.json"));
  mkdirSync(join(root, "node_modules"), { recursive: true });
  symlinkSync(typescript, join(root, "node_modules/typescript"));
}

export type Runner = {
  name: string;
  prepare?(root: string): void;
  run(root: string, docs: string[]): Promise<Report>;
  watch?(root: string, docs: string[]): Promise<Watcher>;
};

export type Session = AsyncDisposable & {
  root: string;
  readonly failures: Failures;
  run(): Promise<Outcomes>;
  watch(): Promise<Outcomes>;
  edit(file: string, content: string): Promise<Outcomes>;
  /** Deletes a doc. Neither watcher reruns for a deletion, so follow with `run` or `edit` */
  remove(file: string): Promise<void>;
};

type Command = (docs: string[], mode: Mode) => readonly [string, ...string[]];

export function fence(code: string, info: string = ANNOTATIONS.RUN, lang: Lang = "ts"): string {
  return `\`\`\`${lang} ${info}\n${code}\n\`\`\`\n\n`;
}

export function encode(outcomes: Outcomes, failures: Failures): string {
  return `${JSON.stringify({ type: "outcomes", outcomes, failures })}\n`;
}

// Every case starts a fresh node process, so a shared compile cache skips recompiling
// ddtds each time. Node never prunes the cache and workers can be killed before exit
// hooks run, so drop one that has gone unused for a while rather than keep it forever.
const compileCache = join(tmpdir(), "ddtds-compile-cache");
const CACHE_IDLE_LIMIT = 60 * 60 * 1000;
if (!existsSync(compileCache) || statSync(compileCache).mtimeMs < Date.now() - CACHE_IDLE_LIMIT) {
  rmSync(compileCache, { recursive: true, force: true });
  mkdirSync(compileCache, { recursive: true });
}

function environment(env?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {
    ...process.env,
    NO_COLOR: "1",
    FORCE_COLOR: "0",
    NODE_COMPILE_CACHE: compileCache,
    ...env,
  };
  for (const [key, value] of Object.entries(result)) {
    if (value === undefined) delete result[key];
  }
  return result;
}

function reportOf(stdout: Lines): Report {
  const { outcomes, failures } = v.parse(decoded, stdout.last);
  return { outcomes, failures };
}

type Exit = { code: number | null; signal: NodeJS.Signals | null };

function capture(stream: Readable): () => string {
  let text = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => {
    text = (text + chunk).slice(-8_000);
  });
  return () => text;
}

function details(stderr: string): string {
  const text = stderr.trim();
  return text ? `\nstderr:\n${text}` : "";
}

function reportFor(name: string, stdout: Lines, exit: Exit, stderr: string): Report {
  if (stdout.last === undefined) {
    const status = exit.signal ? `was killed by ${exit.signal}` : `exited with code ${exit.code}`;
    throw new Error(`${name} ${status} without reporting outcomes${details(stderr)}`);
  }

  let report: Report;
  try {
    report = reportOf(stdout);
  } catch (error) {
    throw new Error(`${name} wrote an unreadable report: ${stdout.last}${details(stderr)}`, {
      cause: error,
    });
  }

  if (exit.signal) throw new Error(`${name} was killed by ${exit.signal}${details(stderr)}`);
  if (exit.code === null) throw new Error(`${name} exited without a code${details(stderr)}`);
  const failures = Object.values(report.outcomes).filter((outcome) => outcome !== PASSED);
  if (exit.code === 0 && failures.length > 0) {
    throw new Error(
      `${name} exited 0 after ${failures.length} failing outcome(s)${details(stderr)}`,
    );
  }
  if (exit.code !== 0 && failures.length === 0) {
    throw new Error(`${name} exited ${exit.code} with no failing outcomes${details(stderr)}`);
  }
  return report;
}

function watcher(
  name: string,
  command: Command,
  env: NodeJS.ProcessEnv | undefined,
  root: string,
  docs: string[],
): Watcher {
  const [bin, ...args] = command(docs, "watch");
  const child = launch(bin, args, {
    cwd: root,
    env: environment(env),
    stdio: ["ignore", "pipe", "pipe"],
  });
  const stdout = new Lines(child.stdout);
  const stderr = capture(child.stderr);

  const exited = (): boolean => child.exitCode !== null || child.signalCode !== null;
  const queue = new ReportQueue(name, () => details(stderr()));
  stdout.on("line", () => {
    try {
      queue.push(reportOf(stdout));
    } catch (error) {
      queue.push(
        new Error(`${name} wrote an unreadable report: ${stdout.last}${details(stderr())}`, {
          cause: error,
        }),
      );
    }
  });

  return {
    next: () => queue.next(),
    discard: () => queue.discard(),
    async close(): Promise<void> {
      if (exited()) return;
      child.kill("SIGTERM");
      await Promise.race([once(child, "exit"), delay(2_000)]);
      if (!exited()) child.kill("SIGKILL");
    },
  };
}

async function execute(
  name: string,
  command: Command,
  env: NodeJS.ProcessEnv | undefined,
  root: string,
  docs: string[],
): Promise<Report> {
  const [bin, ...args] = command(docs, "run");
  const child = launch(bin, args, {
    cwd: root,
    env: environment(env),
    stdio: ["ignore", "pipe", "pipe"],
  });
  const stdout = new Lines(child.stdout);
  const stderr = capture(child.stderr);
  await once(child, "close");
  return reportFor(name, stdout, { code: child.exitCode, signal: child.signalCode }, stderr());
}

export function cli(spec: {
  name: string;
  env?: NodeJS.ProcessEnv;
  prepare?(root: string): void;
  command: Command;
}): Runner {
  return {
    name: spec.name,
    prepare: (root: string): void => spec.prepare?.(root),
    run: (root, docs) => execute(spec.name, spec.command, spec.env, root, docs),
    watch: async (root, docs) => watcher(spec.name, spec.command, spec.env, root, docs),
  };
}

function create(files: Record<string, string>): string {
  const root = mkdtempSync(join(import.meta.dirname, "../.fixture-"));
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), content);
  }
  return root;
}

export function fixture(files: Record<string, string>): AsyncDisposable & { root: string } {
  const root = create(files);
  return {
    root,
    async [Symbol.asyncDispose](): Promise<void> {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/** Where a doc's markdown lives: a markdown file or a JSDoc comment */
export type Kind = {
  /** Runner file for a markdown file */
  file(markdown: string): string;
  content(markdown: string): string;
  /** Reported id for a fence on `line` of a markdown file */
  id(markdown: string, line: number): string;
  /** Reported location of `line` and `column` of a markdown file */
  frame(markdown: string, line: number, column: number): Frame;
};

export const markdown: Kind = {
  file: (name) => name,
  content: (text) => text,
  id: (name, line) => `${name}:${line}`,
  frame: (name, line, column) => ({ file: name, line, column }),
};

/** JSDoc indented by `indent` in a `.extension` file followed by `code`, which CommonJS files need to change */
export function jsdocIn(extension: string, code = "export {};", indent = ""): Kind {
  const file = (name: string): string => name.replace(MARKDOWN_EXTENSION, `.${extension}`);
  const opening = [`${indent}/**`];
  const prefix = `${indent} * `;
  return {
    file,
    content(text): string {
      const lines = text
        .replace(TRAILING_NEWLINE, "")
        .split("\n")
        .map((line) => (line === "" ? prefix.trimEnd() : `${prefix}${line}`));
      return [...opening, ...lines, `${indent} */`, code, ""].join("\n");
    },
    id: (name, line) => `${file(name)}:${line + opening.length}`,
    frame: (name, line, column) => ({
      file: file(name),
      line: line + opening.length,
      column: column + prefix.length,
    }),
  };
}

export const jsdoc: Kind = jsdocIn("ts");

const isMarkdown = (file: string): boolean => MARKDOWN_EXTENSION.test(file);

/**
 * Project from `files` plus a session to run or watch it. `kind` places markdown files, which the
 * session still names as markdown. `docs` go to the runner, defaulting to the markdown files
 */
export function spawn(
  runner: Runner,
  files: Record<string, string>,
  { kind = markdown, docs }: { kind?: Kind; docs?: string[] } = {},
): Session {
  const placed = (file: string, text: string): [string, string] =>
    isMarkdown(file) ? [kind.file(file), kind.content(text)] : [file, text];
  const root = create(Object.fromEntries(Object.entries(files).map(([f, t]) => placed(f, t))));
  let handed =
    docs ??
    Object.keys(files)
      .filter(isMarkdown)
      .map((file) => kind.file(file));
  runner.prepare?.(root);
  let watching: Watcher | undefined;

  let latest: Report = emptyReport;
  const recorded = async (report: Promise<Report>): Promise<Outcomes> => {
    latest = await report;
    return latest.outcomes;
  };
  const rerun = (): Promise<Outcomes> =>
    recorded(watching ? watching.next() : runner.run(root, handed));

  const session: Session = {
    root,
    get failures(): Failures {
      return latest.failures;
    },
    run: () => recorded(runner.run(root, handed)),
    async watch(): Promise<Outcomes> {
      watching = await runner.watch?.(root, handed);
      return rerun();
    },
    async edit(file: string, content: string): Promise<Outcomes> {
      const [path, text] = placed(file, content);
      // A plain write truncates, then writes, and a watcher can rerun on the empty file in
      // between. Renaming a finished file over the doc is one change a rerun sees whole.
      // Reports from before the change belong to earlier runs, so they are dropped.
      const target = join(root, path);
      const staged = join(dirname(target), `.${basename(target)}.ddt-edit`);
      watching?.discard();
      writeFileSync(staged, text);
      renameSync(staged, target);
      return rerun();
    },
    async remove(file: string): Promise<void> {
      const [path] = placed(file, "");
      unlinkSync(join(root, path));
      handed = handed.filter((doc) => doc !== path);
    },
    async [Symbol.asyncDispose](): Promise<void> {
      await watching?.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
  return session;
}
