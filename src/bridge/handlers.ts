import * as vscode from "vscode";
import {
  buildContextSummary,
  type ContextSummaryInput,
  describeSelection,
  type DiagnosticItem,
  fenced,
  formatAge,
  formatCounts,
  formatDiagnostics,
  formatLocations,
  formatRange,
  LIMITS,
  moreLine,
  plural,
  type SelectionInfo,
  truncateBytes,
  truncateList,
} from "./format.ts";
import {
  captureSelection,
  captureSelectionStatus,
  countDiagnostics,
  displayPath,
  formatDocumentSymbols,
  formatWorkspaceSymbols,
  getEditorInfo,
  getSelectionStatus,
  hoverText,
  toDiagnosticItem,
  toLocationItems,
} from "./serialize.ts";
import type {
  BridgeDiagnosticSummary,
  BridgeEditorInfo,
  BridgeSelection,
  BridgeState,
  ToolResult,
} from "./types.ts";
import {
  getFileUri,
  getFolderInfos,
  oneBased,
  oneBasedRange,
  openDocument,
  readOptionalNumber,
  readOptionalString,
  readRange,
  readRequiredString,
  toPosition,
} from "./utils.ts";
import {
  type CommandRecord,
  formatCommandList,
  formatCommandOutput,
  MAX_LINES_PER_COMMAND,
} from "./terminal-buffer.ts";

const CONTEXT_SELECTION_MAX_BYTES = 16 * 1024;
const MAX_OPEN_EDITORS = 50;
/** A failed terminal command older than this is not mentioned in the automatic context. */
const FAILED_COMMAND_MAX_AGE_MS = 30 * 60 * 1000;
const NO_COMMANDS_HINT =
  "No terminal commands recorded yet. Commands are recorded from VS Code terminals with shell integration (on by default for bash, zsh, fish and pwsh), from the moment the extension started.";

export async function handleRpc(
  method: string,
  params: Record<string, unknown>,
  state: BridgeState,
): Promise<unknown> {
  const cwd = readOptionalString(params.cwd);
  switch (method) {
    case "getStatus":
      return getStatus(state);
    case "reportTerminalSession":
      return reportTerminalSession(params, state);
    case "getContextSummary":
      return getContextSummary(params, state);
    case "getContext":
      return getContext(state);
    case "getDiagnostics":
      return getDiagnostics(params, state, cwd);
    case "reveal":
      return reveal(params, state, cwd);
    case "lsp":
      return lsp(params, state, cwd);
    case "codeActions":
      return codeActions(params, state, cwd);
    case "format":
      return formatFile(params, cwd);
    case "getTerminalCommands":
      return getTerminalCommands(params, state);
    case "getTerminalOutput":
      return getTerminalOutput(params, state);
    default:
      throw new Error(`Unknown bridge method: ${method}`);
  }
}

// ---------------------------------------------------------------------------
// Session + footer
// ---------------------------------------------------------------------------

function reportTerminalSession(params: Record<string, unknown>, state: BridgeState) {
  const terminalId = readRequiredString(params.terminalId, "terminalId");
  const sessionFile = readRequiredString(params.sessionFile, "sessionFile");
  state.reportTerminalSession(terminalId, sessionFile);
  return { received: true };
}

function getStatus(state: BridgeState) {
  const activeEditor = vscode.window.activeTextEditor;
  const fallbackSelection = state.latestSelection;
  const fallbackUri = fallbackSelection ? vscode.Uri.parse(fallbackSelection.fileUri) : undefined;
  const workspaceFolders = getFolderInfos().map((folder) => ({
    name: folder.name,
    filePath: folder.path,
  }));

  return {
    workspaceFolders,
    activeEditor: activeEditor
      ? getEditorInfo(activeEditor)
      : fallbackSelection
        ? getEditorInfoFromSelection(fallbackSelection)
        : undefined,
    selection: activeEditor
      ? captureSelectionStatus(activeEditor)
      : fallbackSelection
        ? getSelectionStatus(fallbackSelection)
        : undefined,
    diagnostics: activeEditor
      ? getDiagnosticSummary(vscode.languages.getDiagnostics(activeEditor.document.uri))
      : fallbackUri
        ? getDiagnosticSummary(vscode.languages.getDiagnostics(fallbackUri))
        : getDiagnosticSummary([]),
  };
}

