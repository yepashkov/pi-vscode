import type { BridgeSelection, BridgeState } from "./types.ts";

const MAX_CODE_ACTIONS = 100;

function sameSelection(a: BridgeSelection | undefined, b: BridgeSelection | undefined): boolean {
  if (!a || !b) return a === b;
  return (
    a.fileUri === b.fileUri &&
    a.start.line === b.start.line &&
    a.start.character === b.start.character &&
    a.end.line === b.end.line &&
    a.end.character === b.end.character
  );
}

export function createBridgeState(
  initialSelection: BridgeState["latestSelection"],
  onTerminalSession?: (terminalId: string, sessionFile: string) => void,
): BridgeState {
  let nextCodeActionId = 1;
  return {
    latestSelection: initialSelection,
    selectionChangedAt: initialSelection ? Date.now() : undefined,
    codeActions: new Map(),
    terminals: undefined,
    highlighter: undefined,
    setLatestSelection(selection) {
      if (!selection) return;
      if (!sameSelection(this.latestSelection, selection)) this.selectionChangedAt = Date.now();
      this.latestSelection = selection;
    },
    cacheCodeAction(action, filePath) {
      const id = `a${nextCodeActionId++}`;
      this.codeActions.set(id, { action, filePath });
      while (this.codeActions.size > MAX_CODE_ACTIONS) {
        const oldest = this.codeActions.keys().next().value;
        if (!oldest) break;
        this.codeActions.delete(oldest);
      }
      return id;
    },
    reportTerminalSession(terminalId, sessionFile) {
      onTerminalSession?.(terminalId, sessionFile);
    },
  };
}
