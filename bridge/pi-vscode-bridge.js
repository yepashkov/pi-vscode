import path from "node:path";

export default function (pi) {
  const bridgeUrl = process.env.PI_VSCODE_BRIDGE_URL;
  const bridgeToken = process.env.PI_VSCODE_BRIDGE_TOKEN;

  if (!bridgeUrl || !bridgeToken) return;

  const MAX_RESULT_BYTES = 50 * 1024;
  const MAX_RESULT_LINES = 2000;
  const STATUS_ID = "pi-vscode";
  const STATUS_REFRESH_MS = 1500;
  const MAX_STATUS_PATH_LENGTH = 48;
  let statusTimer;
  let statusRefreshInFlight = false;
  let statusGeneration = 0;
  let lastStatusKey;

  // Tools declared to the model. Resuming a session restores the tool set saved in its transcript,
  // which may predate these tools (e.g. a session started in a plain terminal), so they are added
  // back explicitly on session start, tree navigation, and before each run.
  const DIRECT_TOOLS = [
    "vscode_context",
    "vscode_diagnostics",
    "vscode_reveal",
    "vscode_terminal_output",
  ];

  // Added to the system prompt as its own `<vscode>` section (see before_agent_start). A section
  // leaves Pi's other prompt inputs alone; `--append-system-prompt` would replace APPEND_SYSTEM.md.
  const PROMPT_SECTION = [
    [
      "You are running inside VS Code with a live editor bridge. Lines and columns in bridge input and output are 1-based.",
      "A user message may be followed by a hidden `[VS Code]` context line: the active file, the selection or cursor and how long ago it was made, diagnostic counts, and sometimes the selected text or the last failed terminal command. Use it to resolve what the user means by 'this', 'here' or 'that error' before calling tools.",
    ].join(" "),
    [
      "Bridge tools:",
      "`vscode_context` for open editors, workspace folders and the exact selection;",
      "`vscode_diagnostics` for IDE errors and warnings (check it after edits instead of running a separate type checker);",
      "`vscode_reveal` to open a file and highlight ranges when showing the user code;",
      "`vscode_terminal_output` for recent commands and output from the user's VS Code terminals.",
    ].join(" "),
    'LSP operations are codemode-only tools in the `vscode` namespace: `vscode_lsp` (definition, type_definition, implementation, declaration, references, hover, document_symbols, workspace_symbols), `vscode_code_actions` (list/apply quick fixes) and `vscode_format`. Call them from a `codemode` script, e.g. `await tools.vscode_lsp({ op: "references", file, line, character })`.',
  ].join("\n\n");

  // Automatic context: the last injected editor key and failed terminal command id.
  let lastContextKey;
  let lastCommandId;

  const callBridge = async (method, params = {}) => {
    const response = await fetch(`${bridgeUrl}/rpc`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-pi-vscode-authorization": bridgeToken,
      },
      body: JSON.stringify({ method, params: { cwd: process.cwd(), ...params } }),
    });

    const payload = await response.json().catch(() => undefined);
    if (!response.ok) {
      const message = payload?.error || `Bridge request failed with status ${response.status}`;
      throw new Error(message);
    }
    return payload?.result;
  };

  const truncateText = (text) => {
    const lines = text.split("\n");
    let output =
      lines.length > MAX_RESULT_LINES ? lines.slice(0, MAX_RESULT_LINES).join("\n") : text;
    if (Buffer.byteLength(output, "utf8") > MAX_RESULT_BYTES) {
      const buffer = Buffer.from(output, "utf8");
      output = buffer.subarray(0, MAX_RESULT_BYTES).toString("utf8");
    }
    return output;
  };

  const textResult = (result) => {
    const text = typeof result?.text === "string" ? result.text : JSON.stringify(result ?? null);
    const truncated = truncateText(text);
    return {
      content: [
        {
          type: "text",
          text:
            truncated === text
              ? text
              : `${truncated}\n… (output cut at ${MAX_RESULT_BYTES / 1024} KB; narrow the request)`,
        },
      ],
      details: result?.details,
    };
  };

  const workspaceRelativePath = (filePath, workspaceFolders = []) => {
    if (!filePath) return "";
    const roots = [
      ...workspaceFolders.map((folder) => folder?.filePath).filter(Boolean),
      process.cwd(),
    ];

    let best = filePath;
    for (const root of roots) {
      const relative = path.relative(root, filePath);
      if (!relative || (!relative.startsWith("..") && !path.isAbsolute(relative))) {
        if (!relative) return path.basename(filePath);
        if (relative.length < best.length) best = relative;
      }
    }
    return best;
  };

  const shortenPath = (filePath) => {
    if (filePath.length <= MAX_STATUS_PATH_LENGTH) return filePath;
    const parts = filePath.split(/[\\/]+/).filter(Boolean);
    if (parts.length <= 2) return `…${filePath.slice(-(MAX_STATUS_PATH_LENGTH - 1))}`;
    const shortened = `…/${parts.slice(-2).join("/")}`;
    if (shortened.length <= MAX_STATUS_PATH_LENGTH) return shortened;
    return `…${shortened.slice(-(MAX_STATUS_PATH_LENGTH - 1))}`;
  };

  const formatSelectionStatus = (selection) => {
    if (!selection) return "no selection";
    const startLine = selection.start.line + 1;
    const startCharacter = selection.start.character + 1;
    const endLine = selection.end.line + 1;
    const endCharacter = selection.end.character + 1;
    if (selection.isEmpty) return `Ln ${startLine}, Col ${startCharacter}`;

    const selectedCharacters = selection.selectedCharacterCount ?? selection.text?.length;
    if (startLine === endLine) {
      const size = selectedCharacters === undefined ? "" : ` ${selectedCharacters} chars`;
      return `sel${size} @ ${startLine}:${startCharacter}-${endCharacter}`;
    }
    return `sel ${selection.selectedLineCount ?? endLine - startLine + 1} lines @ ${startLine}-${endLine}`;
  };

  const diagnosticsStatus = (counts) => {
    const parts = [];
    if (counts.errors) parts.push(`E${counts.errors}`);
    if (counts.warnings) parts.push(`W${counts.warnings}`);
    if (counts.infos) parts.push(`I${counts.infos}`);
    if (counts.hints) parts.push(`H${counts.hints}`);
    return parts.length > 0 ? parts.join(" ") : "✓";
  };

  const formatStatus = (status, ctx) => {
    const theme = ctx.ui.theme;
    const prefix = theme.fg("accent", "VS Code");
    const activeEditor = status?.activeEditor;
    if (!activeEditor?.filePath) return `${prefix}: ${theme.fg("dim", "no active editor")}`;

    const relativePath = shortenPath(
      workspaceRelativePath(activeEditor.filePath, status.workspaceFolders),
    );
    const dirty = activeEditor.isDirty ? theme.fg("warning", "● ") : "";
    const language = activeEditor.languageId ? ` • ${activeEditor.languageId}` : "";
    const selectionText = formatSelectionStatus(status.selection);
    const diagnosticCounts = status.diagnostics ?? { errors: 0, warnings: 0, infos: 0, hints: 0 };
    const issueText = diagnosticsStatus(diagnosticCounts);
    const coloredIssues =
      diagnosticCounts.errors > 0
        ? theme.fg("error", issueText)
        : diagnosticCounts.warnings > 0
          ? theme.fg("warning", issueText)
          : theme.fg("success", issueText);

    return `${prefix}: ${dirty}${relativePath} • ${selectionText}${language} • ${coloredIssues}`;
  };

  const setStatus = (ctx, statusKey, statusText) => {
    if (!ctx?.hasUI) return;
    if (statusKey === lastStatusKey) return;
    lastStatusKey = statusKey;
    ctx.ui.setStatus(STATUS_ID, statusText);
  };

  const refreshStatus = async (ctx, generation = statusGeneration) => {
    if (!ctx?.hasUI || generation !== statusGeneration || statusRefreshInFlight) return;
    statusRefreshInFlight = true;
    try {
      const status = await callBridge("getStatus");
      if (generation !== statusGeneration) return;
      const statusText = formatStatus(status, ctx);
      setStatus(ctx, statusText, statusText);
    } catch (error) {
      if (generation !== statusGeneration) return;
      const message = error instanceof Error ? error.message : String(error);
      const statusText = `${ctx.ui.theme.fg("accent", "VS Code")}: ${ctx.ui.theme.fg(
        "warning",
        `bridge unavailable (${message})`,
      )}`;
      setStatus(ctx, `error:${message}`, statusText);
    } finally {
      statusRefreshInFlight = false;
    }
  };

  const stopStatusUpdates = (ctx) => {
    if (statusTimer) {
      clearInterval(statusTimer);
      statusTimer = undefined;
    }
    statusGeneration++;
    lastStatusKey = undefined;
    if (ctx?.hasUI) ctx.ui.setStatus(STATUS_ID, undefined);
  };

  const startStatusUpdates = (ctx) => {
    if (!ctx?.hasUI) return;
    stopStatusUpdates(ctx);
    const generation = statusGeneration;
    void refreshStatus(ctx, generation);
    statusTimer = setInterval(() => {
      void refreshStatus(ctx, generation);
    }, STATUS_REFRESH_MS);
  };

  const reportTerminalSession = async (ctx) => {
    const terminalId = process.env.PI_VSCODE_TERMINAL_ID;
    if (!terminalId) return;
    const sessionFile = ctx?.sessionManager?.getSessionFile?.();
    if (!sessionFile) return;
    try {
      await callBridge("reportTerminalSession", { terminalId, sessionFile });
    } catch {}
  };

  const ensureDirectTools = () => {
    try {
      const active = pi.getActiveTools();
      const missing = DIRECT_TOOLS.filter((name) => !active.includes(name));
      if (missing.length > 0) pi.setActiveTools([...active, ...missing]);
    } catch {}
  };

  pi.on("session_start", async (_event, ctx) => {
    ensureDirectTools();
    lastContextKey = undefined;
    lastCommandId = undefined;
    startStatusUpdates(ctx);
    await reportTerminalSession(ctx);
  });

  pi.on("session_tree", async () => {
    ensureDirectTools();
  });

  pi.on("before_agent_start", async (event) => {
    ensureDirectTools();
    (event.systemPromptOptions.sections ??= {}).vscode = PROMPT_SECTION;
    if (event.messageType !== "user") return;
    try {
      const summary = await callBridge("getContextSummary", {
        previousKey: lastContextKey,
        previousCommandId: lastCommandId,
      });
      if (!summary?.enabled) return;
      lastContextKey = summary.key;
      lastCommandId = summary.commandId;
      if (!summary.text) return;
      return {
        message: {
          customType: "vscode-context",
          content: summary.text,
          display: false,
        },
      };
    } catch {
      return;
    }
  });

  pi.on("input", async (_event, ctx) => {
    void refreshStatus(ctx);
  });

  pi.on("agent_end", async (_event, ctx) => {
    void refreshStatus(ctx);
  });

  pi.on("session_shutdown", async (_event, ctx) => {
    stopStatusUpdates(ctx);
  });

  // -------------------------------------------------------------------------
  // Tools
  // -------------------------------------------------------------------------

  // Lines and columns are 1-based everywhere (stated in the system prompt and namespace).
  const point = {
    type: "object",
    properties: { line: { type: "number" }, character: { type: "number" } },
    required: ["line"],
    additionalProperties: false,
  };
  const range = {
    type: "object",
    description: "1-based; end defaults to the end of the start line",
    properties: { start: point, end: point },
    required: ["start"],
    additionalProperties: false,
  };
  const file = { type: "string", description: "Workspace-relative or absolute path" };
  const line = { type: "number", description: "1-based" };

  const READ_ONLY = { readOnlyHint: true, openWorldHint: false };

  const rpcTool = ({ rpcMethod, ...definition }) => ({
    ...definition,
    execute: async (_toolCallId, params) => textResult(await callBridge(rpcMethod, params ?? {})),
  });

  const VSCODE_NAMESPACE = {
    name: "vscode",
    description:
      "Live VS Code language features (LSP) for workspace files. Lines and columns are 1-based; file, line and character default to the active file and cursor. Right after VS Code starts, the language server may still be loading and return partial results; repeat the call if they look incomplete.",
  };

  const tools = [
    rpcTool({
      name: "vscode_context",
      label: "VS Code Context",
      description:
        "Workspace folders, active file, exact selection (with text) or cursor, and open editors with unsaved flags and error/warning counts.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      annotations: READ_ONLY,
      rpcMethod: "getContext",
    }),
    rpcTool({
      name: "vscode_diagnostics",
      label: "VS Code Diagnostics",
      description:
        "IDE diagnostics (type, lint, LSP) grouped by file. Defaults to the active file, errors and warnings.",
      parameters: {
        type: "object",
        properties: {
          file: { ...file, description: "Only this file (overrides scope)" },
          scope: { type: "string", enum: ["active", "open", "workspace"] },
          severity: {
            type: "string",
            enum: ["error", "warning", "all"],
            description: "Minimum severity: error, warning (errors+warnings, default), all",
          },
        },
        additionalProperties: false,
      },
      annotations: READ_ONLY,
      rpcMethod: "getDiagnostics",
    }),
    rpcTool({
      name: "vscode_reveal",
      label: "VS Code Reveal",
      description:
        "Show the user code: open a file in VS Code, select the first range and highlight all ranges (optional labels).",
      parameters: {
        type: "object",
        properties: {
          file,
          ranges: {
            type: "array",
            items: {
              ...range,
              properties: { ...range.properties, label: { type: "string" } },
            },
          },
        },
        required: ["file"],
        additionalProperties: false,
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      rpcMethod: "reveal",
    }),
    rpcTool({
      name: "vscode_terminal_output",
      label: "VS Code Terminal Output",
      description:
        "Recent commands from the user's VS Code shell terminals (exit codes), plus the output of one: by id, else the last failed command, else the latest.",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string", description: "Command id, e.g. c3" },
          lines: {
            type: "number",
            description: "Output lines from the end (default 100, max 200)",
          },
        },
        additionalProperties: false,
      },
      annotations: READ_ONLY,
      rpcMethod: "getTerminalOutput",
    }),
    rpcTool({
      name: "vscode_lsp",
      label: "VS Code LSP",
      description:
        "Language server queries: definition, type_definition, implementation, declaration, references, hover (at file/line/character), document_symbols (file), workspace_symbols (query).",
      parameters: {
        type: "object",
        properties: {
          op: {
            type: "string",
            enum: [
              "definition",
              "type_definition",
              "implementation",
              "declaration",
              "references",
              "hover",
              "document_symbols",
              "workspace_symbols",
            ],
          },
          file,
          line,
          character: line,
          query: { type: "string", description: "For workspace_symbols" },
        },
        required: ["op"],
        additionalProperties: false,
      },
      exposure: "codemode",
      namespace: VSCODE_NAMESPACE,
      annotations: READ_ONLY,
      rpcMethod: "lsp",
    }),
    rpcTool({
      name: "vscode_code_actions",
      label: "VS Code Code Actions",
      description:
        'Quick fixes and refactorings. action "list" returns ids for a file range (default: the selection); action "apply" runs one by id. Edited files that had no unsaved changes are saved.',
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "apply"] },
          file,
          range,
          id: { type: "string", description: 'Code action id from "list"' },
        },
        required: ["action"],
        additionalProperties: false,
      },
      exposure: "codemode",
      namespace: VSCODE_NAMESPACE,
      executionMode: "sequential",
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
      rpcMethod: "codeActions",
    }),
    rpcTool({
      name: "vscode_format",
      label: "VS Code Format",
      description:
        "Format a file (or a range) with the VS Code formatter and apply the edits. Saves the file if it had no unsaved changes.",
      parameters: {
        type: "object",
        properties: { file, range },
        required: ["file"],
        additionalProperties: false,
      },
      exposure: "codemode",
      namespace: VSCODE_NAMESPACE,
      executionMode: "sequential",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      rpcMethod: "format",
    }),
  ];

  for (const toolDefinition of tools) pi.registerTool(toolDefinition);
}