function getEditorInfoFromSelection(selection: BridgeSelection): BridgeEditorInfo {
  const openDoc = findOpenDocument(selection.fileUri);
  return {
    filePath: selection.filePath,
    fileUri: selection.fileUri,
    languageId: openDoc?.languageId ?? selection.languageId,
    isDirty: openDoc?.isDirty ?? false,
    isActive: false,
  };
}

function getDiagnosticSummary(diagnostics: readonly vscode.Diagnostic[]): BridgeDiagnosticSummary {
  const counts = countDiagnostics(diagnostics);
  return {
    errors: counts.error,
    warnings: counts.warning,
    infos: counts.info,
    hints: counts.hint,
  };
}

// ---------------------------------------------------------------------------
// Active file / selection helpers
// ---------------------------------------------------------------------------

function findOpenDocument(uri: string): vscode.TextDocument | undefined {
  return vscode.workspace.textDocuments.find((doc) => doc.uri.toString() === uri);
}

interface ActiveFile {
  uri: vscode.Uri;
  document: vscode.TextDocument | undefined;
  selection: BridgeSelection | undefined;
}

/**
 * The file the user is looking at. While focus is in the Pi terminal there is no active text
 * editor, so fall back to the latest selection the bridge observed.
 */
function getActiveFile(state: BridgeState): ActiveFile | undefined {
  let latest = state.latestSelection;
  // A file whose tab was closed is no longer what the user is looking at.
  if (latest && !isOpenInTab(latest.fileUri)) {
    const visible = vscode.window.visibleTextEditors.find((editor) =>
      ["file", "untitled"].includes(editor.document.uri.scheme),
    );
    latest = captureSelection(visible);
  }
  if (!latest) return undefined;
  const uri = vscode.Uri.parse(latest.fileUri);
  if (uri.scheme !== "file" && uri.scheme !== "untitled") return undefined;
  return { uri, document: findOpenDocument(latest.fileUri), selection: latest };
}

function isOpenInTab(uri: string): boolean {
  return getOpenEditors(undefined).some((editor) => editor.uri.toString() === uri);
}

/** Selection as 1-based info, with text re-read from the live document when possible. */
function selectionInfo(active: ActiveFile, state: BridgeState): SelectionInfo | undefined {
  const selection = active.selection;
  if (!selection) return undefined;
  let text = selection.text;
  if (active.document && !selection.isEmpty) {
    text = active.document.getText(
      new vscode.Range(
        selection.start.line,
        selection.start.character,
        selection.end.line,
        selection.end.character,
      ),
    );
  }
  return {
    start: { line: selection.start.line + 1, character: selection.start.character + 1 },
    end: { line: selection.end.line + 1, character: selection.end.character + 1 },
    isEmpty: selection.isEmpty,
    text,
    languageId: active.document?.languageId ?? selection.languageId,
    ageMs:
      state.selectionChangedAt === undefined ? undefined : Date.now() - state.selectionChangedAt,
  };
}

// ---------------------------------------------------------------------------
// Automatic context (before_agent_start)
// ---------------------------------------------------------------------------

function getContextSummary(params: Record<string, unknown>, state: BridgeState) {
  const enabled = vscode.workspace.getConfiguration("pi-vscode").get<boolean>("autoContext", true);
  if (!enabled) return { enabled: false };

  const folders = getFolderInfos();
  const input: ContextSummaryInput = {};
  const active = getActiveFile(state);
  if (active) {
    const counts = countDiagnostics(vscode.languages.getDiagnostics(active.uri));
    input.activeFile = {
      path: displayPath(active.uri, folders),
      isDirty: active.document?.isDirty ?? false,
      selection: selectionInfo(active, state),
      counts: { error: counts.error, warning: counts.warning },
    };
  }

  const failed = state.terminals?.enabled() ? state.terminals.history.latestFailed() : undefined;
  if (
    failed &&
    failed.endedAt !== undefined &&
    Date.now() - failed.endedAt <= FAILED_COMMAND_MAX_AGE_MS
  ) {
    input.failedCommand = {
      id: failed.id,
      commandLine: failed.commandLine,
      exitCode: failed.exitCode,
      ageMs: Date.now() - failed.endedAt,
    };
  }

  const summary = buildContextSummary(input);
  const previousKey = readOptionalString(params.previousKey);
  const previousCommandId = readOptionalString(params.previousCommandId);

  const parts: string[] = [];
  if (summary.key !== previousKey) {
    parts.push(summary.editorLine);
    if (summary.selectionBlock) parts.push(summary.selectionBlock);
  }
  if (summary.commandLine && input.failedCommand?.id !== previousCommandId) {
    parts.push(summary.commandLine);
  }
  return {
    enabled: true,
    key: summary.key,
    commandId: input.failedCommand?.id ?? previousCommandId,
    text: parts.length > 0 ? parts.join("\n") : undefined,
  };
}

