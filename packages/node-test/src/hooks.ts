import { readFileSync } from "node:fs";
import {
  findPackageJSON,
  setSourceMapsSupport,
  type LoadFnOutput,
  type RegisterHooksOptions,
  type ResolveFnOutput,
} from "node:module";
import { extname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DdtSession, type SessionOptions } from "@ddtds/core";
import type { ModuleSystem } from "@ddtds/core/codegen";
import type { DdtOptions, StaticImport } from "@ddtds/core/config";
import { configureLogging } from "@ddtds/core/log";
import { getConsoleSink, getLogger, getTextFormatter } from "@logtape/logtape";
import { nodeTestAdapter } from "./adapter.ts";

// works with both built and source
const runtimeUrl = new URL(`./runtime${extname(import.meta.filename)}`, import.meta.url).href;

const formatter = getTextFormatter({
  value: "bare",
  format: ({ level, message }) => `ddtds ${level}: ${message}`,
});
const sink = getConsoleSink({ formatter });

const logger = getLogger(["ddtds", "hooks"]);

export type HookOptions = DdtOptions &
  SessionOptions & {
    module?: ModuleSystem;
    globals?: readonly StaticImport[];
  };

export function ddtHooks(root: string, options: HookOptions = {}): RegisterHooksOptions {
  setSourceMapsSupport(true);
  configureLogging(sink, options.logLevel);
  const adapter = nodeTestAdapter(defaultModule(root, options), options.globals);
  const session = DdtSession.open(adapter, root, options);

  return {
    resolve(specifier, context, next): ResolveFnOutput {
      // load ddtds runtime
      if (specifier === adapter.runtime) return { url: runtimeUrl, shortCircuit: true };
      // node's entry file runs as its doc module
      if (context.parentURL === undefined) {
        const entry = session.entry(fileURLToPath(new URL(specifier, pathToFileURL(root + "/"))));
        if (entry !== undefined) return { url: fileUrl(entry), shortCircuit: true };
      }
      const fence = session.resolve(specifier);
      if (fence === undefined) return next(specifier, context);
      return { url: fileUrl(fence), shortCircuit: true };
    },
    load(url, context, next): LoadFnOutput {
      const parsed = URL.parse(url);
      if (parsed?.protocol !== "file:") return next(url, context);
      const id = fileURLToPath(parsed) + parsed.search;
      const module = session.load(id);
      if (!module) return next(url, context);

      const commonjs = module.module === "cjs" && !session.isEntry(id);
      return {
        format: commonjs ? "commonjs-typescript" : "module-typescript",
        source: `${module.code}\n//# sourceMappingURL=${module.map.toUrl()}`,
        shortCircuit: true,
      };
    },
  };
}

function defaultModule(root: string, options: HookOptions): ModuleSystem {
  const [module, from]: [ModuleSystem, string] = options.module
    ? [options.module, "the module option"]
    : [moduleSystem(root), "the nearest package.json type"];
  logger.debug("default module system is {module} from {from}", { module, from });
  return module;
}

/** Node reads `type` from the closest package.json to pick CommonJS or ESM */
function moduleSystem(root: string): ModuleSystem {
  const path = findPackageJSON(pathToFileURL(root + "/").href);
  if (path === undefined || !path.endsWith("package.json")) return "esm";
  const pkg: unknown = JSON.parse(readFileSync(path, "utf8"));
  const commonjs =
    typeof pkg === "object" && pkg !== null && "type" in pkg && pkg.type === "commonjs";
  return commonjs ? "cjs" : "esm";
}

function fileUrl(id: string): string {
  const [path = id, query] = id.split("?");
  const url = pathToFileURL(path);
  if (query !== undefined) url.search = query;
  return url.href;
}
