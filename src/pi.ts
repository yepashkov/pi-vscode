import { accessSync, constants } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import { BRIDGE_BOOTSTRAP_LINES, BRIDGE_EXTENSION_PATH } from "./constants.ts";
import { resolvePiBinary } from "./_resolve.ts";

const PI_PACKAGE = "@earendil-works/pi-coding-agent";
const INSTALL_DOCS_URL = "https://pi.dev";

let piExistsCache: boolean | undefined;

export function findPiBinary(): string {
  const config = vscode.workspace.getConfiguration("pi-vscode");
  return resolvePiBinary({
    customPath: config.get<string>("path") || undefined,
    workspaceDirs: (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath),
  });
}

export async function ensurePiBinary(): Promise<string | undefined> {
  const piPath = findPiBinary();

  if (piExistsCache === undefined) {
    try {
      accessSync(piPath, process.platform === "win32" ? constants.F_OK : constants.X_OK);
      piExistsCache = true;
    } catch {
      piExistsCache = false;
    }
  }

  if (piExistsCache) return piPath;

  const installScript =
    process.platform === "win32"
      ? 'powershell -c "irm https://pi.dev/install.ps1 | iex"'
      : "curl -fsSL https://pi.dev/install.sh | sh";
  const installNpm = `npm install -g --ignore-scripts ${PI_PACKAGE}`;

  const action = await vscode.window.showErrorMessage(
    "Pi binary not found. Install it, or set `pi-vscode.path`.",
    "Install script",
    "Install with npm",
    "Docs",
  );
  if (action === "Docs") {
    void vscode.env.openExternal(vscode.Uri.parse(INSTALL_DOCS_URL));
  } else if (action) {
    piExistsCache = undefined;
    const terminal = vscode.window.createTerminal({ name: "Install Pi" });
    terminal.show();
    terminal.sendText(action === "Install script" ? installScript : installNpm);
  }
  return undefined;
}

export function createPiShellArgs(
  extensionUri: vscode.Uri,
  options: { extraArgs?: string[] } = {},
): string[] {
  const args: string[] = ["--extension", join(extensionUri.fsPath, BRIDGE_EXTENSION_PATH)];
  if (BRIDGE_BOOTSTRAP_LINES.length > 0) {
    args.push("--append-system-prompt", BRIDGE_BOOTSTRAP_LINES.join("\n\n"));
  }
  if (options.extraArgs?.length) args.push(...options.extraArgs);
  return args;
}

export function createPiEnvironment(
  bridgeConfig: { url: string; token: string } | undefined,
): Record<string, string> | undefined {
  if (!bridgeConfig) return undefined;
  return {
    PI_VSCODE_BRIDGE_URL: bridgeConfig.url,
    PI_VSCODE_BRIDGE_TOKEN: bridgeConfig.token,
  };
}
