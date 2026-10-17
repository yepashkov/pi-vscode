import { appendFileSync } from "node:fs";
import { fauxProvider, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";

const LOG = `${process.env.HARNESS_DIR || "/tmp/pi-harness"}/model.log`;
const log = (label: string, value: unknown) =>
  appendFileSync(
    LOG,
    `== ${label}\n${typeof value === "string" ? value : JSON.stringify(value, null, 1)}\n`,
  );

export default function (pi: any) {
  const faux = fauxProvider({ provider: "harness", models: [{ id: "scripted" }] });
  const script = (process.env.HARNESS_SCRIPT ?? "context").split(",");
  const dump = (context: any) => {
    log("keys", Object.keys(context));
    const sys = (context.messages ?? []).filter((m: any) => m.role === "system");
    const added = sys.flatMap((m: any) => m.toolsAdded ?? []);
    const removed = sys.flatMap((m: any) => m.toolsRemoved ?? []);
    log(
      "declared",
      added.map((t: any) => `${t.name} ${JSON.stringify(t).length}`),
    );
    log(
      "removed",
      removed.map((t: any) => t.name ?? t),
    );
    const mine = added.filter((t: any) => t.name.startsWith("vscode_"));
    log("vscode bytes", JSON.stringify(mine).length);
    const cm = added.find((t: any) => t.name === "codemode");
    if (process.env.DUMP_CM && cm) log("codemode", cm.description);
    if (process.env.DUMP_SYS)
      log(
        "sys",
        sys.map((m: any) => m.sections ?? m.content),
      );
    log(
      "tools",
      (context.tools ?? []).map((t: any) => t.name),
    );
    const msgs = (context.messages ?? []).slice(-4).map((m: any) => ({
      role: m.role,
      customType: m.customType,
      content:
        typeof m.content === "string"
          ? m.content
          : (m.content ?? []).map((c: any) => c.text ?? c.type),
    }));
    log("last messages", msgs);
  };
  const steps = script.map((step) => (context: any) => {
    dump(context);
    if (step === "context")
      return fauxAssistantMessage(fauxToolCall("vscode_context", {}), { stopReason: "toolUse" });
    if (step === "codemode")
      return fauxAssistantMessage(
        fauxToolCall("codemode", {
          code: 'return await tools.vscode_lsp({ op: "references", file: "a.ts", line: 3, character: 5 });',
        }),
        { stopReason: "toolUse" },
      );
    if (step === "codemode-list")
      return fauxAssistantMessage(
        fauxToolCall("codemode", {
          code: 'const d = await describeNamespace("vscode"); return d ? d.tools.map(t => t.name ?? t) : "no ns";',
        }),
        { stopReason: "toolUse" },
      );
    return fauxAssistantMessage(`done ${step}`);
  });
  steps.push((context: any) => {
    dump(context);
    return fauxAssistantMessage("final");
  });
  faux.setResponses(steps);
  pi.registerProvider(faux.provider);
}
