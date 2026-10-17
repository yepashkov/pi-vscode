import type { Server } from "node:http";
import * as vscode from "vscode";
import type { RevealHighlighter } from "./reveal.ts";
import type { TerminalRecorder } from "./terminal-output.ts";

/** 0-based selection snapshot, kept as the "latest selection" while focus is in a terminal. */
export interface BridgeSelection {
  text: string;
  isEmpty: boolean;
  filePath: string;
  fileUri: string;
  languageId: string;
  start: { line: number; character: number };
  end: { line: number; character: number };
}

export interface BridgeSelectionStatus {
  isEmpty: boolean;
  filePath: string;
  fileUri: string;
  languageId: string;
  start: { line: number; character: number };
  end: { line: number; character: number };
  selectedLineCount: number;
  selectedCharacterCount?: number;
}

export interface BridgeDiagnosticSummary {
  errors: number;
  warnings: number;
  infos: number;
  hints: number;
}

export interface BridgeEditorInfo {
  filePath: string;
  fileUri: string;
  languageId: string;
  isDirty: boolean;
  viewColumn?: vscode.ViewColumn;
  isActive: boolean;
}

export interface CachedCodeAction {
  action: vscode.CodeAction | vscode.Command;
  filePath: string;
}

export interface BridgeContext {
  server: Server;
  url: string;
  token: string;
  dispose(): Promise<void>;
}

export interface RpcRequest {
  method?: string;
  params?: Record<string, unknown>;
}

/** Result of a tool-facing RPC method: compact text for the model plus structured details. */
export interface ToolResult {
  text: string;
  details?: unknown;
}

export interface BridgeState {
  latestSelection: BridgeSelection | undefined;
  /** Date.now() when the latest selection last changed. */
  selectionChangedAt: number | undefined;
  codeActions: Map<string, CachedCodeAction>;
  terminals: TerminalRecorder | undefined;
  highlighter: RevealHighlighter | undefined;
  setLatestSelection(selection: BridgeSelection | undefined): void;
  cacheCodeAction(action: vscode.CodeAction | vscode.Command, filePath: string): string;
  reportTerminalSession(terminalId: string, sessionFile: string): void;
}