// ---------------------------------------------------------------------------
// vscode_context
// ---------------------------------------------------------------------------

interface OpenEditorEntry {
  uri: vscode.Uri;
  isDirty: boolean;
  isActive: boolean;
}

function getOpenEditors(activeUri: string | undefined): OpenEditorEntry[] {
  const seen = new Map<string, OpenEditorEntry>();
  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) {
      const input = tab.input;
      let uri: vscode.Uri | undefined;
      if (input instanceof vscode.TabInputText) uri = input.uri;
      else if (input instanceof vscode.TabInputTextDiff) uri = input.modified;
      else if (input instanceof vscode.TabInputNotebook) uri = input.uri;
      if (!uri || (uri.scheme !== "file" && uri.scheme !== "untitled")) continue;
      const key = uri.toString();
      const existing = seen.get(key);
      seen.set(key, {
        uri,
        isDirty: tab.isDirty || (existing?.isDirty ?? false),
        isActive: key === activeUri,
      });
    }
  }
  return [...seen.values()];
}

function getContext(state: BridgeState): ToolResult {
  const folders = getFolderInfos();
  const lines: string[] = [];

  if (folders.length === 0) lines.push("Workspace: no folder open");
  else if (folders.length === 1) lines.push(`Workspace: ${folders[0]!.path}`);
  else {
    lines.push("Workspace folders:");
    for (const folder of folders) lines.push(`  ${folder.name}: ${folder.path}`);
  }

  const active = getActiveFile(state);
  const selection = active ? selectionInfo(active, state) : undefined;
  if (active) {
    const counts = countDiagnostics(vscode.languages.getDiagnostics(active.uri));
    const meta = [active.document?.languageId, active.document?.isDirty ? "unsaved" : undefined]
      .filter(Boolean)
      .join(", ");
    const countText = formatCounts(counts, true);
    lines.push(
      `Active: ${displayPath(active.uri, folders)}${meta ? ` (${meta})` : ""} · ${countText}`,
    );
    if (selection) {
      const age = selection.ageMs === undefined ? undefined : formatAge(selection.ageMs);
      lines.push(
        `${selection.isEmpty ? "Cursor" : "Selection"}: ${formatRange(selection)} — ${describeSelection(selection, age)}`,
      );
      if (!selection.isEmpty) {
        lines.push(
          fenced(truncateBytes(selection.text, CONTEXT_SELECTION_MAX_BYTES), selection.languageId),
        );
      }
    }
  } else {
    lines.push("Active: none");
  }

  const editors = getOpenEditors(active?.uri.toString());
  const { items, omitted } = truncateList(editors, MAX_OPEN_EDITORS);
  lines.push(`Open editors (${editors.length}):`);
  for (const editor of items) {
    const flags = [editor.isActive ? "active" : undefined, editor.isDirty ? "unsaved" : undefined]
      .filter(Boolean)
      .join(", ");
    const counts = formatCounts(countDiagnostics(vscode.languages.getDiagnostics(editor.uri)));
    lines.push(
      `  ${displayPath(editor.uri, folders)}${flags ? ` (${flags})` : ""}${counts ? ` · ${counts}` : ""}`,
    );
  }
  const more = moreLine(omitted);
  if (more) lines.push(`  ${more}`);

  return {
    text: lines.join("\n"),
    details: {
      activeFile: active ? displayPath(active.uri, folders) : undefined,
      selection: selection
        ? { start: selection.start, end: selection.end, isEmpty: selection.isEmpty }
        : undefined,
      openEditors: items.map((editor) => ({
        path: displayPath(editor.uri, folders),
        isDirty: editor.isDirty,
        isActive: editor.isActive,
      })),
    },
  };
}

