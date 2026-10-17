import { createServer } from "node:http";
import { appendFileSync } from "node:fs";
const port = Number(process.env.PORT || 47123);
createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  const { method, params } = JSON.parse(body || "{}");
  appendFileSync(
    (process.env.HARNESS_DIR || "/tmp/pi-harness") + "/rpc.log",
    JSON.stringify({ method, params }) + "\n",
  );
  let result;
  switch (method) {
    case "getStatus":
      result = { workspaceFolders: [], activeEditor: undefined };
      break;
    case "getContextSummary":
      result = {
        enabled: true,
        key: "k1",
        commandId: undefined,
        text:
          params.previousKey === "k1"
            ? undefined
            : `[VS Code] active: a.ts · cursor L1:1 (1s ago) · 0 errors, 0 warnings`,
      };
      break;
    default:
      result = { text: `MOCK ${method} ${JSON.stringify(params)}`, details: { method } };
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ result }));
}).listen(port, "127.0.0.1", () => console.log("listening", port));
