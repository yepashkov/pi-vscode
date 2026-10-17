// Pure text-formatting helpers for bridge output. No `vscode` import, so vitest can load this file.
// All line/column numbers here are already 1-based.

import { posix, win32 } from "node:path";

export interface FolderInfo {
  name: string;
  path: string;
}

export type Severity = "error" | "warning" | "info" | "hint";

export const LIMITS = {
  diagnostics: 100,
  references: 75,
  locations: 75,
  workspaceSymbols: 200,
  documentSymbols: 300,
  hoverBytes: 4 * 1024,
  codeActions: 50,
} as const;

function pathApiFor(filePath: string) {
  return /^[a-zA-Z]:[\\/]/.test(filePath) || filePath.startsWith("\\\\") ? win32 : posix;
}

/**
 * Path relative to the workspace folder that contains it. With several workspace folders the
 * folder name is prepended (`folder/rel/path`). Files outside every folder keep their absolute path.
 */
export function relativizePath(filePath: string, folders: readonly FolderInfo[]): string {
  const api = pathApiFor(filePath);
  let best: { folder: FolderInfo; rel: string } | undefined;
  for (const folder of folders) {
    const rel = api.relative(folder.path, filePath);
    if (rel.startsWith("..") || api.isAbsolute(rel)) continue;
    // Prefer the deepest containing folder (nested workspace folders).
    if (!best || folder.path.length > best.folder.path.length) best = { folder, rel };
  }
  if (!best) return filePath;
  const rel = best.rel.split(api.sep).join("/");
  if (folders.length > 1) return rel ? `${best.folder.name}/${rel}` : best.folder.name;
  return rel || api.basename(filePath);
}

export function plural(count: number, word: string, pluralWord = `${word}s`): string {
  return `${count} ${count === 1 ? word : pluralWord}`;
}

/** `L12:5`, or `L12:5-L14:2` / `L12:5-9` for ranges. */
export function formatPosition(line: number, character?: number): string {
  return character === undefined ? `L${line}` : `L${line}:${character}`;
}

export function formatRange(range: {
  start: { line: number; character: number };
  end: { line: number; character: number };
}): string {
  const { start, end } = range;
  if (start.line === end.line && start.character === end.character) {
    return formatPosition(start.line, start.character);
  }
  if (start.line === end.line) return `L${start.line}:${start.character}-${end.character}`;
  return `L${start.line}:${start.character}-L${end.line}:${end.character}`;
}

export interface TruncateResult<T> {
  items: T[];
  omitted: number;
}

export function truncateList<T>(items: readonly T[], limit: number): TruncateResult<T> {
  if (items.length <= limit) return { items: [...items], omitted: 0 };
  return { items: items.slice(0, limit), omitted: items.length - limit };
}

export function moreLine(omitted: number, hint?: string): string | undefined {
  if (omitted <= 0) return undefined;
  return hint ? `+${omitted} more (${hint})` : `+${omitted} more`;
}

/** Truncate text to a UTF-8 byte budget, appending a note when something was cut. */
export function truncateBytes(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  const cut = Buffer.from(text, "utf8")
    .subarray(0, maxBytes)
    .toString("utf8")
    .replace(/\uFFFD$/, "");
  const omitted = Buffer.byteLength(text, "utf8") - Buffer.byteLength(cut, "utf8");
  return `${cut}\n… (+${omitted} bytes cut)`;
}

export interface FileItem {
  /** Display path (already relativized). */
  path: string;
  /** One-line text for the item, without indentation. */
  line: string;
}

/**
 * Group items by file, preserving first-seen file order. Each file becomes a header line with its
 * items indented underneath.
 */
export function groupByFile(items: readonly FileItem[]): string[] {
  const groups = new Map<string, string[]>();
  for (const item of items) {
    let group = groups.get(item.path);
    if (!group) groups.set(item.path, (group = []));
    group.push(item.line);
  }
  const lines: string[] = [];
  for (const [path, entries] of groups) {
    lines.push(path);
    for (const entry of entries) lines.push(`  ${entry}`);
  }
  return lines;
}