// ---------------------------------------------------------------------------
// vscode_diagnostics
// ---------------------------------------------------------------------------

const SEVERITY_RANK: Record<DiagnosticItem["severity"], number> = {
  error: 0,
  warning: 1,
  info: 2,
  hint: 3,
};

function getDiagnostics(
  params: Record<string, unknown>,
  state: BridgeState,
  cwd: string | undefined,
): ToolResult {
  const folders = getFolderInfos();
  const file = readOptionalString(params.file);
  const scopeParam = readOptionalString(params.scope) ?? "active";
  const severity = readOptionalString(params.severity) ?? "warning";
  const maxRank = severity === "error" ? 0 : severity === "all" ? 3 : 1;

  let entries: [vscode.Uri, readonly vscode.Diagnostic[]][];
  let scopeLabel: string;
  if (file) {
    const uri = getFileUri(file, cwd);
    entries = [[uri, vscode.languages.getDiagnostics(uri)]];
    scopeLabel = displayPath(uri, folders);
  } else if (scopeParam === "workspace") {
    entries = vscode.languages.getDiagnostics();
    scopeLabel = "workspace";
  } else if (scopeParam === "open") {
    entries = getOpenEditors(undefined).map((editor) => [
      editor.uri,
      vscode.languages.getDiagnostics(editor.uri),
    ]);
    scopeLabel = "open files";
  } else {
    const active = getActiveFile(state);
    if (!active) {
      entries = getOpenEditors(undefined).map((editor) => [
        editor.uri,
        vscode.languages.getDiagnostics(editor.uri),
      ]);
      scopeLabel = "no active file, showing open files";
    } else {
      entries = [[active.uri, vscode.languages.getDiagnostics(active.uri)]];
      scopeLabel = `active file ${displayPath(active.uri, folders)}`;
    }
  }
  const severityLabel =
    severity === "error" ? "errors" : severity === "all" ? "all severities" : "errors and warnings";

  const perFile = entries
    .map(([uri, diagnostics]) => {
      const items = diagnostics
        .map((diagnostic) => toDiagnosticItem(uri, diagnostic, folders))
        .filter((item) => SEVERITY_RANK[item.severity] <= maxRank)
        .sort((a, b) => a.line - b.line || a.character - b.character);
      return { path: items[0]?.path ?? "", items };
    })
    .filter((entry) => entry.items.length > 0)
    // Files with errors first, then by path.
    .sort((a, b) => {
      const aErrors = a.items.some((item) => item.severity === "error") ? 0 : 1;
      const bErrors = b.items.some((item) => item.severity === "error") ? 0 : 1;
      return aErrors - bErrors || a.path.localeCompare(b.path);
    });
  const items = perFile.flatMap((entry) => entry.items);
  const limit = Math.min(Math.max(readOptionalNumber(params.limit) ?? LIMITS.diagnostics, 1), 500);

  return {
    text: formatDiagnostics(items, { scopeLabel: `${scopeLabel}; ${severityLabel}`, limit }),
    details: { total: items.length, items: items.slice(0, limit) },
  };
}

// ---------------------------------------------------------------------------
// vscode_reveal
// ---------------------------------------------------------------------------

/** An editor column for showing code that is not the Pi terminal's group. */
function findRevealColumn(uri: vscode.Uri): vscode.ViewColumn {
  const visible = vscode.window.visibleTextEditors.find(
    (editor) => editor.document.uri.toString() === uri.toString(),
  );
  if (visible?.viewColumn) return visible.viewColumn;
  const groups = vscode.window.tabGroups.all;
  const isTerminalGroup = (group: vscode.TabGroup) =>
    group.activeTab?.input instanceof vscode.TabInputTerminal;
  const textGroup = groups.find(
    (group) => !isTerminalGroup(group) && group.activeTab?.input instanceof vscode.TabInputText,
  );
  if (textGroup) return textGroup.viewColumn;
  const other = groups.find((group) => !isTerminalGroup(group));
  if (other) return other.viewColumn;
  return vscode.ViewColumn.Beside;
}

