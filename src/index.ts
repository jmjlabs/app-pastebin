import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { PastebinApp } from "./app";

const port = Number.parseInt(process.env.PORT ?? "3001", 10) || 3001;
const dbPath = process.env.DB_PATH ?? "data/pastebin.db";

if (dbPath !== ":memory:") {
  mkdirSync(dirname(dbPath), { recursive: true });
}

const app = new PastebinApp({ dbPath });

const server = Bun.serve({
  port,
  fetch: (req) => app.handleRequest(req),
});

console.log(`app-pastebin listening on http://localhost:${server.port}`);
