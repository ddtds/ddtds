import { describe, expect, test } from "vitest";
import { ANNOTATIONS } from "../annotations.ts";
import { planFence, type FenceOutcome } from "./plan.ts";
import { DdtCompileError } from "../fences/compile-error.ts";
import { compileErrorOf, fence, SYNTAX_ERROR } from "../test-utils.ts";

/** Plans a fence whose parse fails with `cause` behind the compile error */
function planFailingWith(cause: unknown): FenceOutcome {
  const error = new DdtCompileError(compileErrorOf(fence(SYNTAX_ERROR).block).details, { cause });
  return planFence(fence("1;"), (): never => {
    throw error;
  });
}

describe("planFence: run fences", () => {
  test("reports the runtime names the fence imports bind, not type-only ones", () => {
    const outcome = planFence(
      fence('import a, { b as c, type D } from "x";\nimport * as ns from "y";\nimport "z";'),
    );
    if (outcome.tag !== "run") throw new Error("expected a run outcome");
    expect(outcome.importedNames).toEqual(["a", "c", "ns"]);
  });

  test("splits imports from the body", () => {
    const outcome = planFence(fence("import { a } from './a';\na();"));
    expect(outcome).toMatchObject({ tag: "run", shouldFail: false });
    if (outcome.tag !== "run") throw new Error("expected a run outcome");
    expect(outcome.imports.map(String)).toEqual(["import { a } from './a';"]);
    expect(outcome.body.map(String)).toEqual(["a();"]);
  });

  test("fail annotation marks the fence as expected to throw", () => {
    expect(planFence(fence("throw new Error();", ANNOTATIONS.FAIL))).toMatchObject({
      tag: "run",
      shouldFail: true,
    });
  });
});

describe("planFence: compile_fail fences", () => {
  test("code that compiles is missing its compile error, reported at the fence", () => {
    expect(planFence(fence("1;", ANNOTATIONS.COMPILE_FAIL, { line: 7 }))).toEqual({
      tag: "missingCompileError",
      fileName: "/repo/docs/t.md",
      position: { line: 7, column: 1 },
    });
  });

  test("a parse error is the expected failure", () => {
    expect(planFence(fence(SYNTAX_ERROR, ANNOTATIONS.COMPILE_FAIL))).toEqual({ tag: "emptyPass" });
  });
});

describe("planFence: compile errors", () => {
  test("a parse error in a run fence is a compile error with the parser's details", () => {
    const outcome = planFence(fence(SYNTAX_ERROR));
    expect(outcome).toMatchObject({
      tag: "compileError",
      fileName: "/repo/docs/t.md",
      details: { phase: "parse" },
      cause: undefined,
    });
  });

  test("an Error cause keeps its name, message, code, and stack", () => {
    const cause = Object.assign(new TypeError("crashed"), { code: "E_CRASH" });
    expect(planFailingWith(cause)).toMatchObject({
      tag: "compileError",
      cause: { name: "TypeError", message: "crashed", code: "E_CRASH", stack: cause.stack },
    });
    expect(planFailingWith(new Error("crashed"))).toMatchObject({
      cause: { name: "Error", message: "crashed", code: undefined },
    });
  });

  test("a non-Error cause is inspected so it serializes", () => {
    expect(planFailingWith("boom")).toMatchObject({
      tag: "compileError",
      cause: { name: "UnknownCause", message: "'boom'" },
    });
  });

  test("errors that are not compile errors are rethrown", () => {
    const f = fence("1;");
    expect(() =>
      planFence(f, () => {
        throw new RangeError("not ours");
      }),
    ).toThrow(RangeError);
  });
});

describe("planFence: type errors", () => {
  const { details } = compileErrorOf(fence(SYNTAX_ERROR).block);
  const typeError = new DdtCompileError({ ...details, phase: "typecheck" });

  test("a type error in a run fence is a compile error", () => {
    expect(planFence(fence("1;"), undefined, typeError)).toMatchObject({
      tag: "compileError",
      details: { phase: "typecheck" },
    });
  });

  test("a type error is the expected failure of a compile_fail fence", () => {
    expect(planFence(fence("1;", ANNOTATIONS.COMPILE_FAIL), undefined, typeError)).toEqual({
      tag: "emptyPass",
    });
  });

  test("a parser crash is not the expected failure of a compile_fail fence", () => {
    const crash = new DdtCompileError({ ...details, phase: "parser-crash" });
    const crashing = (): never => {
      throw crash;
    };
    expect(planFence(fence("1;", ANNOTATIONS.COMPILE_FAIL), crashing)).toMatchObject({
      tag: "compileError",
      details: { phase: "parser-crash" },
    });
  });
});