async function reveal(
  params: Record<string, unknown>,
  state: BridgeState,
  cwd: string | undefined,
): Promise<ToolResult> {
  const uri = getFileUri(readRequiredString(params.file, "file"), cwd);
  const document = await openDocument(uri);
  const rawRanges = Array.isArray(params.ranges) ? params.ranges : [];
  const ranges = rawRanges.map((range, index) => ({
    range: readRange(range, document, `ranges[${index}]`)!,
    label: readOptionalString((range as Record<string, unknown>)?.label),
  }));

  const editor = await vscode.window.showTextDocument(document, {
    viewColumn: findRevealColumn(uri),
    preserveFocus: true,
    preview: false,
  });
  const first = ranges[0];
  if (first) {
    editor.selection = new vscode.Selection(first.range.start, first.range.end);
    editor.revealRange(first.range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  }
  state.highlighter?.highlight(editor, ranges);

  const path = displayPath(uri, getFolderInfos());
  const rangeText = ranges.map((entry) => formatRange(oneBasedRange(entry.range))).join(", ");
  return {
    text: ranges.length > 0 ? `Revealed ${path} ${rangeText}` : `Opened ${path}`,
    details: {
      path,
      ranges: ranges.map((entry) => ({ ...oneBasedRange(entry.range), label: entry.label })),
    },
  };
}

// ---------------------------------------------------------------------------
// vscode_lsp (codemode)
// ---------------------------------------------------------------------------

const LOCATION_OPS: Record<string, { command: string; noun: string; limit: number }> = {
  definition: {
    command: "vscode.executeDefinitionProvider",
    noun: "definition",
    limit: LIMITS.locations,
  },
  type_definition: {
    command: "vscode.executeTypeDefinitionProvider",
    noun: "type definition",
    limit: LIMITS.locations,
  },
  implementation: {
    command: "vscode.executeImplementationProvider",
    noun: "implementation",
    limit: LIMITS.locations,
  },
  declaration: {
    command: "vscode.executeDeclarationProvider",
    noun: "declaration",
    limit: LIMITS.locations,
  },
  references: {
    command: "vscode.executeReferenceProvider",
    noun: "reference",
    limit: LIMITS.references,
  },
};

interface TargetPosition {
  uri: vscode.Uri;
  document: vscode.TextDocument;
  position: vscode.Position;
}

/** File and position from params, defaulting to the active file and cursor. */
async function readTarget(
  params: Record<string, unknown>,
  state: BridgeState,
  cwd: string | undefined,
  needPosition: boolean,
): Promise<TargetPosition> {
  const file = readOptionalString(params.file);
  const active = getActiveFile(state);
  const uri = file ? getFileUri(file, cwd) : active?.uri;
  if (!uri) throw new Error("Missing file (and there is no active file to default to)");
  const document = await openDocument(uri);

  const line = readOptionalNumber(params.line);
  const character = readOptionalNumber(params.character);
  let position: vscode.Position;
  if (line !== undefined) {
    position = document.validatePosition(toPosition(line, character ?? 1));
    // Without a column, aim at the first non-whitespace character of the line.
    if (character === undefined) {
      position = new vscode.Position(
        position.line,
        document.lineAt(position.line).firstNonWhitespaceCharacterIndex,
      );
    }
  } else if (active?.selection && active.uri.toString() === uri.toString()) {
    position = new vscode.Position(active.selection.start.line, active.selection.start.character);
  } else if (needPosition) {
    throw new Error("Missing line/character (1-based)");
  } else {
    position = new vscode.Position(0, 0);
  }
  return { uri, document, position };
}

function symbolAt(document: vscode.TextDocument, position: vscode.Position): string | undefined {
  const range = document.getWordRangeAtPosition(position);
  return range ? document.getText(range) : undefined;
}

async function lsp(
  params: Record<string, unknown>,
  state: BridgeState,
  cwd: string | undefined,
): Promise<ToolResult> {
  const op = readRequiredString(params.op, "op");
  const folders = getFolderInfos();

  if (op === "workspace_symbols") {
    const query = readRequiredString(params.query, "query");
    const result =
      (await vscode.commands.executeCommand<vscode.SymbolInformation[]>(
        "vscode.executeWorkspaceSymbolProvider",
        query,
      )) ?? [];
    return {
      text: formatWorkspaceSymbols(result, folders, query),
      details: { total: result.length },
    };
  }

  if (op === "document_symbols") {
    const { uri } = await readTarget(params, state, cwd, false);
    const result =
      (await vscode.commands.executeCommand<(vscode.DocumentSymbol | vscode.SymbolInformation)[]>(
        "vscode.executeDocumentSymbolProvider",
        uri,
      )) ?? [];
    return { text: formatDocumentSymbols(result, displayPath(uri, folders)) };
  }

  const target = await readTarget(params, state, cwd, true);
  const where = `${displayPath(target.uri, folders)} ${formatRange({
    start: oneBased(target.position),
    end: oneBased(target.position),
  })}`;
  const symbol = symbolAt(target.document, target.position);
  const subject = symbol ? `\`${symbol}\` at ${where}` : where;

  if (op === "hover") {
    const fetchHover = async () =>
      hoverText(
        (await vscode.commands.executeCommand<vscode.Hover[]>(
          "vscode.executeHoverProvider",
          target.uri,
          target.position,
        )) ?? [],
      );
    let text = await fetchHover();
    // TypeScript answers "(loading...)" while its project is still loading; retry once.
    if (text.includes("(loading...)")) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      text = await fetchHover();
    }
    return {
      text: text ? `Hover for ${subject}:\n${text}` : `No hover information for ${subject}.`,
    };
  }

  const config = LOCATION_OPS[op];
  if (!config) {
    throw new Error(
      `Unknown op: ${op}. Use one of: ${[...Object.keys(LOCATION_OPS), "hover", "document_symbols", "workspace_symbols"].join(", ")}`,
    );
  }
  const result =
    (await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>(
      config.command,
      target.uri,
      target.position,
    )) ?? [];
  const { items, total } = await toLocationItems(result, folders, config.limit);
  return {
    text: formatLocations(items, { noun: config.noun, limit: config.limit, total, subject }),
    details: {
      total,
      items: items.map(({ path, line, character }) => ({ path, line, character })),
    },
  };
}

