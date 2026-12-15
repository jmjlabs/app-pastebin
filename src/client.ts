interface ClientPasteItem {
  id: string;
  title: string;
  content: string;
  language: string;
  visibility: "public" | "unlisted";
  sizeBytes: number;
  createdAt: number;
  expiresAt: number | null;
  burnAfterRead: boolean;
  views: number;
  deleteTokenHash?: string;
}

const STORAGE_KEY = "jmjlabs.app-pastebin.vault";
const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

function randomBase62(len: number): string {
  const out: string[] = [];
  while (out.length < len) {
    const bytes = crypto.getRandomValues(new Uint8Array(len * 2));
    for (let i = 0; i < bytes.length && out.length < len; i++) {
      const b = bytes[i]!;
      if (b < 248) out.push(ALPHABET[b % 62]!);
    }
  }
  return out.join("");
}

async function sha256Hex(str: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

class BrowserPastebinVault {
  private load(): ClientPasteItem[] {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? (JSON.parse(raw) as ClientPasteItem[]) : [];
    } catch {
      return [];
    }
  }

  private save(items: ClientPasteItem[]): void {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  }

  public listPublic(): ClientPasteItem[] {
    const now = Date.now();
    const alive = this.load().filter((p) => !p.expiresAt || p.expiresAt > now);
    this.save(alive);
    return alive
      .filter((p) => p.visibility === "public" && !p.burnAfterRead)
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  public async create(input: {
    title: string;
    content: string;
    language: string;
    visibility: "public" | "unlisted";
    expiresInSeconds: number | null;
    burnAfterRead: boolean;
  }): Promise<{ item: ClientPasteItem; deleteToken: string }> {
    const now = Date.now();
    const id = randomBase62(10);
    const deleteToken = randomBase62(28);
    const deleteTokenHash = await sha256Hex(deleteToken);
    const sizeBytes = new TextEncoder().encode(input.content).byteLength;

    const item: ClientPasteItem = {
      id,
      title: input.title.trim() || "Untitled Snippet",
      content: input.content,
      language: input.language,
      visibility: input.visibility,
      sizeBytes,
      createdAt: now,
      expiresAt: input.expiresInSeconds ? now + input.expiresInSeconds * 1000 : null,
      burnAfterRead: input.burnAfterRead,
      views: 0,
      deleteTokenHash,
    };

    const all = this.load();
    all.push(item);
    this.save(all);
    return { item, deleteToken };
  }

  public consume(id: string): ClientPasteItem | "EXPIRED" | "NOT_FOUND" {
    const now = Date.now();
    const all = this.load();
    const idx = all.findIndex((p) => p.id === id);
    if (idx === -1) return "NOT_FOUND";
    const found = all[idx]!;

    if (found.expiresAt !== null && found.expiresAt <= now) {
      all.splice(idx, 1);
      this.save(all);
      return "EXPIRED";
    }

    const updated: ClientPasteItem = { ...found, views: found.views + 1 };
    if (found.burnAfterRead) {
      all.splice(idx, 1);
    } else {
      all[idx] = updated;
    }
    this.save(all);
    return updated;
  }
}

async function detectBackendServer(): Promise<boolean> {
  try {
    const res = await fetch("./health", { cache: "no-store" });
    if (!res.ok) return false;
    return (res.headers.get("content-type") ?? "").includes("application/json");
  } catch {
    return false;
  }
}

async function bootstrap(): Promise<void> {
  const modeEl = document.getElementById("runtime-mode");
  const form = document.getElementById("paste-form") as HTMLFormElement | null;
  const msg = document.getElementById("msg");
  const feedBody = document.getElementById("feed-body");

  const viewerCard = document.getElementById("viewer-card");
  const viewerTitle = document.getElementById("viewer-title");
  const viewerMeta = document.getElementById("viewer-meta");
  const viewerCode = document.getElementById("viewer-code");
  const downloadRawBtn = document.getElementById("download-raw-btn");
  const closeViewerBtn = document.getElementById("close-viewer-btn");

  const hasServer = await detectBackendServer();
  const localVault = new BrowserPastebinVault();
  let currentViewed: ClientPasteItem | null = null;

  if (modeEl) {
    modeEl.textContent = hasServer
      ? "Mode: Bun + SQLite WAL Server"
      : "Mode: Static Pages (Browser Vault)";
  }

  const openSnippet = async (id: string): Promise<void> => {
    if (!viewerCard || !viewerTitle || !viewerMeta || !viewerCode) return;
    if (hasServer) {
      const res = await fetch(`./api/pastes/${encodeURIComponent(id)}`);
      if (!res.ok) {
        viewerCard.style.display = "block";
        viewerTitle.textContent = res.status === 410 ? "410 EXPIRED" : "404 NOT FOUND";
        viewerMeta.textContent = "Snippet unavailable or already burned.";
        viewerCode.textContent = "";
        return;
      }
      currentViewed = (await res.json()) as ClientPasteItem;
    } else {
      const outcome = localVault.consume(id);
      if (outcome === "NOT_FOUND" || outcome === "EXPIRED") {
        viewerCard.style.display = "block";
        viewerTitle.textContent = outcome === "EXPIRED" ? "410 EXPIRED" : "404 NOT FOUND";
        viewerMeta.textContent = "Snippet unavailable or already burned.";
        viewerCode.textContent = "";
        return;
      }
      currentViewed = outcome;
    }

    viewerCard.style.display = "block";
    viewerTitle.textContent = currentViewed.title;
    viewerMeta.textContent = `${currentViewed.language} · ${currentViewed.sizeBytes} bytes · Views: ${currentViewed.views}${currentViewed.burnAfterRead ? " · BURNED FROM STORAGE" : ""}`;
    viewerCode.textContent = currentViewed.content;
    await refreshFeed();
  };

  window.addEventListener("hashchange", () => {
    if (window.location.hash.startsWith("#/p/")) {
      const id = decodeURIComponent(window.location.hash.slice(4));
      void openSnippet(id);
    }
  });

  closeViewerBtn?.addEventListener("click", () => {
    if (viewerCard) viewerCard.style.display = "none";
    history.replaceState(null, "", window.location.pathname);
  });

  downloadRawBtn?.addEventListener("click", () => {
    if (!currentViewed) return;
    const blob = new Blob([currentViewed.content], { type: "text/plain;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${currentViewed.id}.txt`;
    a.click();
  });

  const refreshFeed = async (): Promise<void> => {
    if (!feedBody) return;
    let items: ClientPasteItem[] = [];
    if (hasServer) {
      const res = await fetch("./api/pastes");
      const data = (await res.json()) as { items: ClientPasteItem[] };
      items = data.items;
    } else {
      items = localVault.listPublic();
    }

    feedBody.innerHTML =
      items.length === 0
        ? `<tr><td colspan="5" style="color:var(--muted)">No public pastes yet.</td></tr>`
        : items
            .map((p) => {
              const safeTitle = p.title.replace(/</g, "&lt;");
              return `<tr>
                <td><a href="#/p/${p.id}" data-open="${p.id}">${safeTitle}</a></td>
                <td>${p.language}</td>
                <td>${p.sizeBytes} B</td>
                <td>${p.views}</td>
                <td><button type="button" class="btn-outline" data-open="${p.id}">Inspect</button></td>
              </tr>`;
            })
            .join("");
  };

  feedBody?.addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-open]");
    if (!el || !el.dataset.open) return;
    e.preventDefault();
    window.location.hash = `#/p/${el.dataset.open}`;
  });

  form?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const title = (document.getElementById("title-input") as HTMLInputElement).value;
    const language = (document.getElementById("lang-input") as HTMLSelectElement).value;
    const visibility = (document.getElementById("vis-input") as HTMLSelectElement).value as
      | "public"
      | "unlisted";
    const ttlRaw = (document.getElementById("ttl-input") as HTMLSelectElement).value;
    const content = (document.getElementById("content-input") as HTMLTextAreaElement).value;
    const burnAfterRead = (document.getElementById("burn-input") as HTMLInputElement).checked;

    try {
      let id = "";
      let deleteToken = "";

      if (hasServer) {
        const res = await fetch("./api/pastes", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title,
            language,
            visibility,
            content,
            burnAfterRead,
            expiresInSeconds: ttlRaw ? Number(ttlRaw) : null,
          }),
        });
        const data = (await res.json()) as { id: string; deleteToken: string; error?: string };
        if (!res.ok) throw new Error(data.error ?? "Failed to publish paste");
        id = data.id;
        deleteToken = data.deleteToken;
      } else {
        const created = await localVault.create({
          title,
          content,
          language,
          visibility,
          expiresInSeconds: ttlRaw ? Number(ttlRaw) : null,
          burnAfterRead,
        });
        id = created.item.id;
        deleteToken = created.deleteToken;
      }

      if (msg) {
        msg.classList.remove("notice-error");
        const linkHref = hasServer ? `/p/${id}` : `#/p/${id}`;
        msg.innerHTML = `Published: <a href="${linkHref}">${linkHref}</a> | One-time Delete Token: <strong>${deleteToken}</strong>`;
      }
      form.reset();
      await refreshFeed();
    } catch (err) {
      if (msg) {
        msg.classList.add("notice-error");
        msg.textContent = err instanceof Error ? err.message : "Error publishing snippet";
      }
    }
  });

  if (window.location.hash.startsWith("#/p/")) {
    await openSnippet(decodeURIComponent(window.location.hash.slice(4)));
  }
  await refreshFeed();
}

if (typeof window !== "undefined") {
  void bootstrap();
}
