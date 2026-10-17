import { closeSync, existsSync, openSync, readSync } from "node:fs";
import * as vscode from "vscode";
import { TERMINAL_TITLE } from "./constants.ts";
import { createPiEnvironment, createPiShellArgs, ensurePiBinary } from "./pi.ts";

export async function createNewTerminal(options: {
  extensionUri: vscode.Uri;
  bridgeConfig?: { url: string; token: string };
  extraArgs?: string[];
  terminalId?: string;
  sessionFile?: string;
}): Promise<vscode.Terminal | undefined> {
  const piPath = await ensurePiBinary();
  if (!piPath) return undefined;

  const cwd = (options.sessionFile && readSessionCwd(options.sessionFile)) || resolveLaunchCwd();
  const viewColumn = findPiColumn() ?? findUnusedColumn() ?? vscode.ViewColumn.Beside;
  const extraArgs = options.sessionFile
    ? ["--session", options.sessionFile, ...(options.extraArgs ?? [])]
    : options.extraArgs;
  const shellArgs = createPiShellArgs(options.extensionUri, { extraArgs });

  const baseEnv = createPiEnvironment(options.bridgeConfig);
  const env = options.terminalId
    ? { ...baseEnv, PI_VSCODE_TERMINAL_ID: options.terminalId }
    : baseEnv;

  const terminal = vscode.window.createTerminal({
    name: TERMINAL_TITLE,
    shellPath: piPath,
    shellArgs: shellArgs.length > 0 ? shellArgs : undefined,
    location: { viewColumn },
    isTransient: true,
    cwd,
    env,
    iconPath: {
      light: vscode.Uri.joinPath(options.extensionUri, "assets", "logo-light.svg"),
      dark: vscode.Uri.joinPath(options.extensionUri, "assets", "logo.svg"),
    },
  });

  if (vscode.workspace.getConfiguration("pi-vscode").get<boolean>("lockEditorGroup", false)) {
    void vscode.commands.executeCommand("workbench.action.lockEditorGroup");
  }
  return terminal;
}

/**
 * Working directory for a new Pi terminal: the workspace folder of the active (or first visible)
 * file editor, then the first workspace folder, then none.
 */
export function resolveLaunchCwd(): string | undefined {
  const editor =
    vscode.window.activeTextEditor ??
    vscode.window.visibleTextEditors.find((entry) => entry.document.uri.scheme === "file");
  const folder = editor ? vscode.workspace.getWorkspaceFolder(editor.document.uri) : undefined;
  return (folder ?? vscode.workspace.workspaceFolders?.[0])?.uri.fsPath;
}

/** The `cwd` recorded in a Pi session file header, if it still exists. */
function readSessionCwd(sessionFile: string): string | undefined {
  try {
    const buffer = Buffer.alloc(16 * 1024);
    const fd = openSync(sessionFile, "r");
    let bytes = 0;
    try {
      bytes = readSync(fd, buffer, 0, buffer.length, 0);
    } finally {
      closeSync(fd);
    }
    const firstLine = buffer.toString("utf8", 0, bytes).split("\n", 1)[0] ?? "";
    const header = JSON.parse(firstLine) as { type?: string; cwd?: unknown };
    if (header.type !== "session" || typeof header.cwd !== "string") return undefined;
    return existsSync(header.cwd) ? header.cwd : undefined;
  } catch {
    return undefined;
  }
}

function findPiColumn(): vscode.ViewColumn | undefined {
  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) {
      if (tab.input instanceof vscode.TabInputTerminal && tab.label === TERMINAL_TITLE) {
        return group.viewColumn;
      }
    }
  }
  return undefined;
}

function findUnusedColumn(): vscode.ViewColumn | undefined {
  const used = new Set<vscode.ViewColumn>();
  for (const group of vscode.window.tabGroups.all) {
    if (group.viewColumn !== undefined) used.add(group.viewColumn);
  }
  for (let column = vscode.ViewColumn.One; column <= vscode.ViewColumn.Nine; column++) {
    if (!used.has(column)) return column;
  }
  return undefined;
}