// ---------------------------------------------------------------------------
// vscode_code_actions (codemode)
// ---------------------------------------------------------------------------

/** Save documents that were clean before an edit so the disk matches what Pi reads. */
async function saveIfWasClean(uris: Iterable<vscode.Uri>, wasDirty: Map<string, boolean>) {
  const saved: string[] = [];
  const leftUnsaved: string[] = [];
  const folders = getFolderInfos();
  for (const uri of uris) {
    const doc = findOpenDocument(uri.toString());
    if (!doc || !doc.isDirty) continue;
    if (wasDirty.get(uri.toString())) {
      leftUnsaved.push(displayPath(uri, folders));
      continue;
    }
    if (await doc.save()) saved.push(displayPath(uri, folders));
    else leftUnsaved.push(displayPath(uri, folders));
  }
  return { saved, leftUnsaved };
}

function dirtySnapshot(uris: Iterable<vscode.Uri>): Map<string, boolean> {
  const map = new Map<string, boolean>();
  for (const uri of uris)
    map.set(uri.toString(), findOpenDocument(uri.toString())?.isDirty ?? false);
  return map;
}

function saveNote(result: { saved: string[]; leftUnsaved: string[] }): string {
  const parts: string[] = [];
  if (result.saved.length) parts.push(`saved ${result.saved.join(", ")}`);
  if (result.leftUnsaved.length) {
    parts.push(`left unsaved (had unsaved changes): ${result.leftUnsaved.join(", ")}`);
  }
  return parts.length ? ` (${parts.join("; ")})` : "";
}

