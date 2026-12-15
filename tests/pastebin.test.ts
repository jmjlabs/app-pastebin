import { describe, expect, test } from "bun:test";
import { PastebinApp } from "../src/app";

describe("PastebinApp Functional & Security Specification Suite", () => {
  test("creates paste, serves JSON & raw text/plain with nosniff, and escapes XSS in HTML view", async () => {
    const app = new PastebinApp({ dbPath: ":memory:" });
    const xssSnippet = "<script>alert('xss')</script>\nconst x = 42;";

    const createRes = await app.handleRequest(
      new Request("http://paste.local/api/pastes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "<b>Kernel Hook</b>",
          content: xssSnippet,
          language: "typescript",
          visibility: "public",
        }),
      }),
      1000
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: string; deleteToken: string };
    expect(created.id).toHaveLength(10);
    expect(created.deleteToken.length).toBeGreaterThan(20);

    // 1. Raw endpoint returns exact unescaped bytes with strict text/plain + nosniff
    const rawRes = await app.handleRequest(
      new Request(`http://paste.local/raw/${created.id}`),
      2000
    );
    expect(rawRes.status).toBe(200);
    expect(rawRes.headers.get("Content-Type")).toContain("text/plain");
    expect(rawRes.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(await rawRes.text()).toBe(xssSnippet);

    // 2. HTML viewer escapes <script> and title tags completely
    const htmlRes = await app.handleRequest(
      new Request(`http://paste.local/p/${created.id}`),
      3000
    );
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).not.toContain("<script>alert");
    expect(html).toContain("&lt;script&gt;alert(&#39;xss&#39;)&lt;/script&gt;");
    expect(html).toContain("&lt;b&gt;Kernel Hook&lt;/b&gt;");

    app.close();
  });

  test("enforces atomic single-view burn-after-read self-destruction", async () => {
    const app = new PastebinApp({ dbPath: ":memory:" });

    const createRes = await app.handleRequest(
      new Request("http://paste.local/api/pastes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "One-Time Secret",
          content: "SSH_KEY_MATERIAL_001",
          burnAfterRead: true,
          visibility: "public",
        }),
      }),
      1000
    );
    const { id } = (await createRes.json()) as { id: string };

    // Burn-after-read pastes must NEVER appear in public feed (otherwise feed previewers could see metadata)
    const feedRes = await app.handleRequest(new Request("http://paste.local/api/pastes"), 1500);
    const feed = (await feedRes.json()) as { items: Array<{ id: string }> };
    expect(feed.items.some((p) => p.id === id)).toBe(false);

    // First read succeeds and atomically purges row
    const read1 = await app.handleRequest(
      new Request(`http://paste.local/api/pastes/${id}`),
      2000
    );
    expect(read1.status).toBe(200);
    const body1 = (await read1.json()) as { content: string; views: number };
    expect(body1.content).toBe("SSH_KEY_MATERIAL_001");
    expect(body1.views).toBe(1);

    // Immediate second read returns 404 Not Found
    const read2 = await app.handleRequest(
      new Request(`http://paste.local/api/pastes/${id}`),
      2001
    );
    expect(read2.status).toBe(404);

    app.close();
  });

  test("excludes unlisted pastes from public feed, expires TTL pastes with 410, and verifies delete tokens", async () => {
    const app = new PastebinApp({ dbPath: ":memory:", maxContentBytes: 128 });

    // Oversized payload -> 413 Payload Too Large
    const huge = await app.handleRequest(
      new Request("http://paste.local/api/pastes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "A".repeat(300) }),
      })
    );
    expect(huge.status).toBe(413);

    // Unlisted paste with 30s TTL
    const unlistedRes = await app.handleRequest(
      new Request("http://paste.local/api/pastes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Private Config",
          content: "PORT=8080",
          visibility: "unlisted",
          expiresInSeconds: 30,
        }),
      }),
      5000
    );
    const { id, deleteToken } = (await unlistedRes.json()) as { id: string; deleteToken: string };

    // Must not appear in public feed
    const feedRes = await app.handleRequest(new Request("http://paste.local/api/pastes"), 6000);
    const feed = (await feedRes.json()) as { items: Array<{ id: string }> };
    expect(feed.items).toHaveLength(0);

    // Wrong delete token -> 403 Forbidden
    const badDel = await app.handleRequest(
      new Request(`http://paste.local/api/pastes/${id}`, {
        method: "DELETE",
        headers: { "X-Delete-Token": "wrong-token" },
      }),
      7000
    );
    expect(badDel.status).toBe(403);

    // Expired read at t = 40s -> 410 Gone
    const expiredRead = await app.handleRequest(
      new Request(`http://paste.local/api/pastes/${id}`),
      40_000
    );
    expect(expiredRead.status).toBe(410);

    // Create another paste and delete cleanly using valid Bearer token
    const p2Res = await app.handleRequest(
      new Request("http://paste.local/api/pastes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "deletable" }),
      })
    );
    const p2 = (await p2Res.json()) as { id: string; deleteToken: string };
    expect(deleteToken).not.toBe(p2.deleteToken);

    const okDel = await app.handleRequest(
      new Request(`http://paste.local/api/pastes/${p2.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${p2.deleteToken}` },
      })
    );
    expect(okDel.status).toBe(204);

    app.close();
  });
});
