import { existsSync } from "node:fs";
import { posix, win32 } from "node:path";
import * as vscode from "vscode";
import type { FolderInfo } from "./format.ts";

export function getFolderInfos(): FolderInfo[] {
  return (vscode.workspace.workspaceFolders ?? [])
    .filter((folder) => folder.uri.scheme === "file")
    .map((folder) => ({ name: folder.name, path: folder.uri.fsPath }));
}

export function isAbsolutePath(filePath: string): boolean {
  return posix.isAbsolute(filePath) || win32.isAbsolute(filePath);
}

/**
 * Resolve a tool-supplied path. Accepts absolute paths, `folder/rel` paths (multi-root), paths
 * relative to Pi's cwd, and paths relative to any workspace folder. Prefers candidates that exist.
 */
export function resolveFilePath(filePath: string, cwd?: string): string {
  const input = filePath.startsWith("file://") ? vscode.Uri.parse(filePath).fsPath : filePath;
  if (isAbsolutePath(input)) return input;

  const folders = getFolderInfos();
  const api = (folders[0]?.path ?? cwd ?? "").includes("\\") ? win32 : posix;
  const candidates: string[] = [];

  const [head, ...rest] = input.split(/[\\/]/);
  if (folders.length > 1 && rest.length > 0) {
    const named = folders.find((folder) => folder.name === head);
    if (named) candidates.push(api.resolve(named.path, ...rest));
  }
  if (cwd) candidates.push(api.resolve(cwd, input));
  for (const folder of folders) candidates.push(api.resolve(folder.path, input));

  const existing = candidates.find((candidate) => existsSync(candidate));
  if (existing) return existing;
  const fallback = candidates[0];
  if (!fallback) {
    throw new Error(`Cannot resolve relative path without a workspace folder: ${filePath}`);
  }
  return fallback;
}

export function getFileUri(filePath: string, cwd?: string): vscode.Uri {
  return vscode.Uri.file(resolveFilePath(filePath, cwd));
}

export function readOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function readRequiredString(value: unknown, name: string): string {
  if (typeof value !== "string" || value.length === 0)
    throw new Error(`Missing required parameter: ${name}`);
  return value;
}

export function readOptionalNumber(value: unknown): number | undefined {
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function readOptionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

/** Convert a 1-based line (and optional 1-based column) from tool input to a 0-based Position. */
export function toPosition(line: number, character = 1): vscode.Position {
  if (line < 1) throw new Error(`Lines are 1-based; got ${line}`);
  return new vscode.Position(Math.floor(line) - 1, Math.max(0, Math.floor(character) - 1));
}

interface PointInput {
  line: number;
  character?: number;
}

function readPoint(value: unknown, name: string): PointInput | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "number") return { line: value };
  if (typeof value !== "object") throw new Error(`Invalid ${name}`);
  const record = value as Record<string, unknown>;
  const line = readOptionalNumber(record.line);
  if (line === undefined) throw new Error(`Missing ${name}.line`);
  return { line, character: readOptionalNumber(record.character) };
}

/**
 * Read a 1-based range `{ start: { line, character? }, end?: { line, character? } }`. A missing
 * start column means column 1; a missing end column means the end of that line; a missing end
 * means the end of the start line.
 */
export function readRange(
  value: unknown,
  document: vscode.TextDocument | undefined,
  name = "range",
): vscode.Range | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object") throw new Error(`Invalid ${name}`);
  const record = value as Record<string, unknown>;
  const start = readPoint(record.start, `${name}.start`);
  if (!start) throw new Error(`Missing ${name}.start`);
  const end = readPoint(record.end, `${name}.end`) ?? { line: start.line };
  const startPos = toPosition(start.line, start.character ?? 1);
  let endPos: vscode.Position;
  if (end.character !== undefined) {
    endPos = toPosition(end.line, end.character);
  } else {
    const endLine = Math.floor(end.line) - 1;
    const length =
      document && endLine < document.lineCount
        ? document.lineAt(Math.max(0, endLine)).text.length
        : 0;
    endPos = new vscode.Position(Math.max(0, endLine), length);
  }
  const range = new vscode.Range(startPos, endPos);
  return document ? document.validateRange(range) : range;
}

/** 0-based VS Code position to 1-based plain object. */
export function oneBased(position: vscode.Position): { line: number; character: number } {
  return { line: position.line + 1, character: position.character + 1 };
}

export function oneBasedRange(range: vscode.Range) {
  return { start: oneBased(range.start), end: oneBased(range.end) };
}

export function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function openDocument(uri: vscode.Uri): Promise<vscode.TextDocument> {
  return (
    vscode.workspace.textDocuments.find((entry) => entry.uri.toString() === uri.toString()) ??
    (await vscode.workspace.openTextDocument(uri))
  );
}
