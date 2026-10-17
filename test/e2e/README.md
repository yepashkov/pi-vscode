# End-to-end harnesses

Manual checks that need a real VS Code or a real Pi. They are not part of `pnpm test`.

## `vscode/run.sh [bridge|fish]`

Builds the extension and runs it in an isolated VS Code instance (its own `--user-data-dir`, so your
normal window is untouched). `pi-vscode.path` points to a fake `pi` that records the bridge URL and
token, and the test script calls the bridge over HTTP the way Pi does.

- `bridge`: context, diagnostics, LSP, reveal, code actions, format, terminal recording in bash.
- `fish`: terminal recording in fish: a failing `uv run`, a success, a 50k-line flood, and `pi`
  (marked full-screen). Needs `uv` and `pi` on `PATH`.

Output goes to `$E2E_DIR/out.txt` (default `/tmp/vscode-e2e`). The script exits non-zero unless the
last section is `RESULT OK`. Read the output: most checks are by eye.

## `pi/run.sh [steps]`

Runs Pi in print mode with the bridge extension, a scripted model (`scripted-model.ts`, built on
Pi's faux provider) and a mock bridge server. It shows which tools are declared, what the hidden
context message looks like, and whether `codemode` can call the `vscode` tools. Steps:
`context`, `codemode`, `codemode-list`, `text`.

To check the resume fix, create a session without the bridge
(`pi -p --session-dir DIR --extension test/e2e/pi/scripted-model.ts --provider harness --model scripted hi`),
then continue it with the bridge (`--continue` plus both `--extension` flags) and look for the
`vscode_*` tools under `== declared` in `model.log`.
