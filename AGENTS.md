# pi-vscode — VS Code Extension for Pi Coding Agent (personal fork)

**Always keep AGENTS.md updated with project status**.

> Personal fork of [pithings/pi-vscode](https://github.com/pithings/pi-vscode). The fork plan is
> [PLAN.md](PLAN.md); all phases are done and verified with the installed `.vsix`. Upstream is the `upstream` git remote.
>
> Identity: publisher `ypashkov`, display name `Pi (ypashkov)`, version `0.1.0`. Command, setting and env
> var names stay `pi-vscode.*` / `PI_VSCODE_*`, so `pi0.pi-vscode` must be uninstalled first. Hosted in
> `yepashkov/pi-vscode` (`origin`; a separate repository, not a GitHub fork).
> Distributed as a `.vsix`: pushing a `v*` tag that matches `package.json` makes CI attach it to a
> GitHub Release. No Marketplace publishing.

## Scope

1. Open Pi in a VS Code terminal tab (status bar button, `Pi: Open`, `Ctrl+Alt+3`) and restore Pi tabs
   after a window reload.
2. Connect Pi to the editor: automatic context, a few direct tools, LSP through codemode, terminal output.

Out of scope: Pi configuration UI, package management, Pi upgrades, Chat panel / `@pi`, Marketplace.

## Architecture

- **Terminal-based**: Pi runs as the terminal's shell process (no shell) with full TUI/PTY support
- **Local IDE bridge**: VS Code starts a localhost HTTP server (`POST /rpc`, token header
  `x-pi-vscode-authorization`) and injects `PI_VSCODE_BRIDGE_URL`, `PI_VSCODE_BRIDGE_TOKEN` and a
  per-terminal `PI_VSCODE_TERMINAL_ID` into each Pi terminal
- **Bundled Pi extension**: `bridge/pi-vscode-bridge.js` is passed with `--extension`. It registers the
  tools, injects the automatic context, keeps the tools active on resume, drives the footer status
  and reports the session file for restore. Every RPC call sends Pi's `cwd` so relative paths resolve
  against it first
- **Tool results**: VS Code returns `{ text, details }`. `text` is compact model-facing text, `details`
  is structured data for rendering
- **Positions**: all tool input and output is 1-based (`L12:5`). The footer `getStatus` payload stays
  0-based internally

## Source Files

- `src/extension.ts` — Activation: bridge, session tracker, status bar, `pi-vscode.open`,
  `pi-vscode.openInNewWindow`, terminal profile
- `src/pi.ts` — Pi binary resolution, install prompt (pi.dev installer or npm
  `@earendil-works/pi-coding-agent`), launch args (`--extension`), bridge env
- `src/_resolve.ts` — Pure Pi binary lookup (custom path, workspace `node_modules/.bin`, global dirs, `PATH`)
- `src/terminal.ts` — Terminal creation and placement, launch cwd (active file's workspace folder,
  else first folder), session-file header `cwd` for restores, optional editor-group lock
- `src/sessions.ts` — Per-terminal Pi session tracking and restore on activation (workspaceState)
- `src/constants.ts` — Terminal title, bridge path
- `src/bridge/server.ts` — HTTP server, auth, selection tracking, creates terminal recorder and
  reveal highlighter
- `src/bridge/handlers.ts` — RPC methods (see below)
- `src/bridge/format.ts` — Pure text formatting: path relativization, grouping by file, limits and
  `+N more`, diagnostics/locations rendering, automatic context line. No `vscode` import (unit-tested)
- `src/bridge/serialize.ts` — VS Code objects → plain items (diagnostics, locations with line previews,
  symbols, hover text), selection capture for state and footer
- `src/bridge/terminal-buffer.ts` — Pure terminal recording: ANSI stripping, carriage returns,
  alternate-screen detection, per-command line buffer, per-terminal ring buffers, output formatting
  (unit-tested)
- `src/bridge/terminal-output.ts` — Shell integration subscription (`onDidStart/EndTerminalShellExecution`,
  `execution.read()` called immediately), skips Pi's own terminals and ignored commands
- `src/bridge/reveal.ts` — Temporary highlight decoration for `vscode_reveal`
- `src/bridge/state.ts` / `types.ts` — Bridge state (latest selection and when it changed, code
  action cache with short ids `a1…`, recorder, highlighter) and types
- `src/bridge/utils.ts` — Path resolution (absolute, `folder/rel`, Pi cwd, workspace folders), 1-based
  range/position parsing, param readers
- `bridge/pi-vscode-bridge.js` — Bundled Pi extension
- `test/*.test.ts` — vitest unit tests (`_resolve`, `format`, `terminal-buffer`)
- `test/e2e/` — Manual end-to-end harnesses (isolated VS Code instance; Pi with a scripted model)

## RPC methods (`src/bridge/handlers.ts`)

| Method                  | Used by                                  |
| ----------------------- | ---------------------------------------- |
| `getStatus`             | Footer status (0-based payload)          |
| `reportTerminalSession` | Session restore map                      |
| `getContextSummary`     | Automatic context (`before_agent_start`) |
| `getContext`            | `vscode_context`                         |
| `getDiagnostics`        | `vscode_diagnostics`                     |
| `reveal`                | `vscode_reveal`                          |
| `getTerminalOutput`     | `vscode_terminal_output`                 |
| `getTerminalCommands`   | List only (not bound to a tool)          |
| `lsp`                   | `vscode_lsp` (codemode)                  |
| `codeActions`           | `vscode_code_actions` (codemode)         |
| `format`                | `vscode_format` (codemode)               |

## Tools

- Direct (declared to the model): `vscode_context`, `vscode_diagnostics`, `vscode_reveal`,
  `vscode_terminal_output` (~570 tokens of declarations)
- Codemode-only (`exposure: "codemode"`, namespace `vscode`): `vscode_lsp`, `vscode_code_actions`,
  `vscode_format`
- All tools carry `annotations`. Code actions and format are `executionMode: "sequential"` and not
  read-only
- Code actions and format save files that were clean before the edit. Code action commands are
  awaited for at most 5 s (some open pickers)

## Behavior notes

- **Active file**: while the Pi terminal has focus there is no active text editor, so the bridge uses
  the latest observed selection, unless that file's tab was closed (then the first visible editor)
- **Automatic context**: one hidden `vscode-context` custom message per user prompt, skipped when the
  editor key (file, dirty flag, selection, selected text, counts; not the age) is unchanged. Selections
  ≤ 20 lines and ≤ 2 KB are included as a fenced block. The last failed terminal command is added once
  if it is still the latest command in its terminal and ended in the last 30 minutes. Disabled with
  `pi-vscode.autoContext`
- **System prompt**: the bridge sets its instructions as the `vscode` prompt section
  (`systemPromptOptions.sections.vscode`) in `before_agent_start`. Do not pass `--append-system-prompt`:
  with that flag Pi skips `APPEND_SYSTEM.md`, so the user's global instructions are lost
- **Resume fix**: Pi restores the transcript's tool set on resume. The bridge re-adds `DIRECT_TOOLS` on
  `session_start`, `session_tree` and `before_agent_start`
- **Terminal output**: 20 commands per terminal, 10 terminals, last 200 lines per command, lines capped
  at 2000 chars, memory only. Alternate-screen switch → `fullscreen: output not recorded`. VS Code can
  drop the tail of very large output bursts
- **Reveal**: opens the file in an editor group that isn't showing a terminal, with `preserveFocus`,
  selects the first range, highlights all ranges (theme `editor.findMatchHighlightBackground`, labels as
  `after` text). Cleared on the next reveal, on edit, or after 60 s
- **Sessions**: on `session_start` the bridge reports `{terminalId, sessionFile}`. VS Code stores the map
  in `workspaceState` (`pi-vscode.terminalSessions`) and recreates terminals with `--session <file>` on
  activation, in the session header's `cwd`. Terminals closed explicitly are removed; missing files are
  pruned
- **Footer**: `ctx.ui.setStatus("pi-vscode", …)` refreshed every 1.5 s with file, cursor/selection,
  language, dirty marker and diagnostic counts

## Settings

`pi-vscode.path`, `pi-vscode.lockEditorGroup` (false), `pi-vscode.autoContext` (true),
`pi-vscode.terminalOutput.enabled` (true), `pi-vscode.terminalOutput.ignoreCommands` ([]).

## Build

- Source is ESM (`"type": "module"`), bundled with rolldown to `dist/extension.cjs` (external: vscode)
- Tooling: `tsgo` (typecheck), `oxlint` + `oxfmt` (lint/format), `vitest` (tests)
- `pnpm build` / `pnpm dev` (watch) / `pnpm package` / `pnpm test` (lint + typecheck + vitest)
- `rolldown.config.ts` should not use unsupported `output.clean`; keep output config minimal

## Pre-commit Checks

After finalizing changes, always run:

- `pnpm fmt`: auto-fix lint and formatting
- `pnpm typecheck`: ensure no type errors
- `npx vitest run` when touching `format.ts`, `terminal-buffer.ts` or `_resolve.ts`

## Icons

See [.agents/docs/icons.md](.agents/docs/icons.md)
