export const TERMINAL_TITLE = "PI Code";

export const BRIDGE_EXTENSION_PATH = "bridge/pi-vscode-bridge.js";

export const BRIDGE_BOOTSTRAP_LINES = [
  [
    "You are running inside VS Code with a live editor bridge. Lines and columns in bridge input and output are 1-based.",
    "A user message may be followed by a hidden `[VS Code]` context line: the active file, the selection or cursor and how long ago it was made, diagnostic counts, and sometimes the selected text or the last failed terminal command. Use it to resolve what the user means by 'this', 'here' or 'that error' before calling tools.",
  ].join(" "),
  [
    "Bridge tools:",
    "`vscode_context` for open editors, workspace folders and the exact selection;",
    "`vscode_diagnostics` for IDE errors and warnings (check it after edits instead of running a separate type checker);",
    "`vscode_reveal` to open a file and highlight ranges when showing the user code;",
    "`vscode_terminal_output` for recent commands and output from the user's VS Code terminals.",
  ].join(" "),
  'LSP operations are codemode-only tools in the `vscode` namespace: `vscode_lsp` (definition, type_definition, implementation, declaration, references, hover, document_symbols, workspace_symbols), `vscode_code_actions` (list/apply quick fixes) and `vscode_format`. Call them from a `codemode` script, e.g. `await tools.vscode_lsp({ op: "references", file, line, character })`.',
];
