import { PastebinError, PastebinStore } from "./store";
import type { CreatePasteInput, PastebinConfig } from "./types";
import { renderHomeHtml, renderPasteViewHtml } from "./ui";

export const DEFAULT_PASTEBIN_CONFIG: PastebinConfig = {
  dbPath: ":memory:",
  maxContentBytes: 512 * 1024, // 512 KiB
  slugLength: 10,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function extractDeleteToken(req: Request): string | null {
  const headerToken = req.headers.get("x-delete-token");
  if (headerToken) return headerToken.trim();

  const auth = req.headers.get("authorization");
  if (auth && auth.toLowerCase().startsWith("bearer ")) {
    return auth.slice(7).trim();
  }
  return null;
}

export class PastebinApp {
  public readonly store: PastebinStore;
  public readonly config: PastebinConfig;

  constructor(overrides: Partial<PastebinConfig> = {}) {
    this.config = { ...DEFAULT_PASTEBIN_CONFIG, ...overrides };
    this.store = new PastebinStore(this.config);
  }

  public async handleRequest(req: Request, nowMs = Date.now()): Promise<Response> {
    const url = new URL(req.url);
    const pathname = url.pathname;
    const method = req.method.toUpperCase();
    const base = `${url.protocol}//${url.host}`;

    try {
      if (pathname === "/health" && method === "GET") {
        return jsonResponse({ status: "ok", timestamp: nowMs });
      }

      if ((pathname === "/" || pathname === "/styles.css" || pathname === "/client.js") && method === "GET") {
        const assetName = pathname === "/" ? "index.html" : pathname.slice(1);
        const assetFile = Bun.file(`dist/site/${assetName}`);
        if (await assetFile.exists()) {
          const mime = assetName.endsWith(".css")
            ? "text/css; charset=utf-8"
            : assetName.endsWith(".js")
              ? "application/javascript; charset=utf-8"
              : "text/html; charset=utf-8";
          return new Response(assetFile, { status: 200, headers: { "Content-Type": mime } });
        }
        if (pathname === "/") {
          return new Response(renderHomeHtml(), {
            status: 200,
            headers: {
              "Content-Type": "text/html; charset=utf-8",
              "Content-Security-Policy":
                "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'",
            },
          });
        }
      }

      // Create paste: POST /api/pastes
      if (pathname === "/api/pastes" && method === "POST") {
        let payload: unknown;
        try {
          payload = await req.json();
        } catch {
          return jsonResponse({ error: "Malformed JSON body" }, 400);
        }

        if (!payload || typeof payload !== "object") {
          return jsonResponse({ error: "JSON object expected" }, 400);
        }

        const created = this.store.createPaste(payload as CreatePasteInput, nowMs);
        return jsonResponse(
          {
            ...created.metadata,
            url: `${base}/p/${created.metadata.id}`,
            rawUrl: `${base}/raw/${created.metadata.id}`,
            deleteToken: created.deleteToken,
          },
          201
        );
      }

      // List public discovery feed: GET /api/pastes
      if (pathname === "/api/pastes" && method === "GET") {
        const limit = Number.parseInt(url.searchParams.get("limit") ?? "20", 10) || 20;
        const items = this.store.listPublicFeed(limit, nowMs);
        return jsonResponse({ items });
      }

      // Read or Delete paste via REST API: /api/pastes/:id
      if (pathname.startsWith("/api/pastes/")) {
        const id = decodeURIComponent(pathname.slice("/api/pastes/".length));
        if (!id || id.includes("/")) {
          return jsonResponse({ error: "Invalid paste ID" }, 400);
        }

        if (method === "GET") {
          const res = this.store.consumePaste(id, nowMs);
          if (res.status === "NOT_FOUND") {
            return jsonResponse({ error: "Paste not found" }, 404);
          }
          if (res.status === "EXPIRED") {
            return jsonResponse({ error: "Paste has expired" }, 410);
          }
          return jsonResponse(res.paste, 200);
        }

        if (method === "DELETE") {
          const token = extractDeleteToken(req);
          const status = this.store.deletePaste(id, token);
          if (status === "NOT_FOUND") {
            return jsonResponse({ error: "Paste not found" }, 404);
          }
          if (status === "UNAUTHORIZED") {
            return jsonResponse({ error: "Invalid or missing delete token" }, 403);
          }
          return new Response(null, { status: 204 });
        }
      }

      // Plaintext raw view: GET /raw/:id
      if (pathname.startsWith("/raw/") && method === "GET") {
        const id = decodeURIComponent(pathname.slice("/raw/".length));
        const res = this.store.consumePaste(id, nowMs);
        if (res.status === "NOT_FOUND") {
          return new Response("Paste not found\n", {
            status: 404,
            headers: { "Content-Type": "text/plain; charset=utf-8" },
          });
        }
        if (res.status === "EXPIRED") {
          return new Response("Paste expired\n", {
            status: 410,
            headers: { "Content-Type": "text/plain; charset=utf-8" },
          });
        }
        return new Response(res.paste.content, {
          status: 200,
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
          },
        });
      }

      // Formatted HTML paste viewer: GET /p/:id
      if (pathname.startsWith("/p/") && method === "GET") {
        const id = decodeURIComponent(pathname.slice("/p/".length));
        const res = this.store.consumePaste(id, nowMs);
        if (res.status === "NOT_FOUND" || res.status === "EXPIRED") {
          return new Response("Paste unavailable or expired.", {
            status: res.status === "EXPIRED" ? 410 : 404,
            headers: { "Content-Type": "text/plain; charset=utf-8" },
          });
        }
        return new Response(renderPasteViewHtml(res.paste), {
          status: 200,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
            "Cache-Control": "no-store",
          },
        });
      }

      return jsonResponse({ error: "Route not found" }, 404);
    } catch (err) {
      if (err instanceof PastebinError) {
        return jsonResponse({ error: err.message }, err.statusCode);
      }
      return jsonResponse({ error: "Internal server error" }, 500);
    }
  }

  public close(): void {
    this.store.close();
  }
}
