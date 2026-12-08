import { describe, expect, test } from "vitest";
import { ANNOTATIONS } from "../annotations.ts";
import {
  FAILING,
  GUIDE,
  PASSING,
  SYNTAX_ERROR,
  markdown,
  memorySession,
  testsOf,
  type Planned,
} from "../test-utils.ts";

/** Doc parts, one blank line apart */
const doc = (...parts: string[]): string => parts.join("\n");
const THROWING = 'throw new Error("boom");';
const MISSING_IMPORT = 'import { x } from "missing-package";\nx;';

/** The second fence of `doc(markdown(…), markdown(…))` starts on this line */
const SECOND = `${GUIDE}:5`;

describe("which fences become tests", () => {
  const cases: [title: string, source: string, expected: Record<string, Planned>][] = [
    ["a run fence", markdown(PASSING), { [`${GUIDE}:1`]: "runs" }],
    ["a js fence", markdown(PASSING, ANNOTATIONS.RUN, "js"), { [`${GUIDE}:1`]: "runs" }],
    [
      "a typescript fence",
      markdown(PASSING, ANNOTATIONS.RUN, "typescript"),
      { [`${GUIDE}:1`]: "runs" },
    ],
    ["a fence in an unknown language", markdown(PASSING, ANNOTATIONS.RUN, "python"), {}],
    [
      "a fence without an annotation",
      doc(markdown(FAILING, ""), markdown(PASSING)),
      { [SECOND]: "runs" },
    ],
    [
      "a skipped fence",
      doc(markdown(FAILING, ANNOTATIONS.SKIP), markdown(PASSING)),
      { [SECOND]: "runs" },
    ],
    [
      "a fence with an unknown annotation",
      doc(markdown(FAILING, "bogus"), markdown(PASSING)),
      { [SECOND]: "runs" },
    ],
    [
      "a fence with two annotations",
      doc(markdown(FAILING, "run fail"), markdown(PASSING)),
      { [SECOND]: "runs" },
    ],
    [
      "a fence with only other tools' words",
      doc(markdown(FAILING, "title=hi"), markdown(PASSING)),
      { [SECOND]: "runs" },
    ],
    [
      "a fence with other tools' words",
      markdown(PASSING, 'twoslash title="a run" {1} run'),
      { "a run": "runs" },
    ],
    [
      "fences titled as their tests",
      doc(markdown(PASSING, 'title="adds numbers" run'), markdown(PASSING, "title=two run")),
      { "adds numbers": "runs", two: "runs" },
    ],
    [
      "a fence in a blockquote",
      `> \`\`\`ts run\n> ${PASSING}\n> \`\`\`\n`,
      { [`${GUIDE}:1`]: "runs" },
    ],
    ["a fence in tildes", `~~~ts run\n${PASSING}\n~~~\n`, { [`${GUIDE}:1`]: "runs" }],
    [
      "a fence in a list",
      `- item\n\n  \`\`\`ts run\n  ${PASSING}\n  \`\`\`\n`,
      { [`${GUIDE}:3`]: "runs" },
    ],
    [
      "a fence after an unclosed html tag",
      `<div\n\n${markdown(PASSING)}`,
      { [`${GUIDE}:3`]: "runs" },
    ],
    [
      "an unclosed fence, which takes the rest of the doc as code",
      `\`\`\`ts run\n${PASSING}\n\n## Next section\n`,
      { [`${GUIDE}:1`]: "fails to compile" },
    ],
  ];

  test.each(cases)("%s", (_title, source, expected) => {
    expect(testsOf({ [GUIDE]: source })).toEqual(expected);
  });
});

describe("what each annotation makes of a fence", () => {
  const cases: [title: string, code: string, info: string, expected: Planned][] = [
    ["a run fence that does not parse", SYNTAX_ERROR, ANNOTATIONS.RUN, "fails to compile"],
    [
      "a type error, which only typecheck catches",
      'const n: number = "a";',
      ANNOTATIONS.RUN,
      "runs",
    ],
    ["a fail fence", THROWING, ANNOTATIONS.FAIL, "expects a throw"],
    ["a fail fence with other tools' words", THROWING, "title=hi {1} fail", "expects a throw"],
    [
      "a compile_fail fence that compiles",
      PASSING,
      ANNOTATIONS.COMPILE_FAIL,
      "misses its compile error",
    ],
    [
      "a compile_fail fence that does not parse",
      SYNTAX_ERROR,
      ANNOTATIONS.COMPILE_FAIL,
      "passes without running",
    ],
    [
      "a compile_only fence that would throw",
      THROWING,
      ANNOTATIONS.COMPILE_ONLY,
      "passes without running",
    ],
    [
      "a compile_only fence that would never end",
      "while (true) {}",
      ANNOTATIONS.COMPILE_ONLY,
      "passes without running",
    ],
    // only typecheck resolves imports, since loading them would run them
    [
      "a compile_only fence with a missing import",
      MISSING_IMPORT,
      ANNOTATIONS.COMPILE_ONLY,
      "passes without running",
    ],
    [
      "a compile_only fence that does not parse",
      SYNTAX_ERROR,
      ANNOTATIONS.COMPILE_ONLY,
      "fails to compile",
    ],
  ];

  test.each(cases)("%s", (_title, code, info, expected) => {
    expect(Object.values(testsOf({ [GUIDE]: markdown(code, info) }))).toEqual([expected]);
  });
});

describe("which comments of a source file hold fences", () => {
  const fenceLines = ["```ts run", PASSING, "```"];
  const cases: [title: string, source: string, expected: Record<string, Planned>][] = [
    [
      "a JSDoc comment",
      `/**\n${fenceLines.map((line) => ` * ${line}`).join("\n")}\n */\n`,
      { "src/a.ts:2": "runs" },
    ],
    ["a plain block comment", `/*\n${fenceLines.join("\n")}\n*/\n`, {}],
    ["line comments", `${fenceLines.map((line) => `// ${line}`).join("\n")}\n`, {}],
  ];

  test.each(cases)("%s", (_title, source, expected) => {
    expect(testsOf({ "src/a.ts": source })).toEqual(expected);
  });
});

test("docs whose paths flatten alike still get their own fence modules", () => {
  // `_` and the path separator are escaped, so none of these names collide
  const docs = ["a/b.md", "a_sb.md", "ab.md"];
  const { session } = memorySession(
    Object.fromEntries(docs.map((name) => [name, markdown(PASSING)])),
  );
  expect(session.index.size).toBe(docs.length);
});