async function codeActions(
  params: Record<string, unknown>,
  state: BridgeState,
  cwd: string | undefined,
): Promise<ToolResult> {
  const action = readOptionalString(params.action) ?? "list";
  if (action === "apply") return applyCodeAction(params, state);
  if (action !== "list") throw new Error(`Unknown action: ${action}. Use "list" or "apply".`);

  const folders = getFolderInfos();
  const file = readOptionalString(params.file);
  const active = getActiveFile(state);
  const uri = file ? getFileUri(file, cwd) : active?.uri;
  if (!uri) throw new Error("Missing file (and there is no active file to default to)");
  const document = await openDocument(uri);

  let range = readRange(params.range, document);
  if (!range && active?.selection && active.uri.toString() === uri.toString()) {
    const sel = active.selection;
    range = new vscode.Range(sel.start.line, sel.start.character, sel.end.line, sel.end.character);
  }
  if (!range) throw new Error("Missing range (1-based { start: { line, character? }, end? })");

  const result =
    (await vscode.commands.executeCommand<(vscode.Command | vscode.CodeAction)[]>(
      "vscode.executeCodeActionProvider",
      uri,
      range,
    )) ?? [];
  const where = `${displayPath(uri, folders)} ${formatRange(oneBasedRange(range))}`;
  if (result.length === 0) return { text: `No code actions at ${where}.` };

  const { items, omitted } = truncateList(result, LIMITS.codeActions);
  const lines = [`${plural(result.length, "code action")} at ${where}:`];
  const details: { id: string; title: string; kind?: string }[] = [];
  for (const entry of items) {
    const id = state.cacheCodeAction(entry, uri.fsPath);
    const isCodeAction = entry instanceof vscode.CodeAction;
    const flags = [
      isCodeAction ? entry.kind?.value : "command",
      isCodeAction && entry.isPreferred ? "preferred" : undefined,
      isCodeAction && entry.disabled ? `disabled: ${entry.disabled.reason}` : undefined,
    ]
      .filter(Boolean)
      .join(", ");
    lines.push(`  [${id}] ${entry.title}${flags ? ` (${flags})` : ""}`);
    details.push({ id, title: entry.title, kind: isCodeAction ? entry.kind?.value : "command" });
  }
  const more = moreLine(omitted, "narrow the range");
  if (more) lines.push(`  ${more}`);
  lines.push('Apply one with { action: "apply", id }.');
  return { text: lines.join("\n"), details: { actions: details } };
}

const COMMAND_WAIT_MS = 5000;

/**
 * Run a code action's command, but stop waiting after a few seconds: some commands (e.g. "Move to
 * file") open a picker and only finish when the user answers.
 */
async function runCommandBounded(command: string, args: unknown[]): Promise<true | "pending"> {
  const run = Promise.resolve(vscode.commands.executeCommand(command, ...args)).then(
    () => true as const,
  );
  const timeout = new Promise<"pending">((resolve) =>
    setTimeout(() => resolve("pending"), COMMAND_WAIT_MS),
  );
  return Promise.race([run, timeout]);
}

async function applyCodeAction(
  params: Record<string, unknown>,
  state: BridgeState,
): Promise<ToolResult> {
  const id = readRequiredString(params.id, "id");
  const cached = state.codeActions.get(id);
  if (!cached) throw new Error(`Unknown or expired code action id: ${id}. List the actions again.`);
  const { action } = cached;

  const touched = new Map<string, vscode.Uri>();
  if (action instanceof vscode.CodeAction && action.edit) {
    for (const [uri] of action.edit.entries()) touched.set(uri.toString(), uri);
  }
  const wasDirty = dirtySnapshot(touched.values());

  let editApplied = false;
  let commandExecuted: boolean | "pending" = false;
  if (action instanceof vscode.CodeAction) {
    if (action.disabled) throw new Error(`Code action is disabled: ${action.disabled.reason}`);
    if (action.edit) editApplied = await vscode.workspace.applyEdit(action.edit);
    if (action.command) {
      commandExecuted = await runCommandBounded(
        action.command.command,
        action.command.arguments ?? [],
      );
    }
  } else {
    commandExecuted = await runCommandBounded(action.command, action.arguments ?? []);
  }
  state.codeActions.delete(id);

  const saveResult = await saveIfWasClean(touched.values(), wasDirty);
  const what = [
    editApplied ? "edit applied" : undefined,
    commandExecuted === true
      ? "command run"
      : commandExecuted === "pending"
        ? "command still running; it may be waiting for input in VS Code"
        : undefined,
  ]
    .filter(Boolean)
    .join(", ");
  return {
    text: `Applied "${action.title}"${what ? ` (${what})` : ""}${saveNote(saveResult)}.`,
    details: { id, title: action.title, editApplied, commandExecuted, ...saveResult },
  };
}

