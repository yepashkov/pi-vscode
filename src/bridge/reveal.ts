import * as vscode from "vscode";

const HIGHLIGHT_TIMEOUT_MS = 60_000;

export interface RevealHighlighter {
  /** Highlight ranges in an editor, replacing any previous highlight. */
  highlight(editor: vscode.TextEditor, ranges: { range: vscode.Range; label?: string }[]): void;
  clear(): void;
}

/**
 * Temporary highlight for `vscode_reveal`. Cleared on the next reveal, when the document is edited,
 * or after 60 seconds.
 */
export function createRevealHighlighter(context: vscode.ExtensionContext): RevealHighlighter {
  const decoration = vscode.window.createTextEditorDecorationType({
    backgroundColor: new vscode.ThemeColor("editor.findMatchHighlightBackground"),
    overviewRulerColor: new vscode.ThemeColor("editorOverviewRuler.findMatchForeground"),
    overviewRulerLane: vscode.OverviewRulerLane.Center,
    rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
  });

  let current: { editor: vscode.TextEditor; uri: string } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const clear = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    current?.editor.setDecorations(decoration, []);
    current = undefined;
  };

  context.subscriptions.push(
    decoration,
    { dispose: clear },
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (
        current &&
        event.contentChanges.length > 0 &&
        event.document.uri.toString() === current.uri
      ) {
        clear();
      }
    }),
  );

  return {
    highlight(editor, ranges) {
      clear();
      if (ranges.length === 0) return;
      const options: vscode.DecorationOptions[] = ranges.map(({ range, label }) => {
        // Empty ranges (a bare position) highlight the whole line so they stay visible.
        const shown = range.isEmpty ? editor.document.lineAt(range.start.line).range : range;
        return {
          range: shown,
          hoverMessage: label,
          renderOptions: label
            ? {
                after: {
                  contentText: ` ◂ ${label}`,
                  color: new vscode.ThemeColor("editorCodeLens.foreground"),
                  fontStyle: "italic",
                  margin: "0 0 0 1em",
                },
              }
            : undefined,
        };
      });
      editor.setDecorations(decoration, options);
      current = { editor, uri: editor.document.uri.toString() };
      timer = setTimeout(clear, HIGHLIGHT_TIMEOUT_MS);
    },
    clear,
  };
}
