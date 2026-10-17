import { describe, expect, it } from "vitest";
import {
  buildContextSummary,
  type DiagnosticItem,
  formatDiagnostics,
  formatLocations,
  formatRange,
  groupByFile,
  relativizePath,
  selectionLineCount,
  truncateBytes,
  truncateList,
} from "../src/bridge/format.ts";

describe("relativizePath", () => {
  const one = [{ name: "proj", path: "/home/u/proj" }];
  const two = [
    { name: "api", path: "/home/u/api" },
    { name: "web", path: "/home/u/web" },
  ];

  it("is relative to the single workspace folder", () => {
    expect(relativizePath("/home/u/proj/src/a.ts", one)).toBe("src/a.ts");
  });

  it("keeps absolute paths outside the workspace", () => {
    expect(relativizePath("/etc/hosts", one)).toBe("/etc/hosts");
    expect(relativizePath("/home/u/project-other/a.ts", one)).toBe("/home/u/project-other/a.ts");
  });

  it("prefixes the folder name with several folders", () => {
    expect(relativizePath("/home/u/web/src/app.tsx", two)).toBe("web/src/app.tsx");
    expect(relativizePath("/home/u/api/main.py", two)).toBe("api/main.py");
  });

  it("prefers the deepest containing folder", () => {
    const nested = [
      { name: "root", path: "/r" },
      { name: "pkg", path: "/r/packages/pkg" },
    ];
    expect(relativizePath("/r/packages/pkg/index.ts", nested)).toBe("pkg/index.ts");
  });

  it("handles windows paths", () => {
    expect(
      relativizePath("C:\\work\\proj\\src\\a.ts", [{ name: "proj", path: "C:\\work\\proj" }]),
    ).toBe("src/a.ts");
  });
});

describe("formatRange", () => {
  it("formats points, single-line and multi-line ranges", () => {
    const p = (line: number, character: number) => ({ line, character });
    expect(formatRange({ start: p(3, 4), end: p(3, 4) })).toBe("L3:4");
    expect(formatRange({ start: p(3, 4), end: p(3, 9) })).toBe("L3:4-9");
    expect(formatRange({ start: p(3, 4), end: p(5, 1) })).toBe("L3:4-L5:1");
  });
});

describe("truncation", () => {
  it("truncateList reports omitted items", () => {
    expect(truncateList([1, 2, 3, 4], 2)).toEqual({ items: [1, 2], omitted: 2 });
    expect(truncateList([1], 2)).toEqual({ items: [1], omitted: 0 });
  });

  it("truncateBytes adds a note only when cutting", () => {
    expect(truncateBytes("short", 100)).toBe("short");
    const cut = truncateBytes("x".repeat(50), 10);
    expect(cut.startsWith("x".repeat(10))).toBe(true);
    expect(cut).toContain("+40 bytes cut");
  });
});

describe("groupByFile", () => {
  it("groups items under file headers in first-seen order", () => {
    expect(
      groupByFile([
        { path: "b.ts", line: "L1:1 one" },
        { path: "a.ts", line: "L2:1 two" },
        { path: "b.ts", line: "L3:1 three" },
      ]),
    ).toEqual(["b.ts", "  L1:1 one", "  L3:1 three", "a.ts", "  L2:1 two"]);
  });
});

describe("formatDiagnostics", () => {
  const diag = (
    path: string,
    line: number,
    severity: DiagnosticItem["severity"],
  ): DiagnosticItem => ({
    path,
    line,
    character: 5,
    severity,
    message: `problem\n  on line ${line}`,
    source: "ts",
    code: "2304",
  });

  it("renders a header, grouped one-line items and source/code", () => {
    const text = formatDiagnostics([diag("a.ts", 12, "error"), diag("a.ts", 20, "warning")], {
      scopeLabel: "active file a.ts",
    });
    expect(text).toBe(
      [
        "1 error, 1 warning in 1 file (active file a.ts)",
        "a.ts",
        "  L12:5 error problem on line 12 (ts 2304)",
        "  L20:5 warning problem on line 20 (ts 2304)",
      ].join("\n"),
    );
  });

  it("reports cut-off results", () => {
    const items = Array.from({ length: 5 }, (_, i) => diag("a.ts", i + 1, "error"));
    const text = formatDiagnostics(items, { scopeLabel: "workspace", limit: 2 });
    expect(text.split("\n").at(-1)).toBe("+3 more (narrow with file or severity)");
    expect(text.split("\n")[0]).toBe("5 errors in 1 file (workspace)");
  });

  it("says when nothing matched", () => {
    expect(formatDiagnostics([], { scopeLabel: "workspace" })).toBe(
      "No matching diagnostics (workspace).",
    );
  });
});

