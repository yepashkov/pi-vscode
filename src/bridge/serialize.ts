import { readFile } from "node:fs/promises";
import * as vscode from "vscode";
import {
  type DiagnosticItem,
  type FolderInfo,
  type LocationItem,
  plural,
  relativizePath,
  type Severity,
  truncateBytes,
  truncateList,
  moreLine,
  LIMITS,
} from "./format.ts";
import type { BridgeEditorInfo, BridgeSelection, BridgeSelectionStatus } from "./types.ts";

export const IGNORE_SELECTION_SCHEMES = new Set(["comment", "output", "vscode-terminal"]);

// ---------------------------------------------------------------------------
// Selection / editor capture (0-based; used for state and the footer status)
// ---------------------------------------------------------------------------

export function captureSelection(
  editor: vscode.TextEditor | undefined,
): BridgeSelection | undefined {
  if (!editor) return undefined;
  const { document, selection } = editor;
  if (IGNORE_SELECTION_SCHEMES.has(document.uri.scheme)) return undefined;
  return {
    text: document.getText(selection),
    isEmpty: selection.isEmpty,
    filePath: document.uri.fsPath,
    fileUri: document.uri.toString(),
    languageId: document.languageId,
    start: { line: selection.start.line, character: selection.start.character },
    end: { line: selection.end.line, character: selection.end.character },
  };
}

export function captureSelectionStatus(
  editor: vscode.TextEditor | undefined,
): BridgeSelectionStatus | undefined {
  const selection = captureSelection(editor);
  return selection ? getSelectionStatus(selection) : undefined;
}

export function getSelectionStatus(selection: BridgeSelection): BridgeSelectionStatus {
  const isSingleLine = selection.start.line === selection.end.line;
  return {
    isEmpty: selection.isEmpty,
    filePath: selection.filePath,
    fileUri: selection.fileUri,
    languageId: selection.languageId,
    start: selection.start,
    end: selection.end,
    selectedLineCount: selection.isEmpty ? 0 : selection.end.line - selection.start.line + 1,
    ...(isSingleLine
      ? {
          selectedCharacterCount: Math.max(0, selection.end.character - selection.start.character),
        }
      : {}),
  };
}

export function getEditorInfo(editor: vscode.TextEditor): BridgeEditorInfo {
  return {
    filePath: editor.document.uri.fsPath,
    fileUri: editor.document.uri.toString(),
    languageId: editor.document.languageId,
    isDirty: editor.document.isDirty,
    viewColumn: editor.viewColumn,
    isActive:
      vscode.window.activeTextEditor?.document.uri.toString() === editor.document.uri.toString(),
  };
}

// ---------------------------------------------------------------------------
// Compact output conversions (1-based, workspace-relative)
// ---------------------------------------------------------------------------

export function displayPath(uri: vscode.Uri, folders: readonly FolderInfo[]): string {
  if (uri.scheme !== "file") return uri.toString();
  return relativizePath(uri.fsPath, folders);
}

export function severityWord(severity: vscode.DiagnosticSeverity): Severity {
  switch (severity) {
    case vscode.DiagnosticSeverity.Error:
      return "error";
    case vscode.DiagnosticSeverity.Warning:
      return "warning";
    case vscode.DiagnosticSeverity.Information:
      return "info";
    default:
      return "hint";
  }
}

function diagnosticCode(code: vscode.Diagnostic["code"]): string | undefined {
  if (code === undefined || code === null) return undefined;
  if (typeof code === "object") return String(code.value);
  return String(code);
}

export function toDiagnosticItem(
  uri: vscode.Uri,
  diagnostic: vscode.Diagnostic,
  folders: readonly FolderInfo[],
): DiagnosticItem {
  return {
    path: displayPath(uri, folders),
    line: diagnostic.range.start.line + 1,
    character: diagnostic.range.start.character + 1,
    severity: severityWord(diagnostic.severity),
    message: diagnostic.message,
    source: diagnostic.source,
    code: diagnosticCode(diagnostic.code),
  };
}

export function countDiagnostics(diagnostics: readonly vscode.Diagnostic[]) {
  const counts = { error: 0, warning: 0, info: 0, hint: 0 };
  for (const diagnostic of diagnostics) counts[severityWord(diagnostic.severity)]++;
  return counts;
}

/** Reads source lines for previews: open documents first (unsaved content), then disk. */
export class LinePreviewer {
  private readonly cache = new Map<string, Promise<string[] | undefined>>();

  async line(uri: vscode.Uri, line: number): Promise<string | undefined> {
    const key = uri.toString();
    let lines = this.cache.get(key);
    if (!lines) {
      lines = this.load(uri);
      this.cache.set(key, lines);
    }
    return (await lines)?.[line];
  }

  private async load(uri: vscode.Uri): Promise<string[] | undefined> {
    const open = vscode.workspace.textDocuments.find(
      (doc) => doc.uri.toString() === uri.toString(),
    );
    if (open) return open.getText().split(/\r?\n/);
    if (uri.scheme !== "file") return undefined;
    try {
      const text = await readFile(uri.fsPath, "utf8");
      if (text.length > 5 * 1024 * 1024) return undefined;
      return text.split(/\r?\n/);
    } catch {
      return undefined;
    }
  }
}

