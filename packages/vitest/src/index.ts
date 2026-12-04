import { join, relative } from "node:path";
import type { Plugin, ViteUserConfig } from "vitest/config";
import type { TestProject } from "vitest/node";
import { DdtSession, type SessionOptions } from "@ddtds/core";
import type { DdtOptions, DocsOptions } from "@ddtds/core/config";
import { getLogger } from "@logtape/logtape";
import { defaultGlobals, vitestAdapter } from "./adapter.ts";
import { configureLogging, createViteSink } from "./logging.ts";

export { defaultGlobals, vitestImports } from "./adapter.ts";
export { defaultDocsExclude, defaultDocsInclude } from "@ddtds/core/config";
export { typedImports, type StaticImport } from "@ddtds/core/config";

const logger = getLogger(["ddtds", "vitest"]);

const WATCH_TRIGGER = /\.(?:mdx?|[cm]?[jt]sx?)$/;

export type DdtPluginOptions = DocsOptions & DdtOptions & SessionOptions;

export function ddtPlugin({
  logLevel,
  globals = defaultGlobals,
  ...docs
}: DdtPluginOptions = {}): Plugin {
  const vite = createViteSink();
  configureLogging(vite, logLevel);
  let project: TestProject | undefined;
  const adapter = vitestAdapter(globals);
  let session = DdtSession.fromSources(adapter, new Map(), process.cwd());
  const docFiles = (): string[] => Array.from(session.index.docs(), ([doc]) => doc);

  return {
    name: "vite-plugin-ddtds",
    enforce: "pre",
    config(config): ViteUserConfig {
      const root = config.test?.root ?? config.root ?? process.cwd();
      session = DdtSession.fromFiles(adapter, { ...docs, root });
      const included = new Set(docFiles());
      return {
        test: {
          watchTriggerPatterns: [
            {
              pattern: WATCH_TRIGGER,
              testsToRun(file: string): string[] | undefined {
                if (!project || included.has(file) || !session.entry(file)) return undefined;
                included.add(file);
                project.config.include.push(
                  relative(project.config.dir || project.config.root, file),
                );
                return project.matchesTestGlob(file) ? [file] : undefined;
              },
            },
          ],
        },
      };
    },
    configureVitest(context): void {
      project = context.project;
      const { config } = context.project;
      config.include = [...config.include, ...docFiles()];
      config.exclude = [...config.exclude, join(session.root, "__ddtds__", "**")];
    },
    configResolved(config): void {
      vite.attach(config.logger);
      logger.info("Total: {size} tests", { size: session.index.size });
    },
    watchChange(id): void {
      session.refresh(id);
    },
    resolveId(
      source,
      importer,
      resolveOptions,
    ): string | undefined | Promise<{ id: string } | null> {
      // Vite resolves top-level requests, like test files, from the root's index.html
      if (!importer || importer === join(session.root, "index.html")) {
        const entry = session.entry(source);
        if (entry !== undefined) return entry;
      }
      // a cached doc module imports fences by root-relative urls
      const fence = session.resolve(source);
      if (fence !== undefined) return fence;
      if (!importer || !session.isEntry(importer)) return undefined;
      const fromRoot = join(session.root, "package.json");
      return this.resolve(source, fromRoot, { ...resolveOptions, skipSelf: true });
    },
    load(id): ReturnType<DdtSession["load"]> {
      const fence = session.index.fence(id);
      if (fence) this.addWatchFile(fence.doc);
      return session.load(id);
    },
  };
}
