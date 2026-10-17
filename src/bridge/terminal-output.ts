import * as vscode from "vscode";
import { TERMINAL_TITLE } from "../constants.ts";
import { type CommandRecord, commandName, TerminalHistory } from "./terminal-buffer.ts";

/**
 * Records commands run in VS Code shell terminals through the shell integration API, in memory
 * only. Pi's own terminals are skipped: they run `pi` without a shell, so they produce no events.
 */
export interface TerminalRecorder {
  history: TerminalHistory;
  enabled(): boolean;
}

function isOwnTerminal(terminal: vscode.Terminal): boolean {
  if (terminal.name === TERMINAL_TITLE) return true;
  const options = terminal.creationOptions as vscode.TerminalOptions | undefined;
  return !!options?.env?.PI_VSCODE_TERMINAL_ID;
}

function config() {
  return vscode.workspace.getConfiguration("pi-vscode.terminalOutput");
}

export function createTerminalRecorder(context: vscode.ExtensionContext): TerminalRecorder {
  const history = new TerminalHistory();
  const terminalKeys = new WeakMap<vscode.Terminal, string>();
  const records = new WeakMap<vscode.TerminalShellExecution, CommandRecord>();
  let nextTerminalKey = 1;
  const enabled = () => config().get<boolean>("enabled", true);

  const keyFor = (terminal: vscode.Terminal) => {
    let key = terminalKeys.get(terminal);
    if (!key) {
      key = `t${nextTerminalKey++}`;
      terminalKeys.set(terminal, key);
    }
    return key;
  };

  context.subscriptions.push(
    vscode.window.onDidStartTerminalShellExecution((event) => {
      if (!enabled() || isOwnTerminal(event.terminal)) return;
      const commandLine = event.execution.commandLine.value.trim();
      const ignored = config().get<string[]>("ignoreCommands", []);
      if (ignored.includes(commandName(commandLine))) return;

      // read() must be called right away, or output written before the first read is lost.
      const stream = event.execution.read();
      const record = history.start({
        terminalKey: keyFor(event.terminal),
        terminalName: event.terminal.name,
        commandLine,
        cwd: event.execution.cwd?.fsPath ?? event.shellIntegration.cwd?.fsPath,
      });
      records.set(event.execution, record);
      void (async () => {
        try {
          for await (const data of stream) {
            record.output.append(data);
            if (record.output.fullscreen) break;
          }
        } catch {}
        record.output.finish();
      })();
    }),
    vscode.window.onDidEndTerminalShellExecution((event) => {
      const record = records.get(event.execution);
      if (!record) return;
      history.end(record, event.exitCode);
    }),
  );

  return { history, enabled };
}
