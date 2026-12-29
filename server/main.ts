import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const db = resolve(process.env.RELAYFLOW_DB ?? resolve(root, ".data/relayflow.db"));
mkdirSync(dirname(db), { recursive: true });
const app = createApp({ db, web: resolve(root, "web/dist-server"), env: process.env });
// Sign-in is a role picker, not real identity, so only this machine can connect by default.
const host = process.env.HOST ?? "127.0.0.1";
app.server.listen(Number(process.env.PORT ?? 8787), host, () => {
  const a = app.server.address();
  console.log(`Relayflow is on http://${host}:${typeof a === "object" && a ? a.port : ""}`);
});
const stop = () => void app.close().then(() => process.exit(0));
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
