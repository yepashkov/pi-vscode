// Runs inside an isolated VS Code extension host. Exercises the bridge over HTTP like Pi does.
const vscode = require("vscode");
const fs = require("fs");
const path = require("path");

const E = process.env.E2E_DIR || "/tmp/vscode-e2e";
const OUT = `${E}/out.txt`;
const WS = `${E}/ws`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = (label, value) =>
  fs.appendFileSync(
    OUT,
    `\n===== ${label}\n${typeof value === "string" ? value : JSON.stringify(value, null, 2)}\n`,
  );

async function waitFor(fn, timeoutMs, label) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const v = await fn();
    if (v) return v;
    await sleep(250);
  }
  throw new Error(`timeout: ${label}`);
}

async function run() {
  fs.writeFileSync(OUT, "");
  try {
    await main();
    out("RESULT", "OK");
  } catch (e) {
    out("RESULT", `FAILED: ${e && e.stack ? e.stack : e}`);
  }
}

async function main() {
  const ext = vscode.extensions.getExtension("ypashkov.pi-vscode");
  out("extension found", !!ext);
  await ext.activate();
  out("activated", ext.isActive);
  const cmds = await vscode.commands.getCommands(true);
  out(
    "commands",
    cmds.filter((c) => c.startsWith("pi-vscode")),
  );

  // Open a file first so Pi starts in its workspace folder.
  const mainUri = vscode.Uri.file(`${WS}/src/main.ts`);
  const doc = await vscode.workspace.openTextDocument(mainUri);
  const editor = await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);

  try {
    fs.unlinkSync(`${E}/pi-env.json`);
  } catch {}
  await vscode.commands.executeCommand("pi-vscode.open");
  const env = await waitFor(
    () =>
      fs.existsSync(`${E}/pi-env.json`) && JSON.parse(fs.readFileSync(`${E}/pi-env.json`, "utf8")),
    15000,
    "fake pi env",
  );
  out("pi env", {
    ...env,
    token: env.token ? "<set>" : undefined,
    args: env.args.map((a) => (a.length > 80 ? a.slice(0, 80) + "…" : a)),
  });

  const rpc = async (method, params = {}) => {
    const res = await fetch(`${env.url}/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-pi-vscode-authorization": env.token },
      body: JSON.stringify({ method, params: { cwd: env.cwd, ...params } }),
    });
    const body = await res.json();
    if (!res.ok) return { error: body.error };
    return body.result;
  };
  const show = async (label, method, params) => {
    const r = await rpc(method, params);
    out(label, r && typeof r.text === "string" ? r.text : r);
    return r;
  };

  // Wait for TS diagnostics.
  await waitFor(() => vscode.languages.getDiagnostics(mainUri).length > 0, 30000, "ts diagnostics");

  // Select line 3 `greet("world")` (0-based line 2).
  await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
  editor.selection = new vscode.Selection(2, 24, 2, 38);
  await sleep(300);

  await show("getStatus", "getStatus");
  await show("getContextSummary #1", "getContextSummary", {});
  const s1 = await rpc("getContextSummary", {});
  await show("getContextSummary #2 (same key -> no text)", "getContextSummary", {
    previousKey: s1.key,
  });

  // Focus the Pi terminal: activeTextEditor becomes undefined; context should still know the file.
  const piTerminal = vscode.window.terminals.find((t) => t.name === "PI Code");
  piTerminal.show(false);
  await sleep(500);
  out(
    "activeTextEditor while terminal focused",
    vscode.window.activeTextEditor
      ? vscode.window.activeTextEditor.document.uri.fsPath
      : "undefined",
  );
  await show("vscode_context", "getContext");
  await show("vscode_diagnostics default", "getDiagnostics", {});
  await show("vscode_diagnostics workspace all", "getDiagnostics", {
    scope: "workspace",
    severity: "all",
  });
  await show("vscode_diagnostics file util.ts", "getDiagnostics", { file: "src/util.ts" });

  // LSP
  await show("lsp references greet (util.ts L1:17)", "lsp", {
    op: "references",
    file: "src/util.ts",
    line: 1,
    character: 17,
  });
  await show("lsp definition from main.ts L3:23", "lsp", {
    op: "definition",
    file: "src/main.ts",
    line: 3,
    character: 25,
  });
  await show("lsp definition defaults to cursor", "lsp", { op: "definition" });
  await show("lsp hover", "lsp", { op: "hover", file: "src/util.ts", line: 1, character: 17 });
  await show("lsp document_symbols", "lsp", { op: "document_symbols", file: "src/util.ts" });
  await show("lsp workspace_symbols", "lsp", { op: "workspace_symbols", query: "greet" });
  await show("lsp bad op", "lsp", { op: "nope", file: "src/util.ts", line: 1 });

  // Reveal
  await show("reveal", "reveal", {
    file: "src/util.ts",
    ranges: [
      { start: { line: 1 }, label: "defined here" },
      { start: { line: 5, character: 14 }, end: { line: 5, character: 16 } },
    ],
  });
  const visible = vscode.window.visibleTextEditors.map(
    (e) =>
      `${path.basename(e.document.fileName)} col${e.viewColumn} sel=${e.selection.start.line + 1}:${e.selection.start.character + 1}-${e.selection.end.line + 1}:${e.selection.end.character + 1}`,
  );
  out("visible editors after reveal", visible);
  out(
    "pi terminal still in a tab",
    vscode.window.tabGroups.all.map(
      (g) =>
        `col${g.viewColumn}: ${g.tabs.map((t) => t.label + (t.isActive ? "*" : "")).join(", ")}`,
    ),
  );

  // Code actions on the missingName error (line 4).
  const ca = await show("code actions list", "codeActions", {
    action: "list",
    file: "src/main.ts",
    range: { start: { line: 4, character: 22 }, end: { line: 4, character: 33 } },
  });

  // Format main.ts line 6 (clean document -> should save).
  await show("format", "format", { file: "src/main.ts" });
  out("main.ts on disk after format", fs.readFileSync(`${WS}/src/main.ts`, "utf8"));
  out("main.ts dirty after format", doc.isDirty);

  // Code action apply: pick a "declare" or first quickfix
  if (ca && ca.details && ca.details.actions && ca.details.actions.length) {
    // Re-list since formatting may have changed positions.
    const ca2 = await rpc("codeActions", {
      action: "list",
      file: "src/main.ts",
      range: { start: { line: 4, character: 22 }, end: { line: 4, character: 33 } },
    });
    out("code actions after format", ca2.text);
    const pick =
      ca2.details.actions.find((a) => /declare|Add missing|local/i.test(a.title)) ||
      ca2.details.actions[0];
    await show(`apply ${pick.id} ${pick.title}`, "codeActions", { action: "apply", id: pick.id });
    out("main.ts on disk after apply", fs.readFileSync(`${WS}/src/main.ts`, "utf8"));
  }

  // Terminal output via shell integration.
  const term = vscode.window.createTerminal({ name: "bash-test", shellPath: "/usr/bin/bash" });
  term.show(true);
  const si = await waitFor(() => term.shellIntegration, 20000, "shell integration");
  const ended = (exec) =>
    new Promise((resolve) => {
      const d = vscode.window.onDidEndTerminalShellExecution((e) => {
        if (e.execution === exec) {
          d.dispose();
          resolve(e.exitCode);
        }
      });
    });
  let exec = si.executeCommand(`python3 -c "print('working...'); 1/0"`);
  out("python exit", await ended(exec));
  exec = si.executeCommand(
    "printf '\\033[32mgreen\\033[0m\\n'; for i in $(seq 1 300); do echo line$i; done",
  );
  out("seq exit", await ended(exec));
  await sleep(500);
  await show(
    "terminal output (default: last failed? none, the seq ran after)",
    "getTerminalOutput",
    {},
  );
  exec = si.executeCommand("ls /nonexistent-dir");
  out("ls exit", await ended(exec));
  await sleep(300);
  await show("terminal output default (last failed)", "getTerminalOutput", { lines: 20 });
  await show("terminal output c1", "getTerminalOutput", { id: "c1" });
  await show("getContextSummary with failed command", "getContextSummary", { previousKey: s1.key });
  exec = si.executeCommand("less /etc/hostname");
  await sleep(1500);
  term.sendText("q", false);
  out("less exit", await Promise.race([ended(exec), sleep(5000).then(() => "timeout")]));
  await show("terminal commands", "getTerminalCommands", {});

  await show("unknown method", "nope", {});
}

module.exports = { run };
