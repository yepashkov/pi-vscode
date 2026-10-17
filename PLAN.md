# Fork plan: a lean, editor-aware Pi for VS Code

Personal fork of [`pithings/pi-vscode`](https://github.com/pithings/pi-vscode) (v0.0.9, commit `8761b3c`).
Upstream is the `upstream` git remote. There is no `origin` yet. Add one if this becomes a GitHub fork.

## Summary

The fork does two things:

1. **Opens Pi** in a VS Code terminal tab through a status bar button, a command and a shortcut, and restores Pi tabs after a window reload.
2. **Connects Pi to the editor**, so the agent knows what the user is looking at without being told.

Everything else goes: Pi configuration, package management, upgrades and the Chat panel. Pi is configured
through `~/.pi/agent/*.json` and updated by Pi itself.

| Area                           | Today (upstream)                            | After this plan                                         |
| ------------------------------ | ------------------------------------------- | ------------------------------------------------------- |
| Tools declared to the model    | 25 (~3,200 tokens per request)              | 4 direct + 3 codemode-only                              |
| "What's wrong with this line?" | 2 tool calls                                | 0 tool calls (automatic context)                        |
| Tool output                    | raw VS Code JSON, duplicated paths and URIs | compact text, workspace-relative paths, grouped by file |
| Diagnostics default            | whole workspace, all severities             | active file, errors and warnings                        |
| Resuming a session in VS Code  | needs `/reload` before the tools reappear   | tools come back automatically                           |
| Terminal errors                | not visible                                 | last commands and output from VS Code shell terminals   |
| "Show me"                      | `vscode_open_file`, one range               | `vscode_reveal`, several highlighted ranges             |

## Background and evidence

- **Resume bug.** When resuming a session, Pi 1.3.0 restores the tool loadout saved in the transcript
  (`AgentSession._restoreToolsFromTranscript`, `dist/core/agent-session.js`) and ignores tools that
  are newly registered. A session last run in a plain terminal therefore has no `vscode_*` tools when
  resumed in VS Code. Only `/reload` brings them back, because it activates all extension tools.
  Pi emits `session_start` with `reason: "startup" | "reload" | "new" | "resume" | "fork"` after the
  restore, so the bridge can activate its tools there with `pi.setActiveTools()`.
- **Tool exposure** (Pi docs, `extensions.md` › Tool exposure): `direct` tools are declared to the
  model. `codemode` tools are callable whenever registered and listed by the `codemode` tool, but not
  declared to the model. Because they don't depend on the active set, they are also unaffected by
  the resume bug.
- **Prior art in other forks:**
  - `l4place0/pi-vscode`: compact responses grouped by file, active-file error/warning defaults,
    byte budgets. Good ideas for output, but too much machinery to adopt wholesale.
  - `JohnnyZ93/pi-agent-studio`: cut the tools down to 1 plus slash commands. Too far for us, since
    the goal is for the agent to look things up itself.
  - `0xff26b9a8/pi-vscode`: starts Pi in the active file's workspace folder.
  - `Armer7/pi-vscode`, `andjo/pi-vscode`: option to stop locking the editor group, and the current
    Pi package name.
- **Terminal output API.** The stable VS Code shell integration API (`window.onDidStartTerminalShellExecution`,
  `onDidEndTerminalShellExecution`, `execution.read()`) gives the command line, cwd, output stream
  and exit code. `read()` must be called right away in the start event, or output is lost. Pi tabs
  run `pi` with no shell, so they never produce shell-integration events.

## Decisions

1. **Identity.** Publisher `ypashkov`, name `pi-vscode`, display name `Pi (ypashkov)`, version `0.1.0`.
   Command, setting and env var names stay `pi-vscode.*` / `PI_VSCODE_*` so upstream diffs stay
   readable. Because of that, **`pi0.pi-vscode` must be uninstalled** before installing the fork.
2. **Base.** The original repository, not a fork of a fork.
3. **Distribution.** A local `.vsix` built with `pnpm package` and installed with `code --install-extension`.
   No Marketplace publishing.
4. **Removed commands.** "Open with File" and "Send Selection" are dropped. Automatic context replaces them.
5. **Reveal.** `vscode_reveal` accepts several ranges. It selects the first one and highlights all of
   them with a temporary decoration.
6. **No global Pi extension.** The bridge is still loaded only with `--extension` from the VS Code
   terminal. In a plain terminal, Pi runs without it, which is fine.

## Phases

Each phase ends with `pnpm fmt && pnpm typecheck && pnpm build` and a commit.

### Phase 0: Baseline and identity

- [x] Change `package.json`: `publisher`, `displayName`, `version`, `repository` (or remove it), `description`.
      Remove `categories: ["Chat"]`.
- [x] Add a short note to the top of `README.md` saying this is a personal fork, with a link to upstream.
- [x] Make sure `pnpm package` produces a `.vsix`, and add `*.vsix` to `.gitignore`.
- [x] Update `AGENTS.md` whenever the structure changes, as it requires.

### Phase 1: Remove what isn't needed

- [x] Delete `src/chat.ts`. Remove the `chatParticipants` contribution and its wiring in `src/extension.ts`.
- [x] Delete `src/packages.ts`. Remove the Packages webview, the activity bar container and its view.
- [x] Delete `src/upgrade.ts` and the `Pi: Upgrade Pi and Packages` command. Keep the install hint in
      `src/pi.ts` for when Pi is missing, but use the current package name `@earendil-works/pi-coding-agent`
      and the official install instructions.
- [x] Remove the `Pi: Open with File` and `Pi: Send Selection` commands and their menu entries
      (`editor/title`, `explorer/context`), plus `buildOpenWithFileContext`.
- [x] Decide about `Pi: Open in New Window`: keep it if it's cheap. (Kept.)
- [x] Remove the `test/resolve.test.ts` cases for deleted code, if any.
- [x] Check: the extension activates, the status bar button opens Pi, and nothing references the deleted modules.

### Phase 2: Launch behavior

- [x] Start Pi in the **active file's workspace folder**. Fall back to the first folder, then to no cwd.
      The idea comes from `0xff26b9a8`.
- [x] New setting `pi-vscode.lockEditorGroup` (boolean, default `false`). Lock the editor group only
      when it's `true`.
- [x] Keep session restore (`src/sessions.ts`) as it is.
- [x] Rewrite `BRIDGE_BOOTSTRAP_LINES` (`src/constants.ts`) for the new tool set. Keep it short: what
      the automatic context line means, when to use each direct tool, and that LSP operations are
      available through `codemode` under the `vscode` namespace.

### Phase 3: Compact output (VS Code side, `src/bridge/serialize.ts` and `handlers.ts`)

- [x] Paths relative to the workspace folder that contains them, written as `folder/rel/path` when there are
      several workspace folders. Absolute paths only for files outside the workspace.
- [x] No `fileUri` and no raw `code.target` objects. Severity as a word (`error`, `warning`, `info`, `hint`).
- [x] Group results by file. Each item is one line: `L12:5 error message (source code)`.
      Use 1-based lines and columns in all output.
- [x] Default limits: diagnostics 100, references 75, workspace symbols 200, hover text 4 KB.
      Report when results are cut off ("+N more").
- [x] Return plain text from the bridge tools. Keep JSON in `details` for rendering.
- [x] Unit tests (vitest) for the serializers: path relativization, grouping, truncation messages.

### Phase 4: New tool set (`bridge/pi-vscode-bridge.js`)

Direct tools, declared to the model:

| Tool                     | Purpose                                                                                                                                        | Replaces                                                                                         |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `vscode_context`         | Workspace folders, open editors (dirty flag), active file, selection or cursor with its age, diagnostic counts per open file                   | editor_state, selection, latest_selection, open_editors, workspace_folders, check_document_dirty |
| `vscode_diagnostics`     | `{ file?, scope?: "active" \| "open" \| "workspace", severity?: "error" \| "warning" \| "all" }`, default active file with errors and warnings | get_diagnostics                                                                                  |
| `vscode_reveal`          | `{ file, ranges: [{ start, end, label? }] }` opens the file, selects the first range, highlights all of them, clears the previous highlight    | open_file                                                                                        |
| `vscode_terminal_output` | Recent shell commands, and the output of one, by default the last failed one (Phase 7)                                                         | new                                                                                              |

Codemode-only tools (`exposure: "codemode"`, `namespace: { name: "vscode", ... }`):

| Tool                  | Purpose                                                                                                                                                                                    | Replaces                              |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------- |
| `vscode_lsp`          | `{ op: "definition" \| "type_definition" \| "implementation" \| "declaration" \| "references" \| "hover" \| "document_symbols" \| "workspace_symbols", file?, line?, character?, query? }` | 8 tools                               |
| `vscode_code_actions` | `{ action: "list" \| "apply", file, range?, id? }`                                                                                                                                         | get_code_actions, execute_code_action |
| `vscode_format`       | `{ file, range? }`                                                                                                                                                                         | format_document, format_range         |

Removed: `save_document`, `apply_workspace_edit`, `get_notifications`, `clear_notifications`,
`show_notification`. Pi's own `edit`/`write` handle edits.

- [x] Add `annotations` (`readOnlyHint`, `destructiveHint`) to every tool. Code actions with `apply`
      and format are not read-only.
- [x] Keep the `getStatus` and `reportTerminalSession` RPC methods (footer and session restore).
- [x] Remove handler code that no tool uses any more.
- [x] Check: `codemode` can call `tools.vscode_lsp(...)`. `tool_search` doesn't need to find it.

### Phase 5: Automatic context

- [x] In the bridge, `pi.on("before_agent_start")`. When `messageType === "user"`, fetch a context summary
      through a new `getContextSummary` RPC call and return it as a hidden message:

  ```text
  [VS Code] active: forte-coding-drill/agent.py · selection L11 (1 line, 12s ago) · 2 errors, 0 warnings
  ```

  When a selection is ≤ 20 lines and ≤ 2 KB, include its text in a fenced block. Otherwise give only the range.

- [x] Don't repeat it: skip the line when nothing changed since the last injected one.
- [x] Include the last failed terminal command when it's newer than the last injected line (Phase 7).
      (Only when it is still the latest command in its terminal and ended in the last 30 minutes.)
- [x] Keep it under ~60 tokens without selection text.
- [x] Setting `pi-vscode.autoContext` (boolean, default `true`).

### Phase 6: Resume fix

- [x] In the bridge's `session_start` handler, for all reasons, add the direct tool names to the active
      set: `pi.setActiveTools([...new Set([...pi.getActiveTools(), ...DIRECT_TOOLS])])`.
- [x] Check by hand: start a session in a plain terminal and send one message, then resume it from the
      fork's Pi tab (`/resume`). The direct tools should be available without `/reload`. Also check
      `--continue` and a window reload with session restore.
      (Verified with a scripted-model harness: a session created without the bridge and resumed with
      `--continue` gets the tools, and without the fix it doesn't. `--session` (window reload) and
      `/resume` go through the same `session_start` path. Still worth a manual look in Phase 9.)
- [x] If the restore happens after `session_start` for some reason, fall back to activating the tools in
      `before_agent_start`. (It doesn't in Pi 1.3.0, but `/tree` restores tools without
      `session_start`, so the bridge also re-adds them on `session_tree` and `before_agent_start`.)

### Phase 7: Terminal output (VS Code side, new `src/bridge/terminal-output.ts`)

- [x] Subscribe to `window.onDidStartTerminalShellExecution`. Call `execution.read()` immediately and
      record: terminal name, command line, cwd, start time, output, and the exit code from the end event.
- [x] Skip terminals the extension created (Pi tabs). They have no shell integration anyway.
- [x] Strip ANSI escape sequences. Keep the last 200 lines per command, and keep 20 commands per terminal
      in a ring buffer. In memory only, never on disk.
- [x] Detect full-screen programs: when the output contains an alternate-screen switch
      (`\x1b[?1049h`, `\x1b[?1047h`, `\x1b[?47h`), stop recording that command and mark it
      `fullscreen: output not recorded`. This covers `pi`, `vim`, `htop` and `less`.
- [x] Setting `pi-vscode.terminalOutput.ignoreCommands` (string array, default `[]`), matched against
      the first word of the command.
- [x] Setting `pi-vscode.terminalOutput.enabled` (boolean, default `true`).
- [x] RPC methods `getTerminalCommands` and `getTerminalOutput`, used by `vscode_terminal_output` and Phase 5.
- [x] Unit tests: ANSI stripping, alternate-screen detection, ring buffer limits.
- [x] Check by hand in a fish terminal: a failing `uv run python -c "1/0"`, a successful command,
      `pi` (should be marked full-screen), and a long-running server (the ring buffer stays bounded).
      (Done in an isolated VS Code instance, `test/e2e/vscode/run.sh fish`: the failing `uv run`
      is recorded with its traceback, `pi` is marked full-screen, and a 50k-line flood keeps 200
      lines. VS Code dropped the last ~370 lines of that flood before they reached the extension.)

### Phase 8: Reveal highlighting

- [x] One `TextEditorDecorationType` with a theme-aware background (`editor.findMatchHighlightBackground`)
      and an optional `after` text for `label`.
- [x] Clear it on the next reveal, when the document is edited, or after 60 s.
- [x] Scroll the first range into the middle of the view (`TextEditorRevealType.InCenterIfOutsideViewport`).

### Phase 9: Package, install, verify

- [x] Update `README.md` (features, tools, settings) and `AGENTS.md` (files, architecture).
- [x] `pnpm package`, then `code --uninstall-extension pi0.pi-vscode`, then
      `code --install-extension pi-vscode-0.1.0.vsix`, then reload the window.
      (`pnpm package` done and the unpacked `.vsix` passes `test/e2e/vscode/run.sh`. Uninstall,
      install and reload are left to you: upstream's `deactivate()` closes every Pi terminal, so it
      can't run from inside a Pi session hosted by `pi0.pi-vscode`.)
- [x] Acceptance checklist:
  - [x] The status bar button opens Pi in the active file's workspace folder, and the editor group isn't locked.
        (e2e via `Pi: Open`: cwd is the active file's folder; the lock command only runs when the setting is on.)
  - [x] Pi's footer shows the file, cursor and diagnostics. (`getStatus` unchanged and checked in e2e.)
  - [x] Select a line and ask "what's wrong with this line?": answered with no tool call.
        (The context line and selection text reach the model: `test/e2e/pi/run.sh`, e2e `getContextSummary`.)
  - [x] "Show me where X is defined": the file opens and the range is highlighted.
        (e2e: `vscode_reveal` opens outside Pi's group and selects the range. Highlight not checked by eye.)
  - [x] Failing command in a fish terminal, then "why did that fail?": answered from the recorded output.
        (Recording verified in fish; the answer itself needs a real model.)
  - [x] Resume an old session: the `vscode_*` tools are present without `/reload`. (Harness, `--continue`.)
  - [x] `codemode` can call `vscode_lsp` for references. (Harness with mock bridge; e2e `lsp references`.)
  - [x] The tool definitions sent per request are well under 1,000 tokens. (4 direct tools ≈ 2.3 KB,
        ~570 tokens. The codemode listing of the 3 `vscode` tools adds ~1.9 KB, ~480 tokens, to the
        `codemode` description.)

## Out of scope

- Pi configuration UI, package management, Pi upgrades, the Chat panel and `@pi`.
- Publishing to the Marketplace or Open VSX.
- Remote / SSH / WSL workspaces. They should keep working as upstream, but aren't tested.