type LocationLike = vscode.Location | vscode.LocationLink;

function locationParts(location: LocationLike): { uri: vscode.Uri; range: vscode.Range } {
  if (location instanceof vscode.Location) return { uri: location.uri, range: location.range };
  return {
    uri: location.targetUri,
    range: location.targetSelectionRange ?? location.targetRange,
  };
}

export async function toLocationItems(
  locations: readonly LocationLike[],
  folders: readonly FolderInfo[],
  limit: number,
): Promise<{ items: LocationItem[]; total: number }> {
  // Dedupe identical locations (some providers return both Location and LocationLink).
  const seen = new Set<string>();
  const parts = [];
  for (const location of locations) {
    const part = locationParts(location);
    const key = `${part.uri.toString()}#${part.range.start.line}:${part.range.start.character}`;
    if (seen.has(key)) continue;
    seen.add(key);
    parts.push(part);
  }
  const previewer = new LinePreviewer();
  const shown = parts.slice(0, limit);
  const items = await Promise.all(
    shown.map(async ({ uri, range }) => ({
      path: displayPath(uri, folders),
      line: range.start.line + 1,
      character: range.start.character + 1,
      endLine: range.end.line + 1,
      endCharacter: range.end.character + 1,
      preview: await previewer.line(uri, range.start.line),
    })),
  );
  return { items, total: parts.length };
}

function symbolKind(kind: vscode.SymbolKind): string {
  return (vscode.SymbolKind[kind] ?? "Symbol").toLowerCase();
}

function lineSpan(range: vscode.Range): string {
  return range.start.line === range.end.line
    ? `L${range.start.line + 1}`
    : `L${range.start.line + 1}-${range.end.line + 1}`;
}

export function formatDocumentSymbols(
  symbols: readonly (vscode.DocumentSymbol | vscode.SymbolInformation)[],
  path: string,
): string {
  if (symbols.length === 0) return `No symbols in ${path}.`;
  const lines: string[] = [];
  let total = 0;
  const limit = LIMITS.documentSymbols;
  const walk = (entries: readonly vscode.DocumentSymbol[], depth: number) => {
    for (const symbol of entries) {
      total++;
      if (lines.length < limit) {
        const detail = symbol.detail ? ` ${symbol.detail.replace(/\s+/g, " ").slice(0, 80)}` : "";
        lines.push(
          `${"  ".repeat(depth + 1)}${symbolKind(symbol.kind)} ${symbol.name}${detail} ${lineSpan(symbol.range)}`,
        );
      }
      walk(symbol.children ?? [], depth + 1);
    }
  };
  if (symbols[0] instanceof vscode.DocumentSymbol) {
    walk(symbols as vscode.DocumentSymbol[], 0);
  } else {
    for (const symbol of symbols as vscode.SymbolInformation[]) {
      total++;
      if (lines.length < limit) {
        const container = symbol.containerName ? ` (${symbol.containerName})` : "";
        lines.push(
          `  ${symbolKind(symbol.kind)} ${symbol.name}${container} ${lineSpan(symbol.location.range)}`,
        );
      }
    }
  }
  const header = `${path} (${plural(total, "symbol")})`;
  const more = moreLine(total - lines.length);
  return [header, ...lines, ...(more ? [more] : [])].join("\n");
}

export function formatWorkspaceSymbols(
  symbols: readonly vscode.SymbolInformation[],
  folders: readonly FolderInfo[],
  query: string,
): string {
  if (symbols.length === 0) return `No workspace symbols match "${query}".`;
  const { items, omitted } = truncateList(symbols, LIMITS.workspaceSymbols);
  const groups = new Map<string, string[]>();
  for (const symbol of items) {
    const path = displayPath(symbol.location.uri, folders);
    let group = groups.get(path);
    if (!group) groups.set(path, (group = []));
    const container = symbol.containerName ? ` (${symbol.containerName})` : "";
    const start = symbol.location.range.start;
    group.push(
      `  L${start.line + 1}:${start.character + 1} ${symbolKind(symbol.kind)} ${symbol.name}${container}`,
    );
  }
  const lines = [`${plural(symbols.length, "symbol")} matching "${query}"`];
  for (const [path, entries] of groups) lines.push(path, ...entries);
  const more = moreLine(omitted, "refine the query");
  if (more) lines.push(more);
  return lines.join("\n");
}

export function hoverText(hovers: readonly vscode.Hover[]): string {
  const parts: string[] = [];
  for (const hover of hovers) {
    for (const content of hover.contents) {
      if (typeof content === "string") parts.push(content);
      else if (content instanceof vscode.MarkdownString) parts.push(content.value);
      else parts.push(`\`\`\`${content.language}\n${content.value}\n\`\`\``);
    }
  }
  const text = parts
    .map((part) => part.trim())
    .filter(Boolean)
    .join("\n\n---\n\n");
  return truncateBytes(text, LIMITS.hoverBytes);
}
