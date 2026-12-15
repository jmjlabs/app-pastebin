import { escapeHtml } from "./crypto";
import type { PasteDocument } from "./types";

export function renderHomeHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>app-pastebin | @jmjlabs Ephemeral Snippet Vault</title>
  <style>
    :root {
      --paper: #FAF9F6;
      --charcoal: #111312;
      --muted: #4A4F4D;
      --border: #DCDAD3;
      --emerald: #1B634B;
      --mono: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace;
      --sans: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { background: var(--paper); color: var(--charcoal); font-family: var(--sans); padding: 2rem 1.25rem; max-width: 940px; margin: 0 auto; }
    header { display: flex; justify-content: space-between; align-items: center; padding-bottom: 1rem; border-bottom: 2px solid var(--charcoal); margin-bottom: 1.5rem; }
    .brand { display: flex; align-items: center; gap: 0.6rem; font-family: var(--mono); }
    .badge { background: var(--charcoal); color: var(--paper); font-size: 0.75rem; padding: 0.2rem 0.5rem; }
    .layout { display: grid; grid-template-columns: 2fr 1fr; gap: 1.25rem; align-items: start; }
    @media (max-width: 760px) { .layout { grid-template-columns: 1fr; } }
    .card { border: 1px solid var(--charcoal); background: #FFFFFF; padding: 1.15rem; }
    input, select, textarea, button { font-family: var(--mono); font-size: 0.82rem; border: 1px solid var(--charcoal); background: var(--paper); color: var(--charcoal); padding: 0.5rem 0.65rem; }
    textarea { width: 100%; min-height: 280px; resize: vertical; margin: 0.65rem 0; line-height: 1.45; }
    .toolbar { display: grid; grid-template-columns: 1.5fr 1fr 1fr 1fr; gap: 0.5rem; }
    @media (max-width: 600px) { .toolbar { grid-template-columns: 1fr 1fr; } }
    .footer-bar { display: flex; justify-content: space-between; align-items: center; gap: 0.75rem; flex-wrap: wrap; }
    button { background: var(--emerald); color: var(--paper); border-color: var(--emerald); cursor: pointer; font-weight: 600; padding: 0.55rem 1.1rem; }
    button:hover { background: var(--charcoal); border-color: var(--charcoal); }
    .feed-item { padding: 0.55rem 0; border-bottom: 1px solid var(--border); font-family: var(--mono); font-size: 0.78rem; }
    .feed-item a { color: var(--emerald); font-weight: 600; text-decoration: none; }
    #out { font-family: var(--mono); font-size: 0.78rem; margin-top: 0.75rem; color: var(--emerald); word-break: break-all; }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <span class="badge">jmjlabs</span>
      <h1>app-pastebin</h1>
    </div>
    <span style="font-family:var(--mono);font-size:0.76rem;color:var(--muted)">Atomic Burn-After-Read &amp; TTL</span>
  </header>

  <div class="layout">
    <section class="card">
      <form id="paste-form">
        <div class="toolbar">
          <input id="title" type="text" placeholder="Snippet title..." />
          <select id="language">
            <option value="plaintext">plaintext</option>
            <option value="typescript">typescript</option>
            <option value="rust">rust</option>
            <option value="go">go</option>
            <option value="java">java</option>
            <option value="python">python</option>
            <option value="sql">sql</option>
            <option value="json">json</option>
            <option value="bash">bash</option>
          </select>
          <select id="visibility">
            <option value="public">Public</option>
            <option value="unlisted">Unlisted</option>
          </select>
          <select id="ttl">
            <option value="">No Expiry</option>
            <option value="600">10m</option>
            <option value="3600">1h</option>
            <option value="86400">24h</option>
            <option value="604800">7d</option>
          </select>
        </div>
        <textarea id="content" placeholder="Paste code, logs, or configuration here..." required></textarea>
        <div class="footer-bar">
          <label style="font-family:var(--mono);font-size:0.78rem;display:flex;align-items:center;gap:0.4rem">
            <input id="burn" type="checkbox" /> Burn after first read
          </label>
          <button type="submit">Publish Paste</button>
        </div>
        <div id="out"></div>
      </form>
    </section>

    <aside class="card">
      <h2 style="font-family:var(--mono);font-size:0.82rem;margin-bottom:0.65rem">RECENT PUBLIC</h2>
      <div id="feed"></div>
    </aside>
  </div>

  <script>
    const form = document.getElementById("paste-form");
    const out = document.getElementById("out");
    const feed = document.getElementById("feed");

    async function loadFeed() {
      const res = await fetch("/api/pastes");
      const data = await res.json();
      feed.innerHTML = data.items.length === 0
        ? '<p style="font-family:var(--mono);font-size:0.75rem;color:var(--muted)">No public snippets yet.</p>'
        : data.items.map((p) => \`<div class="feed-item">
            <a href="/p/\${p.id}">\${p.title.replace(/</g, "&lt;")}</a>
            <div style="color:var(--muted);font-size:0.72rem">\${p.language} &middot; \${p.sizeBytes}B &middot; \${p.views} views</div>
          </div>\`).join("");
    }

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const ttlRaw = document.getElementById("ttl").value;
      const body = {
        title: document.getElementById("title").value,
        language: document.getElementById("language").value,
        visibility: document.getElementById("visibility").value,
        content: document.getElementById("content").value,
        burnAfterRead: document.getElementById("burn").checked,
        expiresInSeconds: ttlRaw ? Number(ttlRaw) : null,
      };
      const res = await fetch("/api/pastes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        out.style.color = "#B03A2E";
        out.textContent = data.error || "Failed to publish paste";
        return;
      }
      out.style.color = "#1B634B";
      out.innerHTML = \`Published: <a href="/p/\${data.id}">/p/\${data.id}</a> | Raw: <a href="/raw/\${data.id}">/raw/\${data.id}</a><br/>Delete Token (save once): <strong>\${data.deleteToken}</strong>\`;
      form.reset();
      await loadFeed();
    });

    loadFeed();
  </script>
</body>
</html>`;
}

export function renderPasteViewHtml(paste: PasteDocument): string {
  const safeTitle = escapeHtml(paste.title);
  const safeLang = escapeHtml(paste.language);
  const lines = paste.content.split("\n");
  const numberedLines = lines
    .map(
      (line, idx) =>
        `<tr><td class="ln">${idx + 1}</td><td class="code">${escapeHtml(line) || " "}</td></tr>`
    )
    .join("");

  const burnNotice = paste.burnAfterRead
    ? `<div class="burn-banner">BURN-AFTER-READ TRIGGERED — This snippet has been permanently purged from storage.</div>`
    : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle} | app-pastebin</title>
  <style>
    :root { --paper: #FAF9F6; --charcoal: #111312; --muted: #4A4F4D; --border: #DCDAD3; --emerald: #1B634B; --mono: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { background: var(--paper); color: var(--charcoal); font-family: var(--mono); padding: 2rem 1.25rem; max-width: 960px; margin: 0 auto; }
    header { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 0.75rem; padding-bottom: 0.85rem; border-bottom: 2px solid var(--charcoal); margin-bottom: 1rem; }
    a { color: var(--emerald); text-decoration: none; font-weight: 600; }
    .burn-banner { border: 1px solid #B03A2E; background: #FADBD8; color: #78281F; padding: 0.65rem 0.9rem; font-size: 0.8rem; margin-bottom: 1rem; }
    .viewer { border: 1px solid var(--charcoal); background: #FFFFFF; overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 0.82rem; line-height: 1.5; }
    .ln { width: 3.5rem; text-align: right; padding: 0 0.75rem; color: var(--muted); background: #F3F1EA; user-select: none; border-right: 1px solid var(--border); }
    .code { padding: 0 0.85rem; white-space: pre; }
  </style>
</head>
<body>
  <header>
    <div>
      <strong>${safeTitle}</strong>
      <div style="font-size:0.75rem;color:var(--muted)">${safeLang} &middot; ${paste.sizeBytes} bytes &middot; Views: ${paste.views}</div>
    </div>
    <div style="font-size:0.8rem;display:flex;gap:1rem">
      ${paste.burnAfterRead ? "" : `<a href="/raw/${encodeURIComponent(paste.id)}">Raw</a>`}
      <a href="/">+ New Paste</a>
    </div>
  </header>
  ${burnNotice}
  <div class="viewer">
    <table><tbody>${numberedLines}</tbody></table>
  </div>
</body>
</html>`;
}
