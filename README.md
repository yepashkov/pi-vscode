# pi-vscode

> **Personal fork** of [pithings/pi-vscode](https://github.com/pithings/pi-vscode). It is not published
> to any marketplace. Build it locally and install the `.vsix`. See [PLAN.md](PLAN.md) for the reasoning.

A lean VS Code extension for the [Pi coding agent](https://pi.dev/). It does two things:

1. **Opens Pi** in a VS Code terminal tab from the status bar button, the `Pi: Open` command or
   `Ctrl+Alt+3`, and restores Pi tabs after a window reload.
2. **Connects Pi to the editor**, so the agent knows which file, selection, diagnostics and terminal
   errors you are looking at without being told.

Pi itself is configured through `~/.pi/agent/*.json` and updated with `pi update`. This extension
has no configuration UI, package manager, upgrade command or Chat panel.

## Requirements

- Pi installed (`curl -fsSL https://pi.dev/install.sh | sh`, or
  `npm install -g --ignore-scripts @earendil-works/pi-coding-agent`)
- VS Code 1.110 or newer

## Install

Uninstall the upstream extension first. It uses the same command ids:
`code --uninstall-extension pi0.pi-vscode`.

From the latest GitHub Release (any OS, needs the `gh` CLI logged in to this private repo):

```bash
gh release download -R yepashkov/pi-vscode -p '*.vsix' --clobber
code --install-extension pi-vscode-*.vsix --force
```

From source (needs Node and pnpm):

```bash
pnpm install
pnpm package                                # builds pi-vscode-<version>.vsix
code --install-extension pi-vscode-*.vsix --force
```

Then reload the VS Code window. On macOS, if `code` isn't found, run "Shell Command: Install 'code'
command in PATH" from the Command Palette. The shortcut there is `Ctrl+Option+3`.

## Releasing

Bump `version` in `package.json`, commit, then tag and push:

```bash
git tag v0.1.1 && git push origin main v0.1.1
```

CI builds the `.vsix` and attaches it to a GitHub Release. The tag must match `package.json`.

To pull in upstream changes: `git fetch upstream && git merge upstream/main`.

## Commands

| Command                  | Keybinding   | Description                                    |
| ------------------------ | ------------ | ---------------------------------------------- |
| `Pi: Open`               | `Ctrl+Alt+3` | Open a Pi terminal beside the editor           |
| `Pi: Open in New Window` | —            | Open a Pi terminal and move it to a new window |

New Pi terminals start in the workspace folder of the active file (falling back to the first
workspace folder). Restored sessions start in the directory recorded in their session file.

## Settings

| Setting                                   | Default | Description                                                                  |
| ----------------------------------------- | ------- | ---------------------------------------------------------------------------- |
| `pi-vscode.path`                          | `""`    | Absolute path to the `pi` binary. Empty means auto-detect                    |
| `pi-vscode.lockEditorGroup`               | `false` | Lock the editor group after opening Pi in it                                 |
| `pi-vscode.autoContext`                   | `true`  | Add a hidden editor-context line before each prompt (see below)              |
| `pi-vscode.terminalOutput.enabled`        | `true`  | Record recent commands and output from VS Code shell terminals (memory only) |
| `pi-vscode.terminalOutput.ignoreCommands` | `[]`    | Commands never recorded, matched against the first word (e.g. `ssh`, `op`)   |

## How Pi sees the editor

Each Pi terminal loads a bundled Pi extension (`bridge/pi-vscode-bridge.js`) that talks to VS Code
over a localhost HTTP bridge protected by a per-window token. Output is compact text with
workspace-relative paths (`folder/path` in multi-root workspaces), 1-based `L12:5` positions and
results grouped by file. Long results end with `+N more`.

### Automatic context

Before each prompt, Pi gets a hidden line like this:

```
[VS Code] active: src/agent.py · selection L11 (1 line, 12s ago) · 2 errors, 0 warnings
```

A selection of up to 20 lines and 2 KB is included as a fenced block. If a command in a VS Code
terminal failed in the last 30 minutes and is still the latest command in that terminal, a second
line names it. The line is skipped when nothing has changed since the last one. Questions like
"what's wrong with this line?" need no tool call.

### Tools declared to the model

| Tool                     | What it does                                                                                                                                     |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `vscode_context`         | Workspace folders, active file, exact selection (with text) or cursor, open editors with unsaved flags and counts                                |
| `vscode_diagnostics`     | `{ file?, scope?: active \| open \| workspace, severity?: error \| warning \| all }`. Default: active file, errors and warnings                  |
| `vscode_reveal`          | `{ file, ranges: [{ start, end?, label? }] }`. Opens the file outside Pi's editor group, selects the first range, highlights all ranges for 60 s |
| `vscode_terminal_output` | Recent shell commands with exit codes, plus the output of one (`id`, else the last failed, else the latest)                                      |

### Codemode-only tools (`vscode` namespace)

These are not declared to the model. Pi's `codemode` tool lists them and scripts call them, e.g.
`await tools.vscode_lsp({ op: "references", file: "src/a.ts", line: 3, character: 5 })`.

| Tool                  | What it does                                                                                                                                                                                              |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vscode_lsp`          | `op`: `definition`, `type_definition`, `implementation`, `declaration`, `references`, `hover` (at `file`/`line`/`character`, defaulting to the cursor), `document_symbols`, `workspace_symbols` (`query`) |
| `vscode_code_actions` | `{ action: "list", file, range? }` returns short ids (`a1`, …). `{ action: "apply", id }` applies one                                                                                                     |
| `vscode_format`       | `{ file, range? }` runs the VS Code formatter                                                                                                                                                             |

Code actions and formatting save files that had no unsaved changes before, so the disk matches what
Pi reads. Files with unsaved changes are left unsaved. A code action whose command opens a picker
returns after 5 seconds and says that it is still waiting for input.

### Resuming sessions

Pi restores the tool set saved in a session's transcript, which drops tools that the session never
had (for example, a session started in a plain terminal). The bridge re-adds its tools on session
start, after `/tree` navigation and before each run, so `/resume`, `--continue` and window-reload
restore all work without `/reload`.

### Footer

Pi's footer shows the active VS Code file, cursor or selection, language, an unsaved marker and
diagnostic counts, refreshed every 1.5 seconds.

## Terminal output

Commands are recorded through VS Code's shell integration API (on by default for bash, zsh, fish and
pwsh), from the moment the extension starts. For each terminal the extension keeps the last 20
commands and the last 200 lines of each, with ANSI sequences stripped, in memory only. Full-screen
programs (`vim`, `less`, `htop`, `pi`) are detected by their alternate-screen switch and marked
`fullscreen: output not recorded`. Pi's own terminals run without a shell and are never recorded.

Known limitation: for commands that print a very large amount of output in a burst, VS Code may end
the output stream before delivering the last few hundred lines.

## Development

```bash
pnpm build      # bundle to dist/extension.cjs
pnpm dev        # watch
pnpm test       # lint + typecheck + vitest
pnpm fmt        # oxlint --fix + oxfmt
pnpm package    # .vsix
```

`test/e2e/` has two manual end-to-end harnesses: one runs the extension in an isolated VS Code
instance and calls the bridge over HTTP, the other runs Pi with a scripted model against a mock
bridge. See [test/e2e/README.md](test/e2e/README.md).

## License

MIT
