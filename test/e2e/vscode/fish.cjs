const vscode = require("vscode");
const fs = require("fs");
const E = process.env.E2E_DIR || "/tmp/vscode-e2e";
const OUT = `${E}/fish-out.txt`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = (l, v) =>
  fs.appendFileSync(
    OUT,
    `\n===== ${l}\n${typeof v === "string" ? v : JSON.stringify(v, null, 2)}\n`,
  );
async function run() {
  fs.writeFileSync(OUT, "");
  try {
    const ext = vscode.extensions.getExtension("ypashkov.pi-vscode");
    await ext.activate();
    try {
      fs.unlinkSync(`${E}/pi-env.json`);
    } catch {}
    await vscode.commands.executeCommand("pi-vscode.open");
    let env;
    for (let i = 0; i < 60 && !env; i++) {
      await sleep(250);
      if (fs.existsSync(`${E}/pi-env.json`))
        env = JSON.parse(fs.readFileSync(`${E}/pi-env.json`, "utf8"));
    }
    const rpc = async (method, params = {}) => {
      const res = await fetch(`${env.url}/rpc`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-pi-vscode-authorization": env.token },
        body: JSON.stringify({ method, params }),
      });
      const b = await res.json();
      return b.result ? (b.result.text ?? b.result) : b;
    };
    const term = vscode.window.createTerminal({ name: "fish", shellPath: "/usr/bin/fish" });
    term.show(false);
    let si;
    for (let i = 0; i < 80 && !(si = term.shellIntegration); i++) await sleep(250);
    out("fish shell integration", !!si);
    const ended = (exec, ms = 30000) =>
      new Promise((resolve) => {
        const d = vscode.window.onDidEndTerminalShellExecution((e) => {
          if (e.execution === exec) {
            d.dispose();
            resolve(e.exitCode);
          }
        });
        setTimeout(() => resolve("timeout"), ms);
      });
    let exec = si.executeCommand(`uv run --no-project python -c "1/0"`);
    out("uv exit", await ended(exec, 60000));
    exec = si.executeCommand("echo all good");
    out("echo exit", await ended(exec));
    exec = si.executeCommand("for i in (seq 1 50000); echo line $i; end");
    out("flood exit", await ended(exec, 60000));
    exec = si.executeCommand("pi --no-session");
    await sleep(6000);
    term.sendText("\x03", false);
    await sleep(400);
    term.sendText("\x03", false);
    await sleep(400);
    term.sendText("\x04", false);
    out("pi exit", await ended(exec, 10000));
    await sleep(500);
    out("commands", await rpc("getTerminalCommands"));
    out("default output", await rpc("getTerminalOutput", { lines: 10 }));
    out("flood output", await rpc("getTerminalOutput", { id: "c3", lines: 3 }));
    out("pi output", await rpc("getTerminalOutput", { id: "c4" }));
    out("summary", await rpc("getContextSummary", {}));
    out("RESULT", "OK");
  } catch (e) {
    out("RESULT", "FAILED " + e.stack);
  }
}
module.exports = { run };