describe("formatLocations", () => {
  it("includes previews, subject and a +N more footer based on total", () => {
    const text = formatLocations(
      [
        { path: "a.ts", line: 1, character: 7, preview: "  const foo = 1;" },
        { path: "b.ts", line: 4, character: 2, preview: "foo();" },
      ],
      { noun: "reference", limit: 75, total: 5, subject: "`foo` at a.ts L1:7" },
    );
    expect(text).toBe(
      [
        "5 references for `foo` at a.ts L1:7",
        "a.ts",
        "  L1:7 const foo = 1;",
        "b.ts",
        "  L4:2 foo();",
        "+3 more",
      ].join("\n"),
    );
  });

  it("handles no results", () => {
    expect(formatLocations([], { noun: "definition", limit: 10, subject: "x" })).toBe(
      "No definitions found for x.",
    );
  });
});

describe("buildContextSummary", () => {
  const base = {
    path: "agent.py",
    isDirty: false,
    counts: { error: 2, warning: 0 },
  };

  it("renders the one-line summary with selection text", () => {
    const summary = buildContextSummary({
      activeFile: {
        ...base,
        selection: {
          start: { line: 11, character: 1 },
          end: { line: 11, character: 13 },
          isEmpty: false,
          text: "x = foo(bar)",
          languageId: "python",
          ageMs: 12_000,
        },
      },
    });
    expect(summary.editorLine).toBe(
      "[VS Code] active: agent.py · selection L11 (1 line, 12s ago) · 2 errors, 0 warnings",
    );
    expect(summary.selectionBlock).toBe("```python\nx = foo(bar)\n```");
  });

  it("renders a cursor and unsaved marker, without a selection block", () => {
    const summary = buildContextSummary({
      activeFile: {
        ...base,
        isDirty: true,
        selection: {
          start: { line: 3, character: 5 },
          end: { line: 3, character: 5 },
          isEmpty: true,
          text: "",
          languageId: "python",
          ageMs: 61_000,
        },
      },
    });
    expect(summary.editorLine).toBe(
      "[VS Code] active: agent.py (unsaved) · cursor L3:5 (1m ago) · 2 errors, 0 warnings",
    );
    expect(summary.selectionBlock).toBeUndefined();
  });

  it("omits large selections but keeps the range", () => {
    const text = Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n");
    const summary = buildContextSummary({
      activeFile: {
        ...base,
        selection: {
          start: { line: 1, character: 1 },
          end: { line: 31, character: 1 },
          isEmpty: false,
          text,
          languageId: "python",
        },
      },
    });
    expect(summary.editorLine).toContain("selection L1-30 (30 lines)");
    expect(summary.selectionBlock).toBeUndefined();
  });

  it("keeps the key stable when only the age changes", () => {
    const make = (ageMs: number) =>
      buildContextSummary({
        activeFile: {
          ...base,
          selection: {
            start: { line: 3, character: 5 },
            end: { line: 3, character: 5 },
            isEmpty: true,
            text: "",
            languageId: "python",
            ageMs,
          },
        },
      }).key;
    expect(make(1000)).toBe(make(90_000));
  });

  it("adds the last failed terminal command", () => {
    const summary = buildContextSummary({
      failedCommand: { id: "c3", commandLine: 'uv run python -c "1/0"', exitCode: 1, ageMs: 5000 },
    });
    expect(summary.commandLine).toBe(
      '[VS Code] last failed terminal command [c3] (exit 1, 5s ago): uv run python -c "1/0" — vscode_terminal_output shows its output',
    );
  });

  it("stays short without selection text", () => {
    const summary = buildContextSummary({
      activeFile: {
        ...base,
        path: "forte-coding-drill/agent.py",
        selection: {
          start: { line: 11, character: 1 },
          end: { line: 11, character: 13 },
          isEmpty: false,
          text: "x".repeat(5000),
          languageId: "python",
          ageMs: 12_000,
        },
      },
    });
    // ~4 characters per token; the plan's budget is ~60 tokens.
    expect(summary.editorLine.length).toBeLessThan(240);
  });
});

describe("selectionLineCount", () => {
  it("ignores a trailing line touched only at column 1", () => {
    const sel = (sl: number, sc: number, el: number, ec: number) => ({
      start: { line: sl, character: sc },
      end: { line: el, character: ec },
      isEmpty: false,
      text: "",
      languageId: "",
    });
    expect(selectionLineCount(sel(1, 1, 3, 1))).toBe(2);
    expect(selectionLineCount(sel(1, 1, 3, 4))).toBe(3);
    expect(selectionLineCount(sel(5, 2, 5, 9))).toBe(1);
  });
});