export interface DiagnosticItem {
  path: string;
  line: number;
  character: number;
  severity: Severity;
  message: string;
  source?: string;
  code?: string;
}

export function formatDiagnosticLine(item: DiagnosticItem): string {
  const message = item.message.replace(/\s*\n\s*/g, " ").trim();
  const origin = [item.source, item.code].filter(Boolean).join(" ");
  return `${formatPosition(item.line, item.character)} ${item.severity} ${message}${
    origin ? ` (${origin})` : ""
  }`;
}

export interface SeverityCounts {
  error: number;
  warning: number;
  info: number;
  hint: number;
}

export function countSeverities(items: readonly { severity: Severity }[]): SeverityCounts {
  const counts: SeverityCounts = { error: 0, warning: 0, info: 0, hint: 0 };
  for (const item of items) counts[item.severity]++;
  return counts;
}

export function formatCounts(counts: Partial<SeverityCounts>, includeZero = false): string {
  const parts: string[] = [];
  const words: [keyof SeverityCounts, string][] = [
    ["error", "error"],
    ["warning", "warning"],
    ["info", "info"],
    ["hint", "hint"],
  ];
  for (const [key, word] of words) {
    const value = counts[key] ?? 0;
    if (value > 0 || (includeZero && (key === "error" || key === "warning"))) {
      parts.push(key === "info" || key === "hint" ? `${value} ${word}` : plural(value, word));
    }
  }
  return parts.join(", ");
}

/**
 * Render diagnostics grouped by file with a summary header and a "+N more" footer.
 * `items` must already be filtered and sorted.
 */
export function formatDiagnostics(
  items: readonly DiagnosticItem[],
  options: { scopeLabel: string; limit?: number },
): string {
  if (items.length === 0) return `No matching diagnostics (${options.scopeLabel}).`;
  const fileCount = new Set(items.map((item) => item.path)).size;
  const header = `${formatCounts(countSeverities(items))} in ${plural(fileCount, "file")} (${
    options.scopeLabel
  })`;
  const { items: shown, omitted } = truncateList(items, options.limit ?? LIMITS.diagnostics);
  const lines = [
    header,
    ...groupByFile(shown.map((item) => ({ path: item.path, line: formatDiagnosticLine(item) }))),
  ];
  const more = moreLine(omitted, "narrow with file or severity");
  if (more) lines.push(more);
  return lines.join("\n");
}

export interface LocationItem {
  path: string;
  line: number;
  character: number;
  endLine?: number;
  endCharacter?: number;
  /** Source text of the line, if available. */
  preview?: string;
}

const PREVIEW_MAX = 160;

export function formatLocationLine(item: LocationItem): string {
  const pos = formatPosition(item.line, item.character);
  if (!item.preview) return pos;
  let preview = item.preview.trim();
  if (preview.length > PREVIEW_MAX) preview = `${preview.slice(0, PREVIEW_MAX - 1)}…`;
  return `${pos} ${preview}`;
}

/**
 * Render locations grouped by file. `items` may already be cut to the display limit; pass the
 * full count as `total` so the "+N more" footer stays correct.
 */
export function formatLocations(
  items: readonly LocationItem[],
  options: { noun: string; limit: number; total?: number; subject?: string },
): string {
  const total = Math.max(options.total ?? items.length, items.length);
  const subject = options.subject ? ` for ${options.subject}` : "";
  if (total === 0) return `No ${options.noun}s found${subject}.`;
  const { items: shown } = truncateList(items, options.limit);
  const lines = [
    `${plural(total, options.noun)}${subject}`,
    ...groupByFile(shown.map((item) => ({ path: item.path, line: formatLocationLine(item) }))),
  ];
  const more = moreLine(total - shown.length);
  if (more) lines.push(more);
  return lines.join("\n");
}