// ---------------------------------------------------------------------------
// vscode_format (codemode)
// ---------------------------------------------------------------------------

async function formatFile(
  params: Record<string, unknown>,
  cwd: string | undefined,
): Promise<ToolResult> {
  const uri = getFileUri(readRequiredString(params.file, "file"), cwd);
  const document = await openDocument(uri);
  const range = readRange(params.range, document);
  const editorConfig = vscode.workspace.getConfiguration("editor", document);
  const options = {
    insertSpaces: editorConfig.get<boolean>("insertSpaces") ?? true,
    tabSize: editorConfig.get<number>("tabSize") ?? 2,
  };
  const edits =
    (range
      ? await vscode.commands.executeCommand<vscode.TextEdit[]>(
          "vscode.executeFormatRangeProvider",
          uri,
          range,
          options,
        )
      : await vscode.commands.executeCommand<vscode.TextEdit[]>(
          "vscode.executeFormatDocumentProvider",
          uri,
          options,
        )) ?? [];

  const path = displayPath(uri, getFolderInfos());
  const scope = range ? `${path} ${formatRange(oneBasedRange(range))}` : path;
  if (edits.length === 0) return { text: `No formatting changes for ${scope}.` };

  const wasDirty = dirtySnapshot([uri]);
  const workspaceEdit = new vscode.WorkspaceEdit();
  for (const edit of edits) workspaceEdit.replace(uri, edit.range, edit.newText);
  const applied = await vscode.workspace.applyEdit(workspaceEdit);
  if (!applied) throw new Error(`VS Code refused the formatting edits for ${scope}`);
  const saveResult = await saveIfWasClean([uri], wasDirty);
  return {
    text: `Formatted ${scope}: ${plural(edits.length, "edit")} applied${saveNote(saveResult)}.`,
    details: { path, editCount: edits.length, ...saveResult },
  };
}

// ---------------------------------------------------------------------------
// vscode_terminal_output
// ---------------------------------------------------------------------------

function terminalHistory(state: BridgeState) {
  if (!state.terminals?.enabled()) {
    throw new Error("Terminal output recording is disabled (pi-vscode.terminalOutput.enabled).");
  }
  return state.terminals.history;
}

function getTerminalCommands(params: Record<string, unknown>, state: BridgeState): ToolResult {
  const history = terminalHistory(state);
  const limit = Math.min(Math.max(readOptionalNumber(params.limit) ?? 10, 1), 50);
  const records = history.recent(limit);
  if (records.length === 0) return { text: NO_COMMANDS_HINT };
  return {
    text: formatCommandList(records),
    details: { commands: records.map(commandDetails) },
  };
}

function getTerminalOutput(params: Record<string, unknown>, state: BridgeState): ToolResult {
  const history = terminalHistory(state);
  const recent = history.recent(10);
  if (recent.length === 0) return { text: NO_COMMANDS_HINT };

  const id = readOptionalString(params.id);
  const lines = Math.min(
    Math.max(readOptionalNumber(params.lines) ?? 100, 1),
    MAX_LINES_PER_COMMAND,
  );
  const failed = history.latestFailed();
  const latestRecorded = [...recent].reverse().find((record) => !record.output.fullscreen);
  const target = id ? history.get(id) : (failed ?? latestRecorded ?? recent.at(-1));
  if (id && !target) {
    return { text: `No recorded command with id ${id}.\n${formatCommandList(recent)}` };
  }
  const note =
    !id && !failed
      ? "No terminal's latest command failed; showing the most recent recorded output.\n"
      : "";
  return {
    text: `${formatCommandList(recent)}\n\n${note}${target ? formatCommandOutput(target, lines) : ""}`,
    details: { commands: recent.map(commandDetails), shown: target?.id },
  };
}

function commandDetails(record: CommandRecord) {
  return {
    id: record.id,
    terminal: record.terminalName,
    command: record.commandLine,
    cwd: record.cwd,
    exitCode: record.exitCode,
    running: record.endedAt === undefined,
    fullscreen: record.output.fullscreen,
  };
}