export function formatAge(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

export interface SelectionInfo {
  /** 1-based. */
  start: { line: number; character: number };
  end: { line: number; character: number };
  isEmpty: boolean;
  text: string;
  languageId: string;
  /** Milliseconds since the selection last changed. */
  ageMs?: number;
}

/** Number of lines a selection covers, ignoring a trailing line it only touches at column 1. */
export function selectionLineCount(selection: SelectionInfo): number {
  if (selection.isEmpty) return 0;
  let endLine = selection.end.line;
  if (selection.end.character === 1 && endLine > selection.start.line) endLine--;
  return endLine - selection.start.line + 1;
}

/** `cursor L12:5 (3s ago)` or `selection L11-14 (4 lines, 3s ago)`. */
export function describeSelection(selection: SelectionInfo, age?: string): string {
  if (selection.isEmpty) {
    const cursor = `cursor ${formatPosition(selection.start.line, selection.start.character)}`;
    return age ? `${cursor} (${age})` : cursor;
  }
  const count = selectionLineCount(selection);
  const endLine = selection.start.line + count - 1;
  const range = count === 1 ? `L${selection.start.line}` : `L${selection.start.line}-${endLine}`;
  return `selection ${range} (${plural(count, "line")}${age ? `, ${age}` : ""})`;
}

export function fenced(text: string, languageId = ""): string {
  let fence = "```";
  while (text.includes(fence)) fence += "`";
  return `${fence}${languageId}\n${text.replace(/\n$/, "")}\n${fence}`;
}

export const AUTO_CONTEXT_SELECTION_MAX_LINES = 20;
export const AUTO_CONTEXT_SELECTION_MAX_BYTES = 2 * 1024;

export interface ContextSummaryInput {
  activeFile?: {
    path: string;
    isDirty: boolean;
    selection?: SelectionInfo;
    counts: { error: number; warning: number };
  };
  failedCommand?: {
    id: string;
    commandLine: string;
    exitCode: number | undefined;
    ageMs: number;
  };
}

export interface ContextSummary {
  /** Identity of the editor part, without ages. Equal keys mean nothing changed. */
  key: string;
  editorLine: string;
  selectionBlock?: string;
  commandLine?: string;
}

/**
 * Build the automatic `[VS Code]` context line. Returns the pieces so the caller can drop the
 * editor part when it equals the last injected one.
 */
export function buildContextSummary(input: ContextSummaryInput): ContextSummary {
  const file = input.activeFile;
  let key = "none";
  let editorLine = "[VS Code] no active file";
  let selectionBlock: string | undefined;
  if (file) {
    const parts = [`active: ${file.path}${file.isDirty ? " (unsaved)" : ""}`];
    const keyParts = [file.path, String(file.isDirty)];
    const selection = file.selection;
    if (selection) {
      keyParts.push(
        `${selection.start.line}:${selection.start.character}-${selection.end.line}:${selection.end.character}`,
      );
      const age = selection.ageMs === undefined ? undefined : formatAge(selection.ageMs);
      parts.push(describeSelection(selection, age));

      if (
        !selection.isEmpty &&
        selectionLineCount(selection) <= AUTO_CONTEXT_SELECTION_MAX_LINES &&
        Buffer.byteLength(selection.text, "utf8") <= AUTO_CONTEXT_SELECTION_MAX_BYTES
      ) {
        selectionBlock = fenced(selection.text, selection.languageId);
        keyParts.push(selection.text);
      }
    }
    const counts = `${plural(file.counts.error, "error")}, ${plural(file.counts.warning, "warning")}`;
    parts.push(counts);
    keyParts.push(counts);
    editorLine = `[VS Code] ${parts.join(" · ")}`;
    key = keyParts.join("|");
  }

  let commandLine: string | undefined;
  if (input.failedCommand) {
    const command = input.failedCommand;
    const exit = command.exitCode === undefined ? "failed" : `exit ${command.exitCode}`;
    const shown =
      command.commandLine.length > 120
        ? `${command.commandLine.slice(0, 119)}…`
        : command.commandLine;
    commandLine = `[VS Code] last failed terminal command [${command.id}] (${exit}, ${formatAge(
      command.ageMs,
    )}): ${shown} — vscode_terminal_output shows its output`;
  }

  return { key, editorLine, selectionBlock, commandLine };
}
